import { isFirebaseAdminConfigured, getAdminAuth } from '@/lib/firebase/admin';
import {
  getScannerByUid,
  isQuotaFallbackActive,
  isScannerDeletedTombstone,
  syncScannerFromAuthClaims,
} from '@/lib/ticketing/repository';
import type { ScannerDocument } from '@/lib/ticketing/types';

export interface AdminAuthResult {
  authenticated: boolean;
  uid?: string;
  email?: string;
  error?: string;
}

export interface ScannerAuthResult {
  authenticated: boolean;
  statusCode?: 401 | 403;
  uid?: string;
  email?: string;
  scanner?: ScannerDocument;
  error?: string;
}

const OFFICIAL_ADMIN_DOMAINS = new Set([
  'jaymediamanagement.com',
  'jaymedia.com',
]);

function getAllowedAdminEmails(): Set<string> | null {
  const raw = process.env.ADMIN_ALLOWED_EMAILS?.trim();
  if (!raw) return null;
  const list = raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.length > 0 ? new Set(list) : null;
}

function isOfficialAdminEmail(email?: string): boolean {
  if (!email) return false;
  const clean = email.trim().toLowerCase();
  const domain = clean.split('@')[1];
  return Boolean(domain && OFFICIAL_ADMIN_DOMAINS.has(domain));
}

export function extractBearerOrCookieToken(request: Request): string | undefined {
  return extractAuthTokenWithSource(request).token;
}

function extractAuthTokenWithSource(request: Request): {
  token?: string;
  source: 'bearer' | 'cookie' | 'none';
} {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      return { token, source: 'bearer' };
    }
  }

  const cookieHeader = request.headers.get('cookie') || '';
  const match = cookieHeader.match(/(?:^|;\s*)jmm_admin_token=([^;]+)/);
  if (match) {
    try {
      const token = decodeURIComponent(match[1]).trim();
      if (token) {
        return { token, source: 'cookie' };
      }
    } catch {
      return { source: 'none' };
    }
  }

  return { source: 'none' };
}

function isSameOriginCookieCsrfSafe(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }

  const expectedHost = (
    request.headers.get('x-forwarded-host') ||
    request.headers.get('host') ||
    ''
  )
    .split(',')[0]
    ?.trim()
    .toLowerCase();

  const origin = request.headers.get('origin')?.trim();
  if (origin) {
    try {
      const parsedOrigin = new URL(origin);
      return Boolean(expectedHost && parsedOrigin.host.toLowerCase() === expectedHost);
    } catch {
      return false;
    }
  }

  const referer = request.headers.get('referer')?.trim();
  if (referer) {
    try {
      const parsedReferer = new URL(referer);
      return Boolean(expectedHost && parsedReferer.host.toLowerCase() === expectedHost);
    } catch {
      return false;
    }
  }

  // Require Origin or Referer on browser cookie mutations
  return false;
}

async function verifyIdTokenWithRevocationCheck(
  token: string,
  revocationCacheTtlMs = 0
) {
  const auth = getAdminAuth();
  try {
    return await auth.verifyIdToken(
      token,
      true,
      revocationCacheTtlMs > 0 ? { revocationCacheTtlMs } : undefined
    );
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (
      code === 'auth/id-token-revoked' ||
      code === 'auth/user-disabled' ||
      code === 'auth/id-token-expired' ||
      code === 'auth/argument-error'
    ) {
      throw err;
    }
    // Only fall back to stateless signature verification if revocation lookup itself failed transiently
    return auth.verifyIdToken(token, false);
  }
}

export async function verifyAdminRequest(
  request: Request
): Promise<AdminAuthResult> {
  const { token, source } = extractAuthTokenWithSource(request);

  if (isFirebaseAdminConfigured()) {
    if (!token) {
      return {
        authenticated: false,
        error:
          'Missing administrator authentication token. Please sign in to the studio.',
      };
    }

    if (source === 'cookie' && !isSameOriginCookieCsrfSafe(request)) {
      return {
        authenticated: false,
        error: 'Cross-site cookie mutation rejected (CSRF check failed).',
      };
    }

    try {
      const decoded = await verifyIdTokenWithRevocationCheck(token);

      if (decoded.role === 'scanner' && decoded.admin !== true) {
        return {
          authenticated: false,
          error:
            'Gate scanner accounts cannot access administrator studio endpoints.',
        };
      }

      if (decoded.admin !== true) {
        const registeredScanner = await getScannerByUid(decoded.uid).catch(() => null);
        if (registeredScanner) {
          return {
            authenticated: false,
            error:
              'Gate scanner accounts cannot access administrator studio endpoints.',
          };
        }

        const email = decoded.email?.trim().toLowerCase() || '';
        const allowedEmails = getAllowedAdminEmails();
        const isAllowedEmail = allowedEmails
          ? allowedEmails.has(email)
          : isOfficialAdminEmail(email);

        if (!email || !decoded.email_verified || !isAllowedEmail) {
          return {
            authenticated: false,
            error:
              'Account is not authorized for Jay Media Administrator Studio access.',
          };
        }
      }

      return {
        authenticated: true,
        uid: decoded.uid,
        email: decoded.email,
      };
    } catch (err) {
      console.warn('[Admin Token Verification Failed]:', err);
      return {
        authenticated: false,
        error: 'Invalid, revoked, or expired administrator credentials.',
      };
    }
  }

  if (process.env.NODE_ENV !== 'production' && process.env.ALLOW_DEV_ADMIN_BYPASS === 'true') {
    return {
      authenticated: true,
      uid: 'dev-admin',
      email: 'admin@jaymediamanagement.com',
    };
  }

  return {
    authenticated: false,
    error: 'Administrator authentication service is not configured.',
  };
}

/**
 * Authenticates a gate scanner account strictly on the server.
 * Requires a valid non-revoked Firebase ID token AND an active scanner record in `scanners` collection.
 */
export async function verifyScannerRequest(
  request: Request
): Promise<ScannerAuthResult> {
  const authHeader = request.headers.get('authorization');
  const token =
    authHeader && authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : undefined;

  if (!token) {
    return {
      authenticated: false,
      statusCode: 401,
      error: 'Missing scanner authentication token. Please sign in at /scanner/login.',
    };
  }

  if (isFirebaseAdminConfigured()) {
    try {
      // Cache Google Identity Toolkit revocation lookup for 30s per scanner UID to cut ~200ms
      // per gate scan; JWT signature & Firestore `scanner.active` are still verified live every scan.
      const decoded = await verifyIdTokenWithRevocationCheck(token, 30_000);
      const claimScannerId =
        typeof decoded.scannerId === 'string' ? decoded.scannerId.trim() : undefined;

      if (isScannerDeletedTombstone(decoded.uid, claimScannerId)) {
        return {
          authenticated: false,
          statusCode: 401,
          uid: decoded.uid,
          email: decoded.email,
          error: 'This scanner account has been removed by an administrator.',
        };
      }

      let scanner = await getScannerByUid(decoded.uid);

      if (!scanner && isQuotaFallbackActive() && decoded.role === 'scanner') {
        // Double-check Firebase Auth user wasn't deleted or disabled before syncing quota fallback
        const authUser = await getAdminAuth().getUser(decoded.uid).catch(() => null);
        if (!authUser || authUser.disabled) {
          return {
            authenticated: false,
            statusCode: 403,
            uid: decoded.uid,
            email: decoded.email,
            error: 'This scanner account has been disabled or removed by an administrator.',
          };
        }

        scanner = await syncScannerFromAuthClaims({
          uid: decoded.uid,
          email: decoded.email,
          displayName:
            typeof decoded.name === 'string' ? decoded.name : undefined,
          scannerId: claimScannerId,
          gateId:
            typeof decoded.gateId === 'string' ? decoded.gateId : undefined,
        });
      }

      if (!scanner) {
        return {
          authenticated: false,
          statusCode: 403,
          uid: decoded.uid,
          email: decoded.email,
          error:
            'Unauthorized scanner account. This user is not registered as a gate scanner.',
        };
      }

      if (!scanner.active) {
        return {
          authenticated: false,
          statusCode: 403,
          uid: decoded.uid,
          email: decoded.email,
          error:
            'This scanner account has been deactivated by an administrator.',
        };
      }

      return {
        authenticated: true,
        uid: decoded.uid,
        email: decoded.email,
        scanner,
      };
    } catch (err) {
      console.warn('[Scanner Token Verification Failed]:', err);
      return {
        authenticated: false,
        statusCode: 401,
        error: 'Invalid, revoked, or expired scanner session token.',
      };
    }
  }

  return {
    authenticated: false,
    statusCode: 401,
    error: 'Scanner authentication service is not configured.',
  };
}
