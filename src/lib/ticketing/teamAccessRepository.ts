import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getTicketingFirestore } from '@/lib/firebaseAdmin';
import { isSafeHttpOrRelativeUrl } from '@/lib/security/sanitize';
import {
  decryptQrTokenFromStorage,
  encryptQrTokenForStorage,
  extractQrTokenFromScanInput,
  generateTeamMemberQrToken,
  hashQrToken,
  verifyDecryptedQrTokenIntegrity,
} from './qrToken';
import {
  activateQuotaFallback,
  isFirestoreQuotaError,
  shouldUseFirestorePrimary,
  TicketingError,
} from './repository';
import { DEFAULT_CONCERT_EVENT_ID } from './seed';
import {
  DEFAULT_TEAM_ACCESS_CATEGORIES,
  TICKETING_COLLECTIONS,
  type PublicTeamMemberRecord,
  type ScannerDocument,
  type TeamAccessDashboardStats,
  type TeamAccessMemberDocument,
  type TeamAccessScanLogDocument,
  type TeamQrStatus,
  type TeamScanDirection,
  type TeamScanOutcome,
  type VerifyTeamMemberScanResponse,
} from './types';

interface MemoryTeamAccessStore {
  members: Map<string, TeamAccessMemberDocument>;
  logs: Map<string, TeamAccessScanLogDocument>;
  sequenceCounter: number;
  lockChain: Promise<void>;
}

const globalTeamStore = globalThis as typeof globalThis & {
  __jmmTeamAccessStoreV1?: MemoryTeamAccessStore;
};

const LOCAL_TEAM_STORE_PATH = path.join(
  process.cwd(),
  '.jmm-local-team-access-store.json'
);

function hydrateTeamStoreFromDisk(store: MemoryTeamAccessStore): void {
  try {
    if (!fs.existsSync(LOCAL_TEAM_STORE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(LOCAL_TEAM_STORE_PATH, 'utf8')) as {
      members?: Array<[string, TeamAccessMemberDocument]>;
      logs?: Array<[string, TeamAccessScanLogDocument]>;
      sequenceCounter?: number;
    };
    if (Array.isArray(raw.members)) {
      store.members = new Map(raw.members);
    }
    if (Array.isArray(raw.logs)) {
      store.logs = new Map(raw.logs);
    }
    if (typeof raw.sequenceCounter === 'number' && raw.sequenceCounter >= 0) {
      store.sequenceCounter = raw.sequenceCounter;
    }
  } catch {
    // Ignore unreadable local fallback file
  }
}

function persistTeamStoreToDisk(store: MemoryTeamAccessStore): void {
  try {
    const payload = {
      members: Array.from(store.members.entries()),
      logs: Array.from(store.logs.entries()),
      sequenceCounter: store.sequenceCounter,
    };
    fs.writeFileSync(LOCAL_TEAM_STORE_PATH, JSON.stringify(payload), 'utf8');
  } catch {
    // Non-fatal on read-only edge runtimes
  }
}

function getTeamMemoryStore(): MemoryTeamAccessStore {
  if (!globalTeamStore.__jmmTeamAccessStoreV1) {
    const store: MemoryTeamAccessStore = {
      members: new Map(),
      logs: new Map(),
      sequenceCounter: 0,
      lockChain: Promise.resolve(),
    };
    hydrateTeamStoreFromDisk(store);
    globalTeamStore.__jmmTeamAccessStoreV1 = store;
  }
  return globalTeamStore.__jmmTeamAccessStoreV1;
}

async function withTeamLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const store = getTeamMemoryStore();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = store.lockChain;
  store.lockChain = previous.then(() => next);
  await previous;
  try {
    const result = await fn();
    persistTeamStoreToDisk(store);
    return result;
  } finally {
    release();
  }
}

export function toPublicTeamMember(
  member: TeamAccessMemberDocument
): PublicTeamMemberRecord {
  const {
    qrTokenHash: _hash,
    qrTokenEncrypted: _enc,
    ...publicFields
  } = member;
  void _hash;
  void _enc;
  return publicFields;
}

export function normalizeAccessCategories(categories: string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of categories) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
  }
  return cleaned;
}

function validateOptionalPhotoUrl(photoUrl?: string): string {
  const trimmed = (photoUrl || '').trim();
  if (!trimmed) return '';
  if (!isSafeHttpOrRelativeUrl(trimmed)) {
    throw new TicketingError(
      'Profile photo URL must be a valid site path (/uploads/...) or https:// URL.',
      400,
      'INVALID_PHOTO_URL',
      'photoUrl'
    );
  }
  return trimmed;
}

function generateTeamScanId(): string {
  const rand = crypto.randomBytes(5).toString('hex').toUpperCase();
  return `TMSCAN-${Date.now().toString(36).toUpperCase()}-${rand}`;
}

async function generateUniqueTeamMemberId(): Promise<string> {
  const store = getTeamMemoryStore();
  let existingCount = store.members.size;

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_MEMBERS)
        .get();
      existingCount = Math.max(existingCount, snap.docs.length);
      const existingIds = new Set(snap.docs.map((d) => d.id.toUpperCase()));
      let candidateNum = Math.max(store.sequenceCounter, existingCount) + 1;
      let candidate = `JMM-TM-${String(candidateNum).padStart(4, '0')}`;
      while (existingIds.has(candidate) || store.members.has(candidate)) {
        candidateNum += 1;
        candidate = `JMM-TM-${String(candidateNum).padStart(4, '0')}`;
      }
      store.sequenceCounter = candidateNum;
      return candidate;
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  let candidateNum = Math.max(store.sequenceCounter, existingCount) + 1;
  let candidate = `JMM-TM-${String(candidateNum).padStart(4, '0')}`;
  while (store.members.has(candidate)) {
    candidateNum += 1;
    candidate = `JMM-TM-${String(candidateNum).padStart(4, '0')}`;
  }
  store.sequenceCounter = candidateNum;
  return candidate;
}

/**
 * Resolves the required Team Access Categories for a scanner location.
 * Uses explicit `scanner.allowedAccessCategories` if configured; otherwise infers
 * clean defaults from the scanner's assigned gate/location name.
 */
export function resolveScannerRequiredCategories(
  scanner: Pick<
    ScannerDocument,
    'assignedGateId' | 'assignedGateName' | 'allowedAccessCategories'
  >
): string[] {
  if (
    Array.isArray(scanner.allowedAccessCategories) &&
    scanner.allowedAccessCategories.length > 0
  ) {
    return normalizeAccessCategories(scanner.allowedAccessCategories);
  }

  const haystack = `${scanner.assignedGateId || ''} ${scanner.assignedGateName || ''}`.toUpperCase();

  if (haystack.includes('BACKSTAGE')) {
    return ['Backstage Access', 'Stage Access'];
  }
  if (haystack.includes('STAGE')) {
    return ['Stage Access'];
  }
  if (haystack.includes('TABLE') || haystack.includes('LOUNGE')) {
    if (haystack.includes('VIP') && !haystack.includes('TABLE')) {
      return ['VIP Access'];
    }
    return ['Table Lounge Access'];
  }
  if (haystack.includes('VIP')) {
    return ['VIP Access'];
  }

  // General / Main gates accept all standard working team access categories unless restricted
  return [...DEFAULT_TEAM_ACCESS_CATEGORIES];
}

/**
 * Normalizes a category label for resilient gate matching:
 * - lowercases and collapses whitespace / hyphens / underscores
 * - fixes common typo variants ("acess" -> "access")
 */
export function normalizeCategoryKey(category: string): string {
  return category
    .trim()
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\bacess\b/g, 'access')
    .trim();
}

const FULL_ACCESS_KEYS = new Set([
  '*',
  'all',
  'all access',
  'full access',
  'full access all zones',
  'all zones',
  'all categories',
  'master access',
  'super access',
  'organizer full access',
]);

/**
 * Returns true when a category represents unrestricted all-zone team access
 * (e.g. "Full Access", "FULL ACESS", "All Access", "All Zones", "*").
 */
export function isFullAccessCategory(category: string): boolean {
  const key = normalizeCategoryKey(category);
  if (!key) return false;
  if (FULL_ACCESS_KEYS.has(key)) return true;
  // Also catch phrases like "Full Access - Organizer" or "VIP & All Access"
  return /\b(full|all)\s+access\b/.test(key);
}

export function computeMatchedCategories(
  memberCategories: string[],
  requiredCategories: string[]
): string[] {
  if (
    requiredCategories.some((c) => {
      const lower = normalizeCategoryKey(c);
      return lower === '*' || lower === 'all' || lower === 'all categories';
    })
  ) {
    return [...memberCategories];
  }

  const reqNormalized = new Set(
    requiredCategories.map((c) => normalizeCategoryKey(c))
  );

  const matched: string[] = [];
  for (const mc of memberCategories) {
    if (isFullAccessCategory(mc) || reqNormalized.has(normalizeCategoryKey(mc))) {
      matched.push(mc);
    }
  }
  return matched;
}

export function resolveRawTokenForTeamMember(
  member: TeamAccessMemberDocument
): string {
  if (!member.qrTokenEncrypted) {
    throw new TicketingError(
      `Encrypted QR credential missing for ${member.memberId}. Regenerate the member QR code.`,
      500,
      'QR_TOKEN_MISSING'
    );
  }
  const rawToken = decryptQrTokenFromStorage(member.qrTokenEncrypted);
  if (!verifyDecryptedQrTokenIntegrity(rawToken, member.qrTokenHash)) {
    throw new TicketingError(
      `QR token integrity verification failed for ${member.memberId}.`,
      500,
      'QR_TOKEN_INTEGRITY_MISMATCH'
    );
  }
  return rawToken;
}

// ============================================================================
// CRUD & QR CREDENTIAL MANAGEMENT
// ============================================================================

export async function listTeamAccessMembers(
  eventId?: string
): Promise<TeamAccessMemberDocument[]> {
  const store = getTeamMemoryStore();
  const merged = new Map<string, TeamAccessMemberDocument>();

  for (const m of store.members.values()) {
    if (!eventId || eventId === 'all' || m.eventId === eventId) {
      merged.set(m.memberId, { ...m });
    }
  }

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_MEMBERS)
        .get();
      for (const doc of snap.docs) {
        const m = doc.data() as TeamAccessMemberDocument;
        if (!eventId || eventId === 'all' || m.eventId === eventId) {
          const local = merged.get(m.memberId);
          if (!local || (m.updatedAt || '') >= (local.updatedAt || '')) {
            merged.set(m.memberId, m);
          }
          store.members.set(m.memberId, m);
        }
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return Array.from(merged.values()).sort((a, b) =>
    a.memberId.localeCompare(b.memberId)
  );
}

export async function getTeamAccessMemberById(
  memberId: string
): Promise<TeamAccessMemberDocument | null> {
  const cleanId = memberId.trim().toUpperCase();
  if (!cleanId) return null;

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_MEMBERS)
        .doc(cleanId)
        .get();
      if (snap.exists) {
        const doc = snap.data() as TeamAccessMemberDocument;
        getTeamMemoryStore().members.set(doc.memberId, { ...doc });
        return doc;
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const local = getTeamMemoryStore().members.get(cleanId);
  return local ? { ...local } : null;
}

export async function createTeamAccessMember(params: {
  eventId?: string;
  fullName: string;
  phone: string;
  email?: string;
  roleTitle?: string;
  photoUrl?: string;
  accessCategories: string[];
  createdByEmail: string;
}): Promise<{ member: TeamAccessMemberDocument; rawToken: string }> {
  const categories = normalizeAccessCategories(params.accessCategories);
  if (categories.length === 0) {
    throw new TicketingError(
      'Assign at least one access category to the team member.',
      400,
      'MISSING_CATEGORIES',
      'accessCategories'
    );
  }

  const cleanPhoto = validateOptionalPhotoUrl(params.photoUrl);
  const memberId = await generateUniqueTeamMemberId();
  const rawToken = generateTeamMemberQrToken();
  const qrTokenHash = hashQrToken(rawToken);
  const qrTokenEncrypted = encryptQrTokenForStorage(rawToken);
  const nowIso = new Date().toISOString();

  const member: TeamAccessMemberDocument = {
    memberId,
    eventId: params.eventId?.trim() || DEFAULT_CONCERT_EVENT_ID,
    fullName: params.fullName.trim(),
    phone: params.phone.trim(),
    ...(params.email?.trim() ? { email: params.email.trim().toLowerCase() } : {}),
    ...(params.roleTitle?.trim() ? { roleTitle: params.roleTitle.trim() } : {}),
    photoUrl: cleanPhoto,
    accessCategories: categories,
    active: true,
    qrStatus: 'active',
    qrVersion: 1,
    qrTokenHash,
    qrTokenEncrypted,
    totalEntries: 0,
    totalExits: 0,
    totalDeniedScans: 0,
    currentPresence: 'OUTSIDE',
    lastScannedAt: null,
    lastScannedLocation: null,
    lastScanDirection: null,
    createdByEmail: params.createdByEmail.trim().toLowerCase(),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_MEMBERS)
        .doc(memberId)
        .set(member);
      await withTeamLock(() => {
        getTeamMemoryStore().members.set(memberId, { ...member });
      });
      return { member, rawToken };
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  await withTeamLock(() => {
    getTeamMemoryStore().members.set(memberId, { ...member });
  });
  return { member, rawToken };
}

export async function updateTeamAccessMemberProfile(params: {
  memberId: string;
  fullName?: string;
  phone?: string;
  email?: string;
  roleTitle?: string;
  photoUrl?: string;
  accessCategories?: string[];
}): Promise<TeamAccessMemberDocument | null> {
  const existing = await getTeamAccessMemberById(params.memberId);
  if (!existing) return null;

  const nextCategories =
    params.accessCategories !== undefined
      ? normalizeAccessCategories(params.accessCategories)
      : existing.accessCategories;

  if (nextCategories.length === 0) {
    throw new TicketingError(
      'At least one access category must remain assigned.',
      400,
      'MISSING_CATEGORIES'
    );
  }

  const nextPhoto =
    params.photoUrl !== undefined
      ? validateOptionalPhotoUrl(params.photoUrl)
      : existing.photoUrl;

  const nowIso = new Date().toISOString();
  const updated: TeamAccessMemberDocument = {
    ...existing,
    ...(params.fullName !== undefined ? { fullName: params.fullName.trim() } : {}),
    ...(params.phone !== undefined ? { phone: params.phone.trim() } : {}),
    ...(params.email !== undefined
      ? { email: params.email.trim().toLowerCase() || undefined }
      : {}),
    ...(params.roleTitle !== undefined
      ? { roleTitle: params.roleTitle.trim() || undefined }
      : {}),
    photoUrl: nextPhoto,
    accessCategories: nextCategories,
    updatedAt: nowIso,
  };

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_MEMBERS)
        .doc(existing.memberId)
        .set(updated);
      await withTeamLock(() => {
        getTeamMemoryStore().members.set(existing.memberId, { ...updated });
      });
      return updated;
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withTeamLock(() => {
    getTeamMemoryStore().members.set(existing.memberId, { ...updated });
    return updated;
  });
}

export async function setTeamMemberQrStatus(
  memberId: string,
  qrStatus: TeamQrStatus
): Promise<TeamAccessMemberDocument | null> {
  const existing = await getTeamAccessMemberById(memberId);
  if (!existing) return null;

  const nowIso = new Date().toISOString();
  const updated: TeamAccessMemberDocument = {
    ...existing,
    active: qrStatus === 'active',
    qrStatus,
    updatedAt: nowIso,
  };

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_MEMBERS)
        .doc(existing.memberId)
        .set(updated);
      await withTeamLock(() => {
        getTeamMemoryStore().members.set(existing.memberId, { ...updated });
      });
      return updated;
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withTeamLock(() => {
    getTeamMemoryStore().members.set(existing.memberId, { ...updated });
    return updated;
  });
}

export async function regenerateTeamMemberQr(
  memberId: string
): Promise<{ member: TeamAccessMemberDocument; rawToken: string } | null> {
  const existing = await getTeamAccessMemberById(memberId);
  if (!existing) return null;

  const rawToken = generateTeamMemberQrToken();
  const qrTokenHash = hashQrToken(rawToken);
  const qrTokenEncrypted = encryptQrTokenForStorage(rawToken);
  const nowIso = new Date().toISOString();

  const updated: TeamAccessMemberDocument = {
    ...existing,
    active: true,
    qrStatus: 'active',
    qrVersion: (existing.qrVersion || 1) + 1,
    qrTokenHash,
    qrTokenEncrypted,
    updatedAt: nowIso,
  };

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_MEMBERS)
        .doc(existing.memberId)
        .set(updated);
      await withTeamLock(() => {
        getTeamMemoryStore().members.set(existing.memberId, { ...updated });
      });
      return { member: updated, rawToken };
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  await withTeamLock(() => {
    getTeamMemoryStore().members.set(existing.memberId, { ...updated });
  });
  return { member: updated, rawToken };
}

export async function deleteTeamAccessMember(
  memberId: string
): Promise<{ deleted: boolean; memberId: string }> {
  const cleanId = memberId.trim().toUpperCase();
  if (!cleanId) return { deleted: false, memberId: '' };

  const existing = await getTeamAccessMemberById(cleanId);
  if (!existing) return { deleted: false, memberId: cleanId };

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_MEMBERS)
        .doc(cleanId)
        .delete();
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  await withTeamLock(() => {
    getTeamMemoryStore().members.delete(cleanId);
  });

  return { deleted: true, memberId: cleanId };
}

// ============================================================================
// ATOMIC MULTI-ENTRY / EXIT VERIFICATION & AUDIT LOGGING
// ============================================================================

async function recordTeamScanLogOnly(
  logDoc: TeamAccessScanLogDocument
): Promise<void> {
  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_SCAN_LOGS)
        .doc(logDoc.scanId)
        .set(logDoc);
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  await withTeamLock(() => {
    getTeamMemoryStore().logs.set(logDoc.scanId, { ...logDoc });
  });
}

export async function verifyTeamMemberQrScan(params: {
  rawInput: string;
  scanner: ScannerDocument;
  direction?: TeamScanDirection;
}): Promise<VerifyTeamMemberScanResponse> {
  const { scanner } = params;
  const direction: TeamScanDirection = params.direction === 'OUT' ? 'OUT' : 'IN';
  const rawToken = extractQrTokenFromScanInput(params.rawInput);
  const nowIso = new Date().toISOString();
  const scanId = generateTeamScanId();
  const locationId = scanner.assignedGateId;
  const locationName = scanner.assignedGateName;
  const requiredCategories = resolveScannerRequiredCategories(scanner);
  const scannedLocation = {
    locationId,
    locationName,
    requiredCategories,
  };

  if (!rawToken || rawToken.length < 12) {
    const logEntry: TeamAccessScanLogDocument = {
      scanId,
      eventId: scanner.eventId || DEFAULT_CONCERT_EVENT_ID,
      memberId: null,
      memberName: null,
      memberPhone: null,
      memberPhotoUrl: null,
      memberRole: null,
      memberCategories: [],
      direction,
      scannerId: scanner.scannerId,
      scannerName: scanner.scannerName,
      locationId,
      locationName,
      requiredCategories,
      matchedCategories: [],
      scanOutcome: 'INVALID_QR',
      statusColor: 'YELLOW',
      message: 'Malformed or unrecognized Team QR code.',
      entryCountAfter: null,
      exitCountAfter: null,
      timestamp: nowIso,
    };
    await recordTeamScanLogOnly(logEntry);
    return {
      scanType: 'team_member',
      valid: false,
      statusCode: 400,
      scanOutcome: 'INVALID_QR',
      statusColor: 'YELLOW',
      direction,
      message: logEntry.message,
      rejectionReason: logEntry.message,
      scanId,
      timestamp: nowIso,
      scannedLocation,
      matchedCategories: [],
      logEntry,
    };
  }

  const tokenHash = hashQrToken(rawToken);

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const matchSnap = await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_MEMBERS)
        .where('qrTokenHash', '==', tokenHash)
        .limit(1)
        .get();

      if (matchSnap.empty) {
        // Check local fallback store in case member was created during a temporary quota window
        const localHit = Array.from(getTeamMemoryStore().members.values()).find(
          (m) => m.qrTokenHash === tokenHash
        );
        if (!localHit) {
          const msg =
            'Invalid or unrecognized Team QR code. This QR may have been regenerated or revoked.';
          const logEntry: TeamAccessScanLogDocument = {
            scanId,
            eventId: scanner.eventId || DEFAULT_CONCERT_EVENT_ID,
            memberId: null,
            memberName: null,
            memberPhone: null,
            memberPhotoUrl: null,
            memberRole: null,
            memberCategories: [],
            direction,
            scannerId: scanner.scannerId,
            scannerName: scanner.scannerName,
            locationId,
            locationName,
            requiredCategories,
            matchedCategories: [],
            scanOutcome: 'INVALID_QR',
            statusColor: 'YELLOW',
            message: msg,
            entryCountAfter: null,
            exitCountAfter: null,
            timestamp: nowIso,
          };
          await recordTeamScanLogOnly(logEntry);
          return {
            scanType: 'team_member',
            valid: false,
            statusCode: 404,
            scanOutcome: 'INVALID_QR',
            statusColor: 'YELLOW',
            direction,
            message: msg,
            rejectionReason: msg,
            scanId,
            timestamp: nowIso,
            scannedLocation,
            matchedCategories: [],
            logEntry,
          };
        }
      } else {
        const memberRef = matchSnap.docs[0].ref;
        const logRef = db
          .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_SCAN_LOGS)
          .doc(scanId);
        const scannerRef = db
          .collection(TICKETING_COLLECTIONS.SCANNERS)
          .doc(scanner.scannerId);

        const txResult = await db.runTransaction(async (tx) => {
          const [freshMemberSnap, freshScannerSnap] = await Promise.all([
            tx.get(memberRef),
            tx.get(scannerRef),
          ]);

          if (!freshMemberSnap.exists) {
            return null;
          }

          const member = freshMemberSnap.data() as TeamAccessMemberDocument;
          const liveScanner = freshScannerSnap.exists
            ? (freshScannerSnap.data() as ScannerDocument)
            : null;

          // Token rotated concurrently right before transaction commit
          if (member.qrTokenHash !== tokenHash) {
            const msg =
              'This Team QR code was regenerated and is no longer active.';
            const logEntry: TeamAccessScanLogDocument = {
              scanId,
              eventId: member.eventId,
              memberId: member.memberId,
              memberName: member.fullName,
              memberPhone: member.phone,
              memberPhotoUrl: member.photoUrl,
              memberRole: member.roleTitle ?? null,
              memberCategories: member.accessCategories,
              direction,
              scannerId: scanner.scannerId,
              scannerName: scanner.scannerName,
              locationId,
              locationName,
              requiredCategories,
              matchedCategories: [],
              scanOutcome: 'INVALID_QR',
              statusColor: 'YELLOW',
              message: msg,
              entryCountAfter: member.totalEntries,
              exitCountAfter: member.totalExits,
              timestamp: nowIso,
            };
            tx.set(logRef, logEntry);
            return {
              scanType: 'team_member' as const,
              valid: false,
              statusCode: 403,
              scanOutcome: 'INVALID_QR' as const,
              statusColor: 'YELLOW' as const,
              direction,
              message: msg,
              rejectionReason: msg,
              scanId,
              timestamp: nowIso,
              scannedLocation,
              matchedCategories: [],
              member: toPublicTeamMember(member),
              logEntry,
              updatedMember: member,
            };
          }

          if (!member.active || member.qrStatus !== 'active') {
            const nextDenied = (member.totalDeniedScans || 0) + 1;
            const updatedMember: TeamAccessMemberDocument = {
              ...member,
              totalDeniedScans: nextDenied,
              updatedAt: nowIso,
            };
            const msg = `QR ID for ${member.fullName} (${member.memberId}) is deactivated.`;
            const logEntry: TeamAccessScanLogDocument = {
              scanId,
              eventId: member.eventId,
              memberId: member.memberId,
              memberName: member.fullName,
              memberPhone: member.phone,
              memberPhotoUrl: member.photoUrl,
              memberRole: member.roleTitle ?? null,
              memberCategories: member.accessCategories,
              direction,
              scannerId: scanner.scannerId,
              scannerName: scanner.scannerName,
              locationId,
              locationName,
              requiredCategories,
              matchedCategories: [],
              scanOutcome: 'INACTIVE_QR',
              statusColor: 'YELLOW',
              message: msg,
              entryCountAfter: member.totalEntries,
              exitCountAfter: member.totalExits,
              timestamp: nowIso,
            };
            tx.set(memberRef, updatedMember);
            tx.set(logRef, logEntry);
            if (liveScanner) {
              tx.set(
                scannerRef,
                {
                  ...liveScanner,
                  totalScans: (liveScanner.totalScans || 0) + 1,
                  teamDeniedCount: (liveScanner.teamDeniedCount || 0) + 1,
                  lastScanAt: nowIso,
                  updatedAt: nowIso,
                },
                { merge: true }
              );
            }
            return {
              scanType: 'team_member' as const,
              valid: false,
              statusCode: 403,
              scanOutcome: 'INACTIVE_QR' as const,
              statusColor: 'YELLOW' as const,
              direction,
              message: msg,
              rejectionReason: msg,
              scanId,
              timestamp: nowIso,
              scannedLocation,
              matchedCategories: [],
              member: toPublicTeamMember(updatedMember),
              logEntry,
              updatedMember,
            };
          }

          const matched = computeMatchedCategories(
            member.accessCategories,
            requiredCategories
          );

          if (matched.length === 0) {
            const nextDenied = (member.totalDeniedScans || 0) + 1;
            const updatedMember: TeamAccessMemberDocument = {
              ...member,
              totalDeniedScans: nextDenied,
              updatedAt: nowIso,
            };
            const msg = `Access Denied at ${locationName}. Assigned (${member.accessCategories.join(
              ', '
            )}) does not match required (${requiredCategories.join(', ')}).`;
            const logEntry: TeamAccessScanLogDocument = {
              scanId,
              eventId: member.eventId,
              memberId: member.memberId,
              memberName: member.fullName,
              memberPhone: member.phone,
              memberPhotoUrl: member.photoUrl,
              memberRole: member.roleTitle ?? null,
              memberCategories: member.accessCategories,
              direction,
              scannerId: scanner.scannerId,
              scannerName: scanner.scannerName,
              locationId,
              locationName,
              requiredCategories,
              matchedCategories: [],
              scanOutcome: 'ACCESS_DENIED',
              statusColor: 'RED',
              message: msg,
              entryCountAfter: member.totalEntries,
              exitCountAfter: member.totalExits,
              timestamp: nowIso,
            };
            tx.set(memberRef, updatedMember);
            tx.set(logRef, logEntry);
            if (liveScanner) {
              tx.set(
                scannerRef,
                {
                  ...liveScanner,
                  totalScans: (liveScanner.totalScans || 0) + 1,
                  teamDeniedCount: (liveScanner.teamDeniedCount || 0) + 1,
                  lastScanAt: nowIso,
                  updatedAt: nowIso,
                },
                { merge: true }
              );
            }
            return {
              scanType: 'team_member' as const,
              valid: false,
              statusCode: 403,
              scanOutcome: 'ACCESS_DENIED' as const,
              statusColor: 'RED' as const,
              direction,
              message: msg,
              rejectionReason: msg,
              scanId,
              timestamp: nowIso,
              scannedLocation,
              matchedCategories: [],
              member: toPublicTeamMember(updatedMember),
              logEntry,
              updatedMember,
            };
          }

          // ACCESS GRANTED (Multiple Entry & Exit Supported — QR stays active!)
          const nextEntries =
            direction === 'IN'
              ? (member.totalEntries || 0) + 1
              : member.totalEntries || 0;
          const nextExits =
            direction === 'OUT'
              ? (member.totalExits || 0) + 1
              : member.totalExits || 0;
          const nextPresence = direction === 'IN' ? 'INSIDE' : 'OUTSIDE';

          const updatedMember: TeamAccessMemberDocument = {
            ...member,
            totalEntries: nextEntries,
            totalExits: nextExits,
            currentPresence: nextPresence,
            lastScannedAt: nowIso,
            lastScannedLocation: locationName,
            lastScanDirection: direction,
            updatedAt: nowIso,
          };

          const msg =
            direction === 'IN'
              ? `Access Granted (${matched.join(', ')}) — Entry #${nextEntries} recorded at ${locationName}.`
              : `Exit Recorded (${matched.join(', ')}) — Exit #${nextExits} recorded at ${locationName}.`;

          const logEntry: TeamAccessScanLogDocument = {
            scanId,
            eventId: member.eventId,
            memberId: member.memberId,
            memberName: member.fullName,
            memberPhone: member.phone,
            memberPhotoUrl: member.photoUrl,
            memberRole: member.roleTitle ?? null,
            memberCategories: member.accessCategories,
            direction,
            scannerId: scanner.scannerId,
            scannerName: scanner.scannerName,
            locationId,
            locationName,
            requiredCategories,
            matchedCategories: matched,
            scanOutcome: 'ACCESS_GRANTED',
            statusColor: 'GREEN',
            message: msg,
            entryCountAfter: nextEntries,
            exitCountAfter: nextExits,
            timestamp: nowIso,
          };

          tx.set(memberRef, updatedMember);
          tx.set(logRef, logEntry);
          if (liveScanner) {
            tx.set(
              scannerRef,
              {
                ...liveScanner,
                totalScans: (liveScanner.totalScans || 0) + 1,
                ...(direction === 'IN'
                  ? { teamEntriesCount: (liveScanner.teamEntriesCount || 0) + 1 }
                  : { teamExitsCount: (liveScanner.teamExitsCount || 0) + 1 }),
                lastScanAt: nowIso,
                updatedAt: nowIso,
              },
              { merge: true }
            );
          }

          return {
            scanType: 'team_member' as const,
            valid: true,
            statusCode: 200,
            scanOutcome: 'ACCESS_GRANTED' as const,
            statusColor: 'GREEN' as const,
            direction,
            message: msg,
            rejectionReason: null,
            scanId,
            timestamp: nowIso,
            scannedLocation,
            matchedCategories: matched,
            member: toPublicTeamMember(updatedMember),
            logEntry,
            updatedMember,
          };
        });

        if (txResult) {
          await withTeamLock(() => {
            const store = getTeamMemoryStore();
            store.members.set(txResult.updatedMember.memberId, {
              ...txResult.updatedMember,
            });
            store.logs.set(txResult.logEntry.scanId, { ...txResult.logEntry });
          });
          const { updatedMember: _u, ...publicResponse } = txResult;
          void _u;
          return publicResponse;
        }
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  // Persistent local fallback execution path (serialized with mutex lock)
  return withTeamLock(() => {
    const store = getTeamMemoryStore();
    const member = Array.from(store.members.values()).find(
      (m) => m.qrTokenHash === tokenHash
    );

    if (!member) {
      const msg =
        'Invalid or unrecognized Team QR code. This QR may have been regenerated or revoked.';
      const logEntry: TeamAccessScanLogDocument = {
        scanId,
        eventId: scanner.eventId || DEFAULT_CONCERT_EVENT_ID,
        memberId: null,
        memberName: null,
        memberPhone: null,
        memberPhotoUrl: null,
        memberRole: null,
        memberCategories: [],
        direction,
        scannerId: scanner.scannerId,
        scannerName: scanner.scannerName,
        locationId,
        locationName,
        requiredCategories,
        matchedCategories: [],
        scanOutcome: 'INVALID_QR',
        statusColor: 'YELLOW',
        message: msg,
        entryCountAfter: null,
        exitCountAfter: null,
        timestamp: nowIso,
      };
      store.logs.set(scanId, logEntry);
      return {
        scanType: 'team_member',
        valid: false,
        statusCode: 404,
        scanOutcome: 'INVALID_QR',
        statusColor: 'YELLOW',
        direction,
        message: msg,
        rejectionReason: msg,
        scanId,
        timestamp: nowIso,
        scannedLocation,
        matchedCategories: [],
        logEntry,
      };
    }

    if (!member.active || member.qrStatus !== 'active') {
      const updatedMember: TeamAccessMemberDocument = {
        ...member,
        totalDeniedScans: (member.totalDeniedScans || 0) + 1,
        updatedAt: nowIso,
      };
      store.members.set(member.memberId, updatedMember);
      const msg = `QR ID for ${member.fullName} (${member.memberId}) is deactivated.`;
      const logEntry: TeamAccessScanLogDocument = {
        scanId,
        eventId: member.eventId,
        memberId: member.memberId,
        memberName: member.fullName,
        memberPhone: member.phone,
        memberPhotoUrl: member.photoUrl,
        memberRole: member.roleTitle ?? null,
        memberCategories: member.accessCategories,
        direction,
        scannerId: scanner.scannerId,
        scannerName: scanner.scannerName,
        locationId,
        locationName,
        requiredCategories,
        matchedCategories: [],
        scanOutcome: 'INACTIVE_QR',
        statusColor: 'YELLOW',
        message: msg,
        entryCountAfter: member.totalEntries,
        exitCountAfter: member.totalExits,
        timestamp: nowIso,
      };
      store.logs.set(scanId, logEntry);
      return {
        scanType: 'team_member',
        valid: false,
        statusCode: 403,
        scanOutcome: 'INACTIVE_QR',
        statusColor: 'YELLOW',
        direction,
        message: msg,
        rejectionReason: msg,
        scanId,
        timestamp: nowIso,
        scannedLocation,
        matchedCategories: [],
        member: toPublicTeamMember(updatedMember),
        logEntry,
      };
    }

    const matched = computeMatchedCategories(
      member.accessCategories,
      requiredCategories
    );

    if (matched.length === 0) {
      const updatedMember: TeamAccessMemberDocument = {
        ...member,
        totalDeniedScans: (member.totalDeniedScans || 0) + 1,
        updatedAt: nowIso,
      };
      store.members.set(member.memberId, updatedMember);
      const msg = `Access Denied at ${locationName}. Assigned (${member.accessCategories.join(
        ', '
      )}) does not match required (${requiredCategories.join(', ')}).`;
      const logEntry: TeamAccessScanLogDocument = {
        scanId,
        eventId: member.eventId,
        memberId: member.memberId,
        memberName: member.fullName,
        memberPhone: member.phone,
        memberPhotoUrl: member.photoUrl,
        memberRole: member.roleTitle ?? null,
        memberCategories: member.accessCategories,
        direction,
        scannerId: scanner.scannerId,
        scannerName: scanner.scannerName,
        locationId,
        locationName,
        requiredCategories,
        matchedCategories: [],
        scanOutcome: 'ACCESS_DENIED',
        statusColor: 'RED',
        message: msg,
        entryCountAfter: member.totalEntries,
        exitCountAfter: member.totalExits,
        timestamp: nowIso,
      };
      store.logs.set(scanId, logEntry);
      return {
        scanType: 'team_member',
        valid: false,
        statusCode: 403,
        scanOutcome: 'ACCESS_DENIED',
        statusColor: 'RED',
        direction,
        message: msg,
        rejectionReason: msg,
        scanId,
        timestamp: nowIso,
        scannedLocation,
        matchedCategories: [],
        member: toPublicTeamMember(updatedMember),
        logEntry,
      };
    }

    const nextEntries =
      direction === 'IN' ? (member.totalEntries || 0) + 1 : member.totalEntries || 0;
    const nextExits =
      direction === 'OUT' ? (member.totalExits || 0) + 1 : member.totalExits || 0;
    const updatedMember: TeamAccessMemberDocument = {
      ...member,
      totalEntries: nextEntries,
      totalExits: nextExits,
      currentPresence: direction === 'IN' ? 'INSIDE' : 'OUTSIDE',
      lastScannedAt: nowIso,
      lastScannedLocation: locationName,
      lastScanDirection: direction,
      updatedAt: nowIso,
    };
    store.members.set(member.memberId, updatedMember);

    const msg =
      direction === 'IN'
        ? `Access Granted (${matched.join(', ')}) — Entry #${nextEntries} recorded at ${locationName}.`
        : `Exit Recorded (${matched.join(', ')}) — Exit #${nextExits} recorded at ${locationName}.`;

    const logEntry: TeamAccessScanLogDocument = {
      scanId,
      eventId: member.eventId,
      memberId: member.memberId,
      memberName: member.fullName,
      memberPhone: member.phone,
      memberPhotoUrl: member.photoUrl,
      memberRole: member.roleTitle ?? null,
      memberCategories: member.accessCategories,
      direction,
      scannerId: scanner.scannerId,
      scannerName: scanner.scannerName,
      locationId,
      locationName,
      requiredCategories,
      matchedCategories: matched,
      scanOutcome: 'ACCESS_GRANTED',
      statusColor: 'GREEN',
      message: msg,
      entryCountAfter: nextEntries,
      exitCountAfter: nextExits,
      timestamp: nowIso,
    };
    store.logs.set(scanId, logEntry);

    return {
      scanType: 'team_member',
      valid: true,
      statusCode: 200,
      scanOutcome: 'ACCESS_GRANTED',
      statusColor: 'GREEN',
      direction,
      message: msg,
      rejectionReason: null,
      scanId,
      timestamp: nowIso,
      scannedLocation,
      matchedCategories: matched,
      member: toPublicTeamMember(updatedMember),
      logEntry,
    };
  });
}

// ============================================================================
// ANALYTICS, SCANNING HISTORY & FILTERED REPORTS
// ============================================================================

export async function listTeamAccessScanLogs(
  eventId?: string
): Promise<TeamAccessScanLogDocument[]> {
  const store = getTeamMemoryStore();
  const merged = new Map<string, TeamAccessScanLogDocument>();

  for (const log of store.logs.values()) {
    if (!eventId || eventId === 'all' || log.eventId === eventId) {
      merged.set(log.scanId, { ...log });
    }
  }

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.TEAM_ACCESS_SCAN_LOGS)
        .get();
      for (const doc of snap.docs) {
        const log = doc.data() as TeamAccessScanLogDocument;
        if (!eventId || eventId === 'all' || log.eventId === eventId) {
          merged.set(log.scanId, log);
          store.logs.set(log.scanId, log);
        }
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return Array.from(merged.values()).sort((a, b) =>
    (b.timestamp || '').localeCompare(a.timestamp || '')
  );
}

export interface TeamScanLogFilterOptions {
  eventId?: string;
  memberId?: string;
  search?: string;
  category?: string;
  locationId?: string;
  direction?: TeamScanDirection | 'ALL';
  outcome?: TeamScanOutcome | 'ALL';
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export async function queryTeamAccessScanLogs(
  filters: TeamScanLogFilterOptions = {}
): Promise<TeamAccessScanLogDocument[]> {
  const all = await listTeamAccessScanLogs(filters.eventId);
  const memberFilter = filters.memberId?.trim().toUpperCase();
  const searchLower = filters.search?.trim().toLowerCase();
  const categoryLower =
    filters.category && filters.category !== 'ALL'
      ? filters.category.trim().toLowerCase()
      : '';
  const locationFilter =
    filters.locationId && filters.locationId !== 'ALL'
      ? filters.locationId.trim().toUpperCase()
      : '';
  const dirFilter =
    filters.direction && filters.direction !== 'ALL' ? filters.direction : '';
  const outcomeFilter =
    filters.outcome && filters.outcome !== 'ALL' ? filters.outcome : '';

  const fromMs = filters.dateFrom ? Date.parse(filters.dateFrom) : NaN;
  const toMs = filters.dateTo
    ? Date.parse(
        filters.dateTo.length === 10
          ? `${filters.dateTo}T23:59:59.999Z`
          : filters.dateTo
      )
    : NaN;

  const filtered = all.filter((log) => {
    if (memberFilter && (log.memberId || '').toUpperCase() !== memberFilter) {
      return false;
    }
    if (dirFilter && log.direction !== dirFilter) {
      return false;
    }
    if (outcomeFilter && log.scanOutcome !== outcomeFilter) {
      return false;
    }
    if (
      locationFilter &&
      log.locationId.toUpperCase() !== locationFilter &&
      log.locationName.toUpperCase() !== locationFilter
    ) {
      return false;
    }
    if (categoryLower) {
      const allCats = [
        ...(log.matchedCategories || []),
        ...(log.memberCategories || []),
        ...(log.requiredCategories || []),
      ].map((c) => c.toLowerCase());
      if (!allCats.includes(categoryLower)) return false;
    }
    if (!Number.isNaN(fromMs) || !Number.isNaN(toMs)) {
      const ts = Date.parse(log.timestamp);
      if (!Number.isNaN(fromMs) && ts < fromMs) return false;
      if (!Number.isNaN(toMs) && ts > toMs) return false;
    }
    if (searchLower) {
      const hay = `${log.memberId || ''} ${log.memberName || ''} ${log.memberPhone || ''} ${log.locationName || ''} ${log.scannerName || ''}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  if (filters.limit && filters.limit > 0) {
    return filtered.slice(0, filters.limit);
  }
  return filtered;
}

export async function getTeamAccessDashboardOverview(
  eventId?: string
): Promise<{
  members: PublicTeamMemberRecord[];
  stats: TeamAccessDashboardStats;
  recentLogs: TeamAccessScanLogDocument[];
}> {
  const [members, logs] = await Promise.all([
    listTeamAccessMembers(eventId),
    listTeamAccessScanLogs(eventId),
  ]);

  const categorySet = new Set<string>(DEFAULT_TEAM_ACCESS_CATEGORIES);
  const categoryStatsMap = new Map<
    string,
    {
      category: string;
      memberCount: number;
      entries: number;
      exits: number;
      denied: number;
    }
  >();

  const ensureCat = (rawName: string) => {
    const clean = rawName.trim();
    const key = clean.toLowerCase();
    let entry = categoryStatsMap.get(key);
    if (!entry) {
      entry = {
        category: clean,
        memberCount: 0,
        entries: 0,
        exits: 0,
        denied: 0,
      };
      categoryStatsMap.set(key, entry);
      categorySet.add(clean);
    }
    return entry;
  };

  for (const preset of DEFAULT_TEAM_ACCESS_CATEGORIES) {
    ensureCat(preset);
  }

  let activeQrCodes = 0;
  let inactiveQrCodes = 0;
  let currentlyInside = 0;

  for (const m of members) {
    if (m.active && m.qrStatus === 'active') activeQrCodes += 1;
    else inactiveQrCodes += 1;

    if (m.currentPresence === 'INSIDE') currentlyInside += 1;

    for (const cat of m.accessCategories) {
      ensureCat(cat).memberCount += 1;
    }
  }

  let totalSuccessfulEntries = 0;
  let totalExits = 0;
  let totalDeniedScans = 0;
  let totalInvalidOrInactiveScans = 0;

  const locationMap = new Map<
    string,
    {
      locationId: string;
      locationName: string;
      entries: number;
      exits: number;
      denied: number;
      invalid: number;
    }
  >();

  for (const log of logs) {
    const locKey = (log.locationId || log.locationName || 'UNKNOWN').toUpperCase();
    let locEntry = locationMap.get(locKey);
    if (!locEntry) {
      locEntry = {
        locationId: log.locationId || locKey,
        locationName: log.locationName || log.locationId || 'Gate',
        entries: 0,
        exits: 0,
        denied: 0,
        invalid: 0,
      };
      locationMap.set(locKey, locEntry);
    }

    if (log.scanOutcome === 'ACCESS_GRANTED') {
      if (log.direction === 'OUT') {
        totalExits += 1;
        locEntry.exits += 1;
      } else {
        totalSuccessfulEntries += 1;
        locEntry.entries += 1;
      }
      const attributedCats =
        log.matchedCategories.length > 0
          ? log.matchedCategories
          : log.memberCategories;
      for (const c of attributedCats) {
        const catBucket = ensureCat(c);
        if (log.direction === 'OUT') catBucket.exits += 1;
        else catBucket.entries += 1;
      }
    } else if (log.scanOutcome === 'ACCESS_DENIED') {
      totalDeniedScans += 1;
      locEntry.denied += 1;
      for (const c of log.requiredCategories) {
        ensureCat(c).denied += 1;
      }
    } else {
      totalInvalidOrInactiveScans += 1;
      locEntry.invalid += 1;
    }
  }

  const stats: TeamAccessDashboardStats = {
    totalMembers: members.length,
    activeQrCodes,
    inactiveQrCodes,
    currentlyInside,
    totalScans: logs.length,
    totalSuccessfulEntries,
    totalExits,
    totalDeniedScans,
    totalInvalidOrInactiveScans,
    entriesByCategory: Array.from(categoryStatsMap.values()).sort(
      (a, b) => b.entries - a.entries || b.memberCount - a.memberCount
    ),
    entriesByLocation: Array.from(locationMap.values()).sort(
      (a, b) => b.entries + b.exits - (a.entries + a.exits)
    ),
    availableCategories: Array.from(categorySet),
  };

  return {
    members: members.map(toPublicTeamMember),
    stats,
    recentLogs: logs.slice(0, 100),
  };
}
