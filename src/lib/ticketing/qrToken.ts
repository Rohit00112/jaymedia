import crypto from 'node:crypto';
import { normalizeFirebasePrivateKey } from '@/lib/firebase/rest-admin';

const globalQrCrypto = globalThis as typeof globalThis & {
  __jmmDevEphemeralSecret?: string;
};

function getRawEncryptionSecret(): string {
  const configured =
    process.env.TICKET_TOKEN_SECRET?.trim() ||
    process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (configured) {
    return configured;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'CRITICAL SECURITY ERROR: TICKET_TOKEN_SECRET or FIREBASE_PRIVATE_KEY must be configured in production.'
    );
  }

  // In non-production local/test environments without env keys, keep a process-local fallback
  if (!globalQrCrypto.__jmmDevEphemeralSecret) {
    globalQrCrypto.__jmmDevEphemeralSecret =
      'jmm-dev-ticket-aes256-secret-key-v2';
  }
  return globalQrCrypto.__jmmDevEphemeralSecret;
}

const derivedHmacV2KeyCache = new Map<string, Buffer>();
const derivedLegacySha256KeyCache = new Map<string, Buffer>();
const alternateSecretsCache = new Map<string, string[]>();

function getAlternateFirebasePrivateKeySecrets(): string[] {
  if (process.env.TICKET_TOKEN_SECRET?.trim()) {
    return [];
  }
  const raw = process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (!raw) return [];

  const cached = alternateSecretsCache.get(raw);
  if (cached) return cached;

  const alternates = new Set<string>();
  const normalized = normalizeFirebasePrivateKey(raw);
  if (normalized && normalized !== raw) {
    alternates.add(normalized);
  }
  const escapedNewlines = (normalized || raw).replace(/\n/g, '\\n');
  if (escapedNewlines && escapedNewlines !== raw) {
    alternates.add(escapedNewlines);
  }
  const list = Array.from(alternates);
  if (alternateSecretsCache.size > 16) {
    alternateSecretsCache.clear();
  }
  alternateSecretsCache.set(raw, list);
  return list;
}

function deriveHmacV2Key(secretOverride?: string): Buffer {
  const secret = secretOverride ?? getRawEncryptionSecret();
  const cached = derivedHmacV2KeyCache.get(secret);
  if (cached) return cached;

  const key = crypto
    .createHmac('sha256', secret)
    .update('jmm-aes256-gcm-qr-token-v2')
    .digest();
  if (derivedHmacV2KeyCache.size > 16) {
    derivedHmacV2KeyCache.clear();
  }
  derivedHmacV2KeyCache.set(secret, key);
  return key;
}

function deriveLegacySha256Key(secretOverride?: string): Buffer {
  const secret = secretOverride ?? getRawEncryptionSecret();
  const cached = derivedLegacySha256KeyCache.get(secret);
  if (cached) return cached;

  const key = crypto.createHash('sha256').update(secret).digest();
  if (derivedLegacySha256KeyCache.size > 16) {
    derivedLegacySha256KeyCache.clear();
  }
  derivedLegacySha256KeyCache.set(secret, key);
  return key;
}

/**
 * Generates a high-entropy, URL-safe cryptographic QR token unique to a single guest ticket.
 * Raw tokens are embedded into the guest's QR code and never stored in plaintext in Firestore.
 */
export function generateCryptographicQrToken(): string {
  return `JMM2_${crypto.randomBytes(24).toString('base64url')}`;
}

/**
 * Generates a high-entropy, URL-safe cryptographic QR token unique to a working team member ID card.
 * Prefix `JMMTEAM_` lets unified gate scanners route multi-entry/exit team verification cleanly
 * without storing any personal information inside the QR payload.
 */
export function generateTeamMemberQrToken(): string {
  return `JMMTEAM_${crypto.randomBytes(24).toString('base64url')}`;
}

export function isTeamMemberQrToken(rawToken: string): boolean {
  return rawToken.trim().startsWith('JMMTEAM_');
}

/**
 * Computes a deterministic SHA-256 hex digest of a submitted QR token for Firestore lookup.
 */
export function hashQrToken(rawToken: string): string {
  return crypto
    .createHash('sha256')
    .update(rawToken.trim())
    .digest('hex');
}

/**
 * Extracts the raw QR token whether the scanner reads a raw token string,
 * JSON payload (`{"t":"..."}`), or URL (`?token=...`).
 */
export function extractQrTokenFromScanInput(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed.t === 'string' && parsed.t.trim()) {
        return parsed.t.trim();
      }
      if (typeof parsed.token === 'string' && parsed.token.trim()) {
        return parsed.token.trim();
      }
    } catch {
      // Treat as raw string if not valid JSON
    }
  }

  if (trimmed.includes('://')) {
    try {
      const url = new URL(trimmed);
      const tokenParam = url.searchParams.get('token') || url.searchParams.get('t');
      if (tokenParam && tokenParam.trim()) {
        return tokenParam.trim();
      }
    } catch {
      // Fallback to raw trimmed string
    }
  }

  return trimmed;
}

/**
 * Encrypts a raw QR token with AES-256-GCM using a domain-separated HMAC-derived key (`v2:`).
 * Re-downloads use this payload to reconstruct the exact QR code without storing plaintext tokens.
 */
export function encryptQrTokenForStorage(rawToken: string): string {
  const key = deriveHmacV2Key();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(rawToken, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v2:${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptWithKey(
  iv: Buffer,
  tag: Buffer,
  data: Buffer,
  key: Buffer
): string {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Decrypts a stored AES-256-GCM encrypted QR token on the server.
 * Supports `v2:` (HMAC-derived), normalized FIREBASE_PRIVATE_KEY fallback, and legacy SHA-256 payloads.
 */
export function decryptQrTokenFromStorage(encryptedPayload: string): string {
  const isV2 = encryptedPayload.startsWith('v2:');
  const body = isV2 ? encryptedPayload.slice(3) : encryptedPayload;
  const parts = body.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted QR token format.');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const data = Buffer.from(dataB64, 'base64url');

  const altSecrets = getAlternateFirebasePrivateKeySecrets();
  const candidates: Buffer[] = isV2
    ? [
        deriveHmacV2Key(),
        ...altSecrets.map((s) => deriveHmacV2Key(s)),
      ]
    : [
        deriveHmacV2Key(),
        deriveLegacySha256Key(),
        ...altSecrets.flatMap((s) => [
          deriveHmacV2Key(s),
          deriveLegacySha256Key(s),
        ]),
      ];

  let lastError: unknown;
  for (const key of candidates) {
    try {
      return decryptWithKey(iv, tag, data, key);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Unable to decrypt stored QR token.');
}

/**
 * Verifies that a decrypted raw QR token matches the ticket's stored SHA-256 hash
 * in constant time before embedding it into a PDF, PNG, or CSV export.
 */
export function verifyDecryptedQrTokenIntegrity(
  rawToken: string,
  expectedHash?: string | null
): boolean {
  if (!expectedHash) return true;
  const computed = hashQrToken(rawToken);
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(expectedHash.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
