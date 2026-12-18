import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  getTicketingAuth,
  getTicketingFirestore,
  isTicketingAdminConfigured,
} from '@/lib/firebaseAdmin';
import {
  RestApiError,
  type AtomicFieldAssignment,
  type AtomicFieldIncrement,
  type RestFirestore,
} from '@/lib/firebase/rest-admin';
import {
  calculateTicketPricing,
  normalizeNepalMobileE164,
} from '@/lib/pricing';
import { EVENTS_DATA } from '@/config/events-data';
import {
  encryptQrTokenForStorage,
  extractQrTokenFromScanInput,
  generateCryptographicQrToken,
  hashQrToken,
} from './qrToken';
import {
  BOOKING_HOLD_MINUTES,
  MAX_TICKETS_PER_BOOKING,
  TICKETING_COLLECTIONS,
  type BookingDocument,
  type BookingUniquenessLock,
  type ConcertEventDocument,
  type CreateQrBatchRequest,
  type GateMonitoringStats,
  type GateTimelineBucket,
  type InternalCreateBookingInput,
  type IssuedTicketWithToken,
  type ManualQrPaymentConfig,
  type MonitoringStatsDocument,
  type PaymentDocument,
  type PreviousCheckInDetails,
  type PublicBookingSummary,
  type PublicTicketAvailability,
  type PublicTicketRecord,
  type QrBatchCategorySummary,
  type QrBatchDocument,
  type QrBatchScanStats,
  type ScanLogDocument,
  type ScannerDocument,
  type TicketDocument,
  type TicketTypeDocument,
} from './types';
import {
  DEFAULT_CONCERT_EVENT_ID,
  DEFAULT_GENERAL_TICKET_TYPE_ID,
  DEFAULT_MANUAL_QR_CONFIG,
  SEEDED_CONCERT_EVENT,
  SEEDED_GENERAL_TICKET_TYPE,
} from './seed';

interface ScannerLaunchLinkRecord {
  codeHash: string;
  scannerId: string;
  expiresAt: number;
}

interface MemoryTicketingStore {
  events: Map<string, ConcertEventDocument>;
  ticketTypes: Map<string, TicketTypeDocument>;
  bookings: Map<string, BookingDocument>;
  payments: Map<string, PaymentDocument>;
  tickets: Map<string, TicketDocument>;
  locks: Map<string, BookingUniquenessLock>;
  scanners: Map<string, ScannerDocument>;
  scanLogs: Map<string, ScanLogDocument>;
  qrBatches: Map<string, QrBatchDocument>;
  deletedScannerUids: Set<string>;
  deletedScannerIds: Set<string>;
  scannerLaunchLinks: Map<string, ScannerLaunchLinkRecord>;
  gatewayConfig: ManualQrPaymentConfig;
  lockChain: Promise<void>;
}

const globalTicketing = globalThis as typeof globalThis & {
  __jmmTicketingStoreV3?: MemoryTicketingStore;
  __jmmTicketingFirestoreSeededV3?: boolean;
  __jmmQuotaFallbackUntil?: number;
};

const QUOTA_FALLBACK_COOLDOWN_MS = 2 * 60 * 1000;
const LOCAL_FALLBACK_STORE_PATH = path.join(
  process.cwd(),
  '.jmm-local-ticketing-store.json'
);

export function isFirestoreQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    code?: unknown;
    status?: unknown;
    details?: unknown;
    message?: unknown;
  };
  const text = `${String(e.details ?? '')} ${String(e.message ?? '')}`;
  return (
    e.code === 8 ||
    e.status === 429 ||
    e.code === 'resource-exhausted' ||
    text.includes('RESOURCE_EXHAUSTED') ||
    text.includes('Quota exceeded')
  );
}

function isFirestoreIndexError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: unknown; message?: unknown };
  const msg = String(e.message ?? '');
  return (
    (e.status === 400 || e.status === 412) &&
    (msg.includes('FAILED_PRECONDITION') || msg.includes('requires an index'))
  );
}

export function formatNepalTime(iso?: string | null): string {
  if (!iso) return 'unknown time';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kathmandu',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(d);
  } catch {
    return d.toISOString();
  }
}

function formatNepalBucketLabel(ms: number): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kathmandu',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    const d = new Date(ms);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  }
}

export function isQuotaFallbackActive(): boolean {
  return Date.now() < (globalTicketing.__jmmQuotaFallbackUntil ?? 0);
}

export function activateQuotaFallback(err?: unknown): void {
  const alreadyActive = isQuotaFallbackActive();
  globalTicketing.__jmmQuotaFallbackUntil =
    Date.now() + QUOTA_FALLBACK_COOLDOWN_MS;
  if (!alreadyActive) {
    console.warn(
      '[Ticketing Storage] Firestore Spark quota exhausted — using persistent local fallback store (.jmm-local-ticketing-store.json):',
      err instanceof Error ? err.message : String(err ?? '')
    );
  }
}

export function shouldUseFirestorePrimary(): boolean {
  return isTicketingAdminConfigured() && !isQuotaFallbackActive();
}

function hydrateMemoryStoreFromDisk(store: MemoryTicketingStore): void {
  try {
    if (!fs.existsSync(LOCAL_FALLBACK_STORE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(LOCAL_FALLBACK_STORE_PATH, 'utf8')) as Record<
      string,
      unknown
    >;
    if (Array.isArray(raw.events)) {
      store.events = new Map(raw.events as Array<[string, ConcertEventDocument]>);
    }
    if (Array.isArray(raw.ticketTypes)) {
      store.ticketTypes = new Map(
        raw.ticketTypes as Array<[string, TicketTypeDocument]>
      );
    }
    if (Array.isArray(raw.bookings)) {
      store.bookings = new Map(raw.bookings as Array<[string, BookingDocument]>);
    }
    if (Array.isArray(raw.payments)) {
      store.payments = new Map(raw.payments as Array<[string, PaymentDocument]>);
    }
    if (Array.isArray(raw.tickets)) {
      store.tickets = new Map(raw.tickets as Array<[string, TicketDocument]>);
    }
    if (Array.isArray(raw.locks)) {
      store.locks = new Map(
        raw.locks as Array<[string, BookingUniquenessLock]>
      );
    }
    if (Array.isArray(raw.scanners)) {
      store.scanners = new Map(raw.scanners as Array<[string, ScannerDocument]>);
    }
    if (Array.isArray(raw.scanLogs)) {
      store.scanLogs = new Map(raw.scanLogs as Array<[string, ScanLogDocument]>);
    }
    if (Array.isArray(raw.qrBatches)) {
      store.qrBatches = new Map(raw.qrBatches as Array<[string, QrBatchDocument]>);
    }
    if (Array.isArray(raw.deletedScannerUids)) {
      store.deletedScannerUids = new Set(raw.deletedScannerUids as string[]);
    }
    if (Array.isArray(raw.deletedScannerIds)) {
      store.deletedScannerIds = new Set(raw.deletedScannerIds as string[]);
    }
    if (Array.isArray(raw.scannerLaunchLinks)) {
      const nowMs = Date.now();
      store.scannerLaunchLinks = new Map(
        (raw.scannerLaunchLinks as Array<[string, ScannerLaunchLinkRecord]>).filter(
          ([, rec]) => rec && typeof rec.expiresAt === 'number' && rec.expiresAt > nowMs
        )
      );
    }
    if (raw.gatewayConfig && typeof raw.gatewayConfig === 'object') {
      store.gatewayConfig = raw.gatewayConfig as ManualQrPaymentConfig;
    }
  } catch {
    // Ignore corrupt or unreadable local fallback file and keep clean defaults
  }
}

function persistMemoryStoreToDisk(store: MemoryTicketingStore): void {
  try {
    const nowMs = Date.now();
    const activeLinks = Array.from(store.scannerLaunchLinks.entries()).filter(
      ([, rec]) => rec.expiresAt > nowMs
    );
    const payload = {
      events: Array.from(store.events.entries()),
      ticketTypes: Array.from(store.ticketTypes.entries()),
      bookings: Array.from(store.bookings.entries()),
      payments: Array.from(store.payments.entries()),
      tickets: Array.from(store.tickets.entries()),
      locks: Array.from(store.locks.entries()),
      scanners: Array.from(store.scanners.entries()),
      scanLogs: Array.from(store.scanLogs.entries()),
      qrBatches: Array.from(store.qrBatches.entries()),
      deletedScannerUids: Array.from(store.deletedScannerUids),
      deletedScannerIds: Array.from(store.deletedScannerIds),
      scannerLaunchLinks: activeLinks,
      gatewayConfig: store.gatewayConfig,
    };
    fs.writeFileSync(
      LOCAL_FALLBACK_STORE_PATH,
      JSON.stringify(payload),
      'utf8'
    );
  } catch {
    // Non-fatal in read-only environments
  }
}

function getMemoryStore(): MemoryTicketingStore {
  if (!globalTicketing.__jmmTicketingStoreV3) {
    const events = new Map<string, ConcertEventDocument>([
      [DEFAULT_CONCERT_EVENT_ID, { ...SEEDED_CONCERT_EVENT }],
    ]);
    const ticketTypes = new Map<string, TicketTypeDocument>([
      [
        DEFAULT_GENERAL_TICKET_TYPE_ID,
        {
          ...SEEDED_GENERAL_TICKET_TYPE,
          perks: [...SEEDED_GENERAL_TICKET_TYPE.perks],
        },
      ],
    ]);

    const initialStore: MemoryTicketingStore = {
      events,
      ticketTypes,
      bookings: new Map(),
      payments: new Map(),
      tickets: new Map(),
      locks: new Map(),
      scanners: new Map(),
      scanLogs: new Map(),
      qrBatches: new Map(),
      deletedScannerUids: new Set(),
      deletedScannerIds: new Set(),
      scannerLaunchLinks: new Map(),
      gatewayConfig: { ...DEFAULT_MANUAL_QR_CONFIG },
      lockChain: Promise.resolve(),
    };
    hydrateMemoryStoreFromDisk(initialStore);
    globalTicketing.__jmmTicketingStoreV3 = initialStore;
  }
  return globalTicketing.__jmmTicketingStoreV3;
}

async function withMemoryLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const store = getMemoryStore();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = store.lockChain;
  store.lockChain = previous.then(() => next);
  await previous;
  try {
    const result = await fn();
    persistMemoryStoreToDisk(store);
    return result;
  } finally {
    release();
  }
}

export function buildPhoneLockId(eventId: string, e164Phone: string): string {
  return `phone_${eventId}_${e164Phone.replace(/\D/g, '')}`;
}

export function buildEmailLockId(eventId: string, cleanEmail: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(cleanEmail.trim().toLowerCase())
    .digest('hex')
    .slice(0, 32);
  return `email_${eventId}_${hash}`;
}

export function generateBookingId(): string {
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `JMM-AA26-${rand}`;
}

export function generateTicketId(): string {
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `TKT-JMM-${rand}`;
}

export function generateScanId(): string {
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `SCAN-${Date.now()}-${rand}`;
}

export function generateScannerId(): string {
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SCN-${rand}`;
}

export function generateAccessToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function toPublicBookingSummary(
  booking: BookingDocument
): PublicBookingSummary {
  const { accessToken: _token, idempotencyKey: _idem, ...rest } = booking;
  void _token;
  void _idem;
  return rest;
}

export function toPublicTicketRecord(
  ticket: TicketDocument
): PublicTicketRecord {
  const {
    qrTokenEncrypted: _enc,
    qrTokenHash: _hash,
    ...rest
  } = ticket;
  void _enc;
  void _hash;
  return rest;
}

export function toPublicTicketAvailability(
  ticketType: TicketTypeDocument
): PublicTicketAvailability {
  return {
    ticketTypeId: ticketType.ticketTypeId,
    eventId: ticketType.eventId,
    category: ticketType.category,
    description: ticketType.description,
    perks: ticketType.perks,
    availableQuantity: ticketType.availableQuantity,
    maxPerOrder: Math.min(
      MAX_TICKETS_PER_BOOKING,
      Math.max(1, ticketType.maxPerOrder || MAX_TICKETS_PER_BOOKING)
    ),
    status:
      ticketType.availableQuantity <= 0 ? 'sold_out' : ticketType.status,
  };
}

const REMOVED_LEGACY_TERMS = new Set([
  'Strictly 1 General ticket is permitted per unique Nepal mobile number (+977) and per unique email address.',
  'Attendees must present their official JAY MEDIA e-ticket along with a valid government-issued photo ID matching the booking details at Itahari Stadium.',
]);

function toFirestoreEventPayload(
  event: ConcertEventDocument
): Record<string, unknown> {
  const { highlights, ...rest } = event;
  return { ...rest, bookingHighlights: highlights };
}

async function ensureFirestoreTicketingSeeded(): Promise<void> {
  if (!shouldUseFirestorePrimary()) return;
  if (globalTicketing.__jmmTicketingFirestoreSeededV3) return;

  try {
    const db = getTicketingFirestore();
    const eventRef = db
      .collection(TICKETING_COLLECTIONS.EVENTS)
      .doc(DEFAULT_CONCERT_EVENT_ID);
    const ticketRef = db
      .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
      .doc(DEFAULT_GENERAL_TICKET_TYPE_ID);

    const [eventSnap, ticketSnap] = await Promise.all([
      eventRef.get(),
      ticketRef.get(),
    ]);

    const portfolioAtif = EVENTS_DATA.find(
      (e) => e.slug === DEFAULT_CONCERT_EVENT_ID
    );

    if (!eventSnap.exists) {
      await eventRef.set(
        {
          ...(portfolioAtif || {}),
          ...toFirestoreEventPayload(SEEDED_CONCERT_EVENT),
        },
        { merge: true }
      );
    } else {
      const existingData = eventSnap.data() || {};
      const existingTerms = Array.isArray(existingData.termsAndConditions)
        ? existingData.termsAndConditions.map(String)
        : [];
      const hasLegacyTerms = existingTerms.some((t) =>
        REMOVED_LEGACY_TERMS.has(t)
      );

      if (!existingData.eventId || !existingData.eventName) {
        await eventRef.set(
          {
            ...toFirestoreEventPayload(SEEDED_CONCERT_EVENT),
            slug: existingData.slug || DEFAULT_CONCERT_EVENT_ID,
            title: existingData.title || portfolioAtif?.title || 'Eastern Echoes',
          },
          { merge: true }
        );
      } else if (hasLegacyTerms) {
        await eventRef.set(
          {
            termsAndConditions: existingTerms.filter(
              (t) => !REMOVED_LEGACY_TERMS.has(t)
            ),
          },
          { merge: true }
        );
      }
    }

    if (!ticketSnap.exists) {
      await ticketRef.set(SEEDED_GENERAL_TICKET_TYPE);
    } else {
      const tData = ticketSnap.data() as TicketTypeDocument;
      if (!tData.maxPerOrder || tData.maxPerOrder < MAX_TICKETS_PER_BOOKING) {
        await ticketRef.set(
          { maxPerOrder: MAX_TICKETS_PER_BOOKING },
          { merge: true }
        );
      }
    }

    globalTicketing.__jmmTicketingFirestoreSeededV3 = true;
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      activateQuotaFallback(err);
      return;
    }
    throw err;
  }
}

function mapRawToConcertEvent(
  raw: Record<string, unknown> | undefined
): ConcertEventDocument {
  if (!raw) return { ...SEEDED_CONCERT_EVENT };
  return {
    eventId: String(raw.eventId || raw.slug || SEEDED_CONCERT_EVENT.eventId),
    organizer: String(raw.organizer || SEEDED_CONCERT_EVENT.organizer),
    eventName: String(raw.eventName || SEEDED_CONCERT_EVENT.eventName),
    artistName: String(raw.artistName || SEEDED_CONCERT_EVENT.artistName),
    artistBio: String(raw.artistBio || SEEDED_CONCERT_EVENT.artistBio),
    tourSubtitle: String(raw.tourSubtitle || SEEDED_CONCERT_EVENT.tourSubtitle),
    description: String(
      raw.description || raw.overview || SEEDED_CONCERT_EVENT.description
    ),
    venue: String(raw.venue || SEEDED_CONCERT_EVENT.venue),
    venueCity: String(raw.venueCity || SEEDED_CONCERT_EVENT.venueCity),
    eventDate: String(raw.eventDate || SEEDED_CONCERT_EVENT.eventDate),
    eventDateDisplay: String(
      raw.eventDateDisplay || SEEDED_CONCERT_EVENT.eventDateDisplay
    ),
    eventTime: String(raw.eventTime || SEEDED_CONCERT_EVENT.eventTime),
    doorsOpenTime: String(
      raw.doorsOpenTime || SEEDED_CONCERT_EVENT.doorsOpenTime
    ),
    bannerImage: String(
      raw.bannerImage || raw.coverBanner || SEEDED_CONCERT_EVENT.bannerImage
    ),
    stageImage: String(
      raw.stageImage || raw.heroStageImage || SEEDED_CONCERT_EVENT.stageImage
    ),
    status:
      raw.status === 'draft' ||
      raw.status === 'sold_out' ||
      raw.status === 'completed'
        ? raw.status
        : 'published',
    termsAndConditions: Array.isArray(raw.termsAndConditions)
      ? raw.termsAndConditions
          .map(String)
          .filter((t) => !REMOVED_LEGACY_TERMS.has(t))
      : [...SEEDED_CONCERT_EVENT.termsAndConditions],
    highlights: Array.isArray(raw.bookingHighlights)
      ? raw.bookingHighlights.map(String)
      : [...SEEDED_CONCERT_EVENT.highlights],
    createdAt: String(raw.createdAt || SEEDED_CONCERT_EVENT.createdAt),
    updatedAt: String(raw.updatedAt || SEEDED_CONCERT_EVENT.updatedAt),
  };
}

function normalizeGuestNames(
  quantity: number,
  primaryCustomerName: string,
  supplied?: string[]
): string[] {
  const result: string[] = [];
  for (let i = 0; i < quantity; i += 1) {
    const raw = supplied?.[i]?.trim();
    if (raw) {
      result.push(raw);
    } else if (i === 0) {
      result.push(primaryCustomerName);
    } else {
      result.push(`${primaryCustomerName} (Guest ${i + 1})`);
    }
  }
  return result;
}

export class TicketingError extends Error {
  statusCode: number;
  code: string;
  field?: 'mobileNumber' | 'email' | 'photoUrl' | 'accessCategories' | string;

  constructor(
    message: string,
    statusCode = 400,
    code = 'TICKETING_ERROR',
    field?: 'mobileNumber' | 'email' | 'photoUrl' | 'accessCategories' | string
  ) {
    super(message);
    this.name = 'TicketingError';
    this.statusCode = statusCode;
    this.code = code;
    this.field = field;
  }
}

export async function releaseExpiredBookings(
  nowIso: string = new Date().toISOString()
): Promise<number> {
  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const pendingSnap = await db
      .collection(TICKETING_COLLECTIONS.BOOKINGS)
      .where('bookingStatus', '==', 'pending')
      .get();

    let releasedCount = 0;
    for (const docSnap of pendingSnap.docs) {
      const data = docSnap.data() as BookingDocument;
      if (data.reservationReleased || data.expiresAt > nowIso) {
        continue;
      }

      await db.runTransaction(async (tx) => {
        const freshBookingSnap = await tx.get(docSnap.ref);
        if (!freshBookingSnap.exists) return;
        const freshBooking = freshBookingSnap.data() as BookingDocument;
        if (
          freshBooking.bookingStatus !== 'pending' ||
          freshBooking.reservationReleased ||
          freshBooking.expiresAt > nowIso
        ) {
          return;
        }

        const ticketRef = db
          .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
          .doc(freshBooking.ticketTypeId);
        const pLockRef = db
          .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
          .doc(buildPhoneLockId(freshBooking.eventId, freshBooking.mobileNumber));
        const eLockRef = db
          .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
          .doc(buildEmailLockId(freshBooking.eventId, freshBooking.email));

        const [ticketSnap, pLockSnap, eLockSnap] = await Promise.all([
          tx.get(ticketRef),
          tx.get(pLockRef),
          tx.get(eLockRef),
        ]);

        if (ticketSnap.exists) {
          const ticketData = ticketSnap.data() as TicketTypeDocument;
          const restoredQty =
            ticketData.availableQuantity + freshBooking.quantity;
          tx.update(ticketRef, {
            availableQuantity: restoredQty,
            status:
              ticketData.status === 'inactive'
                ? 'inactive'
                : restoredQty > 0
                  ? 'active'
                  : 'sold_out',
            updatedAt: nowIso,
          });
        }

        if (
          pLockSnap.exists &&
          (pLockSnap.data() as BookingUniquenessLock).bookingId ===
            freshBooking.bookingId &&
          (pLockSnap.data() as BookingUniquenessLock).lockState === 'held_pending'
        ) {
          tx.delete(pLockRef);
        }

        if (
          eLockSnap.exists &&
          (eLockSnap.data() as BookingUniquenessLock).bookingId ===
            freshBooking.bookingId &&
          (eLockSnap.data() as BookingUniquenessLock).lockState === 'held_pending'
        ) {
          tx.delete(eLockRef);
        }

        tx.update(docSnap.ref, {
          bookingStatus: 'expired',
          paymentStatus: 'expired',
          reservationReleased: true,
          updatedAt: nowIso,
        });
        releasedCount += 1;
      });
    }

    return releasedCount;
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    let releasedCount = 0;
    for (const booking of store.bookings.values()) {
      if (
        booking.bookingStatus === 'pending' &&
        !booking.reservationReleased &&
        booking.expiresAt <= nowIso
      ) {
        const ticketType = store.ticketTypes.get(booking.ticketTypeId);
        if (ticketType) {
          ticketType.availableQuantity += booking.quantity;
          if (ticketType.status !== 'inactive') {
            ticketType.status =
              ticketType.availableQuantity > 0 ? 'active' : 'sold_out';
          }
          ticketType.updatedAt = nowIso;
        }

        const pId = buildPhoneLockId(booking.eventId, booking.mobileNumber);
        const eId = buildEmailLockId(booking.eventId, booking.email);
        const pLock = store.locks.get(pId);
        if (
          pLock &&
          pLock.bookingId === booking.bookingId &&
          pLock.lockState === 'held_pending'
        ) {
          store.locks.delete(pId);
        }
        const eLock = store.locks.get(eId);
        if (
          eLock &&
          eLock.bookingId === booking.bookingId &&
          eLock.lockState === 'held_pending'
        ) {
          store.locks.delete(eId);
        }

        booking.bookingStatus = 'expired';
        booking.paymentStatus = 'expired';
        booking.reservationReleased = true;
        booking.updatedAt = nowIso;
        releasedCount += 1;
      }
    }
    return releasedCount;
  });
}

export async function getConcertBookingPageData(
  eventId: string = DEFAULT_CONCERT_EVENT_ID
): Promise<{
  event: ConcertEventDocument;
  ticketType: TicketTypeDocument;
  publicTicket: PublicTicketAvailability;
  qrConfig: ManualQrPaymentConfig;
}> {
  await releaseExpiredBookings();

  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const [eventSnap, ticketsSnap, gwSnap] = await Promise.all([
      db.collection(TICKETING_COLLECTIONS.EVENTS).doc(eventId).get(),
      db
        .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
        .where('eventId', '==', eventId)
        .get(),
      db
        .collection(TICKETING_COLLECTIONS.GATEWAY_SETTINGS)
        .doc('default')
        .get(),
    ]);

    const event = mapRawToConcertEvent(
      eventSnap.exists
        ? (eventSnap.data() as Record<string, unknown>)
        : undefined
    );
    const firstTicketDoc = ticketsSnap.docs[0];
    const rawTicket = firstTicketDoc
      ? (firstTicketDoc.data() as TicketTypeDocument)
      : { ...SEEDED_GENERAL_TICKET_TYPE };
    const ticketType: TicketTypeDocument = {
      ...rawTicket,
      maxPerOrder: Math.max(1, rawTicket.maxPerOrder || MAX_TICKETS_PER_BOOKING),
    };
    const qrConfig = gwSnap.exists
      ? {
          ...DEFAULT_MANUAL_QR_CONFIG,
          ...(gwSnap.data() as Partial<ManualQrPaymentConfig>),
        }
      : { ...DEFAULT_MANUAL_QR_CONFIG };

    return {
      event,
      ticketType,
      publicTicket: toPublicTicketAvailability(ticketType),
      qrConfig,
    };
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  const event = store.events.get(eventId) || { ...SEEDED_CONCERT_EVENT };
  const ticketType =
    Array.from(store.ticketTypes.values()).find((t) => t.eventId === eventId) ||
    { ...SEEDED_GENERAL_TICKET_TYPE };

  return {
    event: { ...event },
    ticketType: { ...ticketType },
    publicTicket: toPublicTicketAvailability(ticketType),
    qrConfig: { ...store.gatewayConfig },
  };
}

/**
 * Atomically reserves `input.quantity` (`1..10`) tickets under a single booking.
 * Supports per-guest name assignment (`guestNames`) so each guest receives an individual QR ticket.
 */
export async function createPendingBooking(
  input: InternalCreateBookingInput
): Promise<{ booking: BookingDocument; reusedExisting: boolean }> {
  const quantity = Math.floor(input.quantity);
  if (quantity < 1 || quantity > MAX_TICKETS_PER_BOOKING) {
    throw new TicketingError(
      `Please select between 1 and ${MAX_TICKETS_PER_BOOKING} tickets per booking.`,
      400,
      'INVALID_QUANTITY'
    );
  }

  const normalizedPhone = normalizeNepalMobileE164(input.mobileNumber);
  if (!normalizedPhone) {
    throw new TicketingError(
      'Please enter a valid 10-digit mobile number.',
      400,
      'INVALID_PHONE',
      'mobileNumber'
    );
  }

  const normalizedEmail = input.email.trim().toLowerCase();
  const cleanName = input.customerName.trim();
  const guestNames = normalizeGuestNames(quantity, cleanName, input.guestNames);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(
    now.getTime() + BOOKING_HOLD_MINUTES * 60 * 1000
  ).toISOString();

  const pLockId = buildPhoneLockId(input.eventId, normalizedPhone);
  const eLockId = buildEmailLockId(input.eventId, normalizedEmail);

  await releaseExpiredBookings(nowIso);

  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const eventRef = db
      .collection(TICKETING_COLLECTIONS.EVENTS)
      .doc(input.eventId);
    const ticketRef = db
      .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
      .doc(input.ticketTypeId);
    const pLockRef = db
      .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
      .doc(pLockId);
    const eLockRef = db
      .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
      .doc(eLockId);

    return db.runTransaction(async (tx) => {
      const [eventSnap, ticketSnap, pLockSnap, eLockSnap] = await Promise.all([
        tx.get(eventRef),
        tx.get(ticketRef),
        tx.get(pLockRef),
        tx.get(eLockRef),
      ]);

      if (!eventSnap.exists) {
        throw new TicketingError(
          'Selected event does not exist.',
          404,
          'EVENT_NOT_FOUND'
        );
      }
      if (!ticketSnap.exists) {
        throw new TicketingError(
          'Selected ticket category does not exist.',
          404,
          'TICKET_TYPE_NOT_FOUND'
        );
      }

      const event = mapRawToConcertEvent(
        eventSnap.data() as Record<string, unknown>
      );
      const ticketType = ticketSnap.data() as TicketTypeDocument;

      if (event.status !== 'published') {
        throw new TicketingError(
          'Ticket bookings are currently closed for this event.',
          400,
          'EVENT_CLOSED'
        );
      }
      if (ticketType.status === 'inactive') {
        throw new TicketingError(
          'This ticket category is currently unavailable.',
          400,
          'TICKET_INACTIVE'
        );
      }

      const effectiveMax = Math.min(
        MAX_TICKETS_PER_BOOKING,
        Math.max(1, ticketType.maxPerOrder || MAX_TICKETS_PER_BOOKING)
      );
      if (quantity > effectiveMax) {
        throw new TicketingError(
          `Maximum ${effectiveMax} tickets allowed per booking.`,
          400,
          'MAX_QUANTITY_EXCEEDED'
        );
      }

      const pLock = pLockSnap.exists
        ? (pLockSnap.data() as BookingUniquenessLock)
        : null;
      const eLock = eLockSnap.exists
        ? (eLockSnap.data() as BookingUniquenessLock)
        : null;

      if (!input.allowMultipleBookings) {
        if (
          pLock &&
          eLock &&
          pLock.bookingId === eLock.bookingId &&
          pLock.lockState === 'held_pending' &&
          (!pLock.expiresAt || pLock.expiresAt > nowIso)
        ) {
          const existingRef = db
            .collection(TICKETING_COLLECTIONS.BOOKINGS)
            .doc(pLock.bookingId);
          const existingSnap = await tx.get(existingRef);
          if (existingSnap.exists) {
            const existing = existingSnap.data() as BookingDocument;
            if (
              existing.bookingStatus === 'pending' &&
              !existing.reservationReleased
            ) {
              const qtyDelta = quantity - existing.quantity;
              if (qtyDelta > ticketType.availableQuantity) {
                throw new TicketingError(
                  `Only ${ticketType.availableQuantity + existing.quantity} tickets remaining.`,
                  409,
                  'INSUFFICIENT_TICKETS'
                );
              }
              const pricing = calculateTicketPricing(ticketType, quantity);
              const nextAvailable = ticketType.availableQuantity - qtyDelta;
              const updated: BookingDocument = {
                ...existing,
                customerName: cleanName,
                guestNames,
                quantity,
                unitOriginalPrice: pricing.unitOriginalPrice,
                unitDiscountAmount: pricing.unitDiscountAmount,
                unitFinalPrice: pricing.unitFinalPrice,
                originalAmount: pricing.originalAmount,
                discountAmount: pricing.discountAmount,
                totalAmount: pricing.totalAmount,
                expiresAt: expiresAtIso,
                updatedAt: nowIso,
              };
              tx.update(ticketRef, {
                availableQuantity: nextAvailable,
                status: nextAvailable > 0 ? 'active' : 'sold_out',
                updatedAt: nowIso,
              });
              tx.set(existingRef, updated);
              tx.update(pLockRef, { expiresAt: expiresAtIso, updatedAt: nowIso });
              tx.update(eLockRef, { expiresAt: expiresAtIso, updatedAt: nowIso });
              return { booking: updated, reusedExisting: true };
            }
          }
        }

        if (
          pLock &&
          (pLock.lockState === 'locked_submitted' ||
            pLock.lockState === 'locked_confirmed' ||
            (pLock.lockState === 'held_pending' &&
              pLock.expiresAt &&
              pLock.expiresAt > nowIso))
        ) {
          throw new TicketingError(
            'A booking is already active or submitted with this mobile number.',
            409,
            'DUPLICATE_PHONE',
            'mobileNumber'
          );
        }

        if (
          eLock &&
          (eLock.lockState === 'locked_submitted' ||
            eLock.lockState === 'locked_confirmed' ||
            (eLock.lockState === 'held_pending' &&
              eLock.expiresAt &&
              eLock.expiresAt > nowIso))
        ) {
          throw new TicketingError(
            'A booking is already active or submitted with this email address.',
            409,
            'DUPLICATE_EMAIL',
            'email'
          );
        }
      }

      if (ticketType.availableQuantity < quantity) {
        throw new TicketingError(
          ticketType.availableQuantity === 0
            ? 'Tickets for this category are currently sold out.'
            : `Only ${ticketType.availableQuantity} ticket(s) remaining.`,
          409,
          'INSUFFICIENT_TICKETS'
        );
      }

      const pricing = calculateTicketPricing(ticketType, quantity);
      let bookingId = generateBookingId();
      let bookingRef = db
        .collection(TICKETING_COLLECTIONS.BOOKINGS)
        .doc(bookingId);
      while ((await tx.get(bookingRef)).exists) {
        bookingId = generateBookingId();
        bookingRef = db
          .collection(TICKETING_COLLECTIONS.BOOKINGS)
          .doc(bookingId);
      }

      const nextAvailable = ticketType.availableQuantity - quantity;
      const booking: BookingDocument = {
        bookingId,
        accessToken: generateAccessToken(),
        ...(input.idempotencyKey
          ? { idempotencyKey: input.idempotencyKey }
          : {}),
        eventId: event.eventId,
        eventName: event.eventName,
        artistName: event.artistName,
        venue: event.venue,
        eventDateDisplay: event.eventDateDisplay,
        eventTime: event.eventTime,
        ticketTypeId: ticketType.ticketTypeId,
        customerName: cleanName,
        mobileNumber: normalizedPhone,
        email: normalizedEmail,
        guestNames,
        ticketType: ticketType.category,
        quantity,
        unitOriginalPrice: pricing.unitOriginalPrice,
        unitDiscountAmount: pricing.unitDiscountAmount,
        unitFinalPrice: pricing.unitFinalPrice,
        originalAmount: pricing.originalAmount,
        discountAmount: pricing.discountAmount,
        totalAmount: pricing.totalAmount,
        currency: 'NPR',
        bookingStatus: 'pending',
        paymentStatus: 'pending',
        reservationReleased: false,
        expiresAt: expiresAtIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      tx.update(ticketRef, {
        availableQuantity: nextAvailable,
        status: nextAvailable > 0 ? 'active' : 'sold_out',
        updatedAt: nowIso,
      });
      tx.set(bookingRef, booking);

      if (!input.allowMultipleBookings) {
        tx.set(pLockRef, {
          lockId: pLockId,
          lockType: 'phone',
          normalizedValue: normalizedPhone,
          eventId: event.eventId,
          bookingId,
          lockState: 'held_pending',
          expiresAt: expiresAtIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        } satisfies BookingUniquenessLock);
        tx.set(eLockRef, {
          lockId: eLockId,
          lockType: 'email',
          normalizedValue: normalizedEmail,
          eventId: event.eventId,
          bookingId,
          lockState: 'held_pending',
          expiresAt: expiresAtIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        } satisfies BookingUniquenessLock);
      }

      return { booking, reusedExisting: false };
    });
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const event = store.events.get(input.eventId);
    const ticketType = store.ticketTypes.get(input.ticketTypeId);

    if (!event) {
      throw new TicketingError(
        'Selected event does not exist.',
        404,
        'EVENT_NOT_FOUND'
      );
    }
    if (!ticketType) {
      throw new TicketingError(
        'Selected ticket category does not exist.',
        404,
        'TICKET_TYPE_NOT_FOUND'
      );
    }
    if (event.status !== 'published') {
      throw new TicketingError(
        'Ticket bookings are currently closed for this event.',
        400,
        'EVENT_CLOSED'
      );
    }
    if (ticketType.status === 'inactive') {
      throw new TicketingError(
        'This ticket category is currently unavailable.',
        400,
        'TICKET_INACTIVE'
      );
    }

    const pLock = store.locks.get(pLockId);
    const eLock = store.locks.get(eLockId);

    if (!input.allowMultipleBookings) {
      if (
        pLock &&
        eLock &&
        pLock.bookingId === eLock.bookingId &&
        pLock.lockState === 'held_pending' &&
        (!pLock.expiresAt || pLock.expiresAt > nowIso)
      ) {
        const existing = store.bookings.get(pLock.bookingId);
        if (
          existing &&
          existing.bookingStatus === 'pending' &&
          !existing.reservationReleased
        ) {
          const qtyDelta = quantity - existing.quantity;
          if (qtyDelta > ticketType.availableQuantity) {
            throw new TicketingError(
              `Only ${ticketType.availableQuantity + existing.quantity} tickets remaining.`,
              409,
              'INSUFFICIENT_TICKETS'
            );
          }
          const pricing = calculateTicketPricing(ticketType, quantity);
          ticketType.availableQuantity -= qtyDelta;
          ticketType.status =
            ticketType.availableQuantity > 0 ? 'active' : 'sold_out';
          ticketType.updatedAt = nowIso;

          existing.customerName = cleanName;
          existing.guestNames = guestNames;
          existing.quantity = quantity;
          existing.unitOriginalPrice = pricing.unitOriginalPrice;
          existing.unitDiscountAmount = pricing.unitDiscountAmount;
          existing.unitFinalPrice = pricing.unitFinalPrice;
          existing.originalAmount = pricing.originalAmount;
          existing.discountAmount = pricing.discountAmount;
          existing.totalAmount = pricing.totalAmount;
          existing.expiresAt = expiresAtIso;
          existing.updatedAt = nowIso;
          pLock.expiresAt = expiresAtIso;
          pLock.updatedAt = nowIso;
          eLock.expiresAt = expiresAtIso;
          eLock.updatedAt = nowIso;
          return { booking: { ...existing }, reusedExisting: true };
        }
      }

      if (
        pLock &&
        (pLock.lockState === 'locked_submitted' ||
          pLock.lockState === 'locked_confirmed' ||
          (pLock.lockState === 'held_pending' &&
            pLock.expiresAt &&
            pLock.expiresAt > nowIso))
      ) {
        throw new TicketingError(
          'A booking is already active or submitted with this mobile number.',
          409,
          'DUPLICATE_PHONE',
          'mobileNumber'
        );
      }

      if (
        eLock &&
        (eLock.lockState === 'locked_submitted' ||
          eLock.lockState === 'locked_confirmed' ||
          (eLock.lockState === 'held_pending' &&
            eLock.expiresAt &&
            eLock.expiresAt > nowIso))
      ) {
        throw new TicketingError(
          'A booking is already active or submitted with this email address.',
          409,
          'DUPLICATE_EMAIL',
          'email'
        );
      }
    }

    if (ticketType.availableQuantity < quantity) {
      throw new TicketingError(
        ticketType.availableQuantity === 0
          ? 'Tickets for this category are currently sold out.'
          : `Only ${ticketType.availableQuantity} ticket(s) remaining.`,
        409,
        'INSUFFICIENT_TICKETS'
      );
    }

    const pricing = calculateTicketPricing(ticketType, quantity);
    let bookingId = generateBookingId();
    while (store.bookings.has(bookingId)) {
      bookingId = generateBookingId();
    }

    ticketType.availableQuantity -= quantity;
    ticketType.status =
      ticketType.availableQuantity > 0 ? 'active' : 'sold_out';
    ticketType.updatedAt = nowIso;

    const booking: BookingDocument = {
      bookingId,
      accessToken: generateAccessToken(),
      ...(input.idempotencyKey
        ? { idempotencyKey: input.idempotencyKey }
        : {}),
      eventId: event.eventId,
      eventName: event.eventName,
      artistName: event.artistName,
      venue: event.venue,
      eventDateDisplay: event.eventDateDisplay,
      eventTime: event.eventTime,
      ticketTypeId: ticketType.ticketTypeId,
      customerName: cleanName,
      mobileNumber: normalizedPhone,
      email: normalizedEmail,
      guestNames,
      ticketType: ticketType.category,
      quantity,
      unitOriginalPrice: pricing.unitOriginalPrice,
      unitDiscountAmount: pricing.unitDiscountAmount,
      unitFinalPrice: pricing.unitFinalPrice,
      originalAmount: pricing.originalAmount,
      discountAmount: pricing.discountAmount,
      totalAmount: pricing.totalAmount,
      currency: 'NPR',
      bookingStatus: 'pending',
      paymentStatus: 'pending',
      reservationReleased: false,
      expiresAt: expiresAtIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    store.bookings.set(bookingId, booking);
    if (!input.allowMultipleBookings) {
      store.locks.set(pLockId, {
        lockId: pLockId,
        lockType: 'phone',
        normalizedValue: normalizedPhone,
        eventId: event.eventId,
        bookingId,
        lockState: 'held_pending',
        expiresAt: expiresAtIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      store.locks.set(eLockId, {
        lockId: eLockId,
        lockType: 'email',
        normalizedValue: normalizedEmail,
        eventId: event.eventId,
        bookingId,
        lockState: 'held_pending',
        expiresAt: expiresAtIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    return { booking: { ...booking }, reusedExisting: false };
  });
}

export async function getBookingById(
  bookingId: string
): Promise<BookingDocument | null> {
  const cleanId = bookingId.trim();
  if (!cleanId) return null;

  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const snap = await db
      .collection(TICKETING_COLLECTIONS.BOOKINGS)
      .doc(cleanId)
      .get();
    return snap.exists ? (snap.data() as BookingDocument) : null;
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  const found = store.bookings.get(cleanId);
  return found ? { ...found } : null;
}

export function isAuthorizedForBooking(
  booking: BookingDocument,
  credentials: { token?: string | null }
): boolean {
  const supplied = credentials.token?.trim();
  const expected = booking.accessToken?.trim();
  if (!supplied || !expected) return false;
  const suppliedDigest = crypto.createHash('sha256').update(supplied).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(suppliedDigest, expectedDigest);
}

export async function expireOrCancelBooking(params: {
  bookingId: string;
  reason: 'expired' | 'cancelled';
}): Promise<BookingDocument | null> {
  const nowIso = new Date().toISOString();

  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const bookingRef = db
      .collection(TICKETING_COLLECTIONS.BOOKINGS)
      .doc(params.bookingId);

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(bookingRef);
      if (!snap.exists) return null;
      const booking = snap.data() as BookingDocument;

      if (
        booking.bookingStatus === 'confirmed' ||
        booking.paymentStatus === 'completed'
      ) {
        return booking;
      }

      const pLockRef = db
        .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
        .doc(buildPhoneLockId(booking.eventId, booking.mobileNumber));
      const eLockRef = db
        .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
        .doc(buildEmailLockId(booking.eventId, booking.email));
      const ticketRef = db
        .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
        .doc(booking.ticketTypeId);

      const [ticketSnap, pLockSnap, eLockSnap] = await Promise.all([
        tx.get(ticketRef),
        tx.get(pLockRef),
        tx.get(eLockRef),
      ]);

      if (!booking.reservationReleased && ticketSnap.exists) {
        const ticketData = ticketSnap.data() as TicketTypeDocument;
        const restored = ticketData.availableQuantity + booking.quantity;
        tx.update(ticketRef, {
          availableQuantity: restored,
          status:
            ticketData.status === 'inactive'
              ? 'inactive'
              : restored > 0
                ? 'active'
                : 'sold_out',
          updatedAt: nowIso,
        });
      }

      if (
        pLockSnap.exists &&
        (pLockSnap.data() as BookingUniquenessLock).bookingId ===
          booking.bookingId
      ) {
        tx.delete(pLockRef);
      }
      if (
        eLockSnap.exists &&
        (eLockSnap.data() as BookingUniquenessLock).bookingId ===
          booking.bookingId
      ) {
        tx.delete(eLockRef);
      }

      const updated: BookingDocument = {
        ...booking,
        bookingStatus: params.reason,
        paymentStatus: params.reason,
        reservationReleased: true,
        updatedAt: nowIso,
      };
      tx.set(bookingRef, updated);
      return updated;
    });
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const booking = store.bookings.get(params.bookingId);
    if (!booking) return null;
    if (
      booking.bookingStatus === 'confirmed' ||
      booking.paymentStatus === 'completed'
    ) {
      return { ...booking };
    }

    if (!booking.reservationReleased) {
      const ticketType = store.ticketTypes.get(booking.ticketTypeId);
      if (ticketType) {
        ticketType.availableQuantity += booking.quantity;
        if (ticketType.status !== 'inactive') {
          ticketType.status =
            ticketType.availableQuantity > 0 ? 'active' : 'sold_out';
        }
        ticketType.updatedAt = nowIso;
      }
    }

    const pId = buildPhoneLockId(booking.eventId, booking.mobileNumber);
    const eId = buildEmailLockId(booking.eventId, booking.email);
    if (store.locks.get(pId)?.bookingId === booking.bookingId) {
      store.locks.delete(pId);
    }
    if (store.locks.get(eId)?.bookingId === booking.bookingId) {
      store.locks.delete(eId);
    }

    booking.bookingStatus = params.reason;
    booking.paymentStatus = params.reason;
    booking.reservationReleased = true;
    booking.updatedAt = nowIso;
    return { ...booking };
  });
}

export async function submitManualQrBooking(params: {
  bookingId: string;
  paymentRemarks?: string;
}): Promise<{ booking: BookingDocument; payment: PaymentDocument }> {
  const nowIso = new Date().toISOString();
  const paymentId = `PAY-QR-${params.bookingId}`;
  const cleanRemarks = params.paymentRemarks?.trim().slice(0, 160) || '';

  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const bookingRef = db
      .collection(TICKETING_COLLECTIONS.BOOKINGS)
      .doc(params.bookingId);
    const paymentRef = db
      .collection(TICKETING_COLLECTIONS.PAYMENTS)
      .doc(paymentId);

    return db.runTransaction(async (tx) => {
      const [bookingSnap, paymentSnap] = await Promise.all([
        tx.get(bookingRef),
        tx.get(paymentRef),
      ]);

      if (!bookingSnap.exists) {
        throw new TicketingError('Booking not found.', 404, 'BOOKING_NOT_FOUND');
      }

      const booking = bookingSnap.data() as BookingDocument;

      if (
        (booking.bookingStatus === 'submitted' ||
          booking.bookingStatus === 'confirmed') &&
        paymentSnap.exists
      ) {
        return {
          booking,
          payment: paymentSnap.data() as PaymentDocument,
        };
      }

      if (booking.bookingStatus === 'cancelled') {
        throw new TicketingError(
          'This reservation was cancelled. Please create a new booking.',
          409,
          'BOOKING_CANCELLED'
        );
      }

      const pLockId = buildPhoneLockId(booking.eventId, booking.mobileNumber);
      const eLockId = buildEmailLockId(booking.eventId, booking.email);
      const pLockRef = db
        .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
        .doc(pLockId);
      const eLockRef = db
        .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
        .doc(eLockId);
      const ticketRef = db
        .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
        .doc(booking.ticketTypeId);

      const [pLockSnap, eLockSnap, ticketSnap] = await Promise.all([
        tx.get(pLockRef),
        tx.get(eLockRef),
        tx.get(ticketRef),
      ]);

      const pLock = pLockSnap.exists
        ? (pLockSnap.data() as BookingUniquenessLock)
        : null;
      const eLock = eLockSnap.exists
        ? (eLockSnap.data() as BookingUniquenessLock)
        : null;

      if (booking.reservationReleased) {
        if (!ticketSnap.exists) {
          throw new TicketingError(
            'Ticket inventory record not found.',
            500,
            'TICKET_TYPE_MISSING'
          );
        }
        const ticketType = ticketSnap.data() as TicketTypeDocument;
        if (ticketType.availableQuantity < booking.quantity) {
          throw new TicketingError(
            'Your reservation window expired and not enough tickets remain.',
            409,
            'SOLD_OUT'
          );
        }
        const nextAvail = ticketType.availableQuantity - booking.quantity;
        tx.update(ticketRef, {
          availableQuantity: nextAvail,
          status: nextAvail > 0 ? 'active' : 'sold_out',
          updatedAt: nowIso,
        });
      }

      const updatedBooking: BookingDocument = {
        ...booking,
        bookingStatus: 'submitted',
        paymentStatus: 'verification_pending',
        ...(cleanRemarks ? { paymentRemarks: cleanRemarks } : {}),
        reservationReleased: false,
        submittedAt: nowIso,
        updatedAt: nowIso,
      };

      const paymentDoc: PaymentDocument = {
        paymentId,
        bookingId: booking.bookingId,
        eventId: booking.eventId,
        paymentMethod: 'manual_qr',
        pidx: null,
        transactionId: cleanRemarks || null,
        qrTerminalId: DEFAULT_MANUAL_QR_CONFIG.terminalId,
        ...(cleanRemarks ? { paymentRemarks: cleanRemarks } : {}),
        amount: booking.totalAmount,
        paymentStatus: 'Submitted for Verification',
        verifiedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      tx.set(bookingRef, updatedBooking);
      tx.set(paymentRef, paymentDoc);
      if (!pLock || pLock.bookingId === booking.bookingId) {
        tx.set(pLockRef, {
          lockId: pLockId,
          lockType: 'phone',
          normalizedValue: booking.mobileNumber,
          eventId: booking.eventId,
          bookingId: booking.bookingId,
          lockState: 'locked_submitted',
          expiresAt: null,
          createdAt: pLock?.createdAt || nowIso,
          updatedAt: nowIso,
        } satisfies BookingUniquenessLock);
      }
      if (!eLock || eLock.bookingId === booking.bookingId) {
        tx.set(eLockRef, {
          lockId: eLockId,
          lockType: 'email',
          normalizedValue: booking.email,
          eventId: booking.eventId,
          bookingId: booking.bookingId,
          lockState: 'locked_submitted',
          expiresAt: null,
          createdAt: eLock?.createdAt || nowIso,
          updatedAt: nowIso,
        } satisfies BookingUniquenessLock);
      }

      return { booking: updatedBooking, payment: paymentDoc };
    });
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const booking = store.bookings.get(params.bookingId);
    if (!booking) {
      throw new TicketingError('Booking not found.', 404, 'BOOKING_NOT_FOUND');
    }

    const existingPay = store.payments.get(paymentId);
    if (
      (booking.bookingStatus === 'submitted' ||
        booking.bookingStatus === 'confirmed') &&
      existingPay
    ) {
      return {
        booking: { ...booking },
        payment: { ...existingPay },
      };
    }

    if (booking.bookingStatus === 'cancelled') {
      throw new TicketingError(
        'This reservation was cancelled. Please create a new booking.',
        409,
        'BOOKING_CANCELLED'
      );
    }

    if (booking.reservationReleased) {
      const ticketType = store.ticketTypes.get(booking.ticketTypeId);
      if (!ticketType || ticketType.availableQuantity < booking.quantity) {
        throw new TicketingError(
          'Your reservation window expired and not enough tickets remain.',
          409,
          'SOLD_OUT'
        );
      }
      ticketType.availableQuantity -= booking.quantity;
      ticketType.status =
        ticketType.availableQuantity > 0 ? 'active' : 'sold_out';
      ticketType.updatedAt = nowIso;
    }

    booking.bookingStatus = 'submitted';
    booking.paymentStatus = 'verification_pending';
    if (cleanRemarks) {
      booking.paymentRemarks = cleanRemarks;
    }
    booking.reservationReleased = false;
    booking.submittedAt = nowIso;
    booking.updatedAt = nowIso;

    const paymentDoc: PaymentDocument = {
      paymentId,
      bookingId: booking.bookingId,
      eventId: booking.eventId,
      paymentMethod: 'manual_qr',
      pidx: null,
      transactionId: cleanRemarks || null,
      qrTerminalId: DEFAULT_MANUAL_QR_CONFIG.terminalId,
      ...(cleanRemarks ? { paymentRemarks: cleanRemarks } : {}),
      amount: booking.totalAmount,
      paymentStatus: 'Submitted for Verification',
      verifiedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.payments.set(paymentId, paymentDoc);

    const pLockId = buildPhoneLockId(booking.eventId, booking.mobileNumber);
    const eLockId = buildEmailLockId(booking.eventId, booking.email);
    const pLock = store.locks.get(pLockId);
    const eLock = store.locks.get(eLockId);
    if (!pLock || pLock.bookingId === booking.bookingId) {
      store.locks.set(pLockId, {
        lockId: pLockId,
        lockType: 'phone',
        normalizedValue: booking.mobileNumber,
        eventId: booking.eventId,
        bookingId: booking.bookingId,
        lockState: 'locked_submitted',
        expiresAt: null,
        createdAt: pLock?.createdAt || nowIso,
        updatedAt: nowIso,
      });
    }
    if (!eLock || eLock.bookingId === booking.bookingId) {
      store.locks.set(eLockId, {
        lockId: eLockId,
        lockType: 'email',
        normalizedValue: booking.email,
        eventId: booking.eventId,
        bookingId: booking.bookingId,
        lockState: 'locked_submitted',
        expiresAt: null,
        createdAt: eLock?.createdAt || nowIso,
        updatedAt: nowIso,
      });
    }

    return {
      booking: { ...booking },
      payment: { ...paymentDoc },
    };
  });
}

export async function getTicketsByBookingId(
  bookingId: string
): Promise<TicketDocument[]> {
  const cleanId = bookingId.trim();
  if (!cleanId) return [];

  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const snap = await db
      .collection(TICKETING_COLLECTIONS.TICKETS)
      .where('bookingId', '==', cleanId)
      .get();
    return snap.docs
      .map((d) => d.data() as TicketDocument)
      .sort((a, b) => (a.guestNumber || 1) - (b.guestNumber || 1));
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  return Array.from(store.tickets.values())
    .filter((t) => t.bookingId === cleanId)
    .map((t) => ({ ...t }))
    .sort((a, b) => (a.guestNumber || 1) - (b.guestNumber || 1));
}

export async function getTicketByBookingId(
  bookingId: string
): Promise<TicketDocument | null> {
  const all = await getTicketsByBookingId(bookingId);
  return all[0] || null;
}

/**
 * Admin approval & multi-ticket issuance:
 * Creates 1 booking confirmation + `booking.quantity` (e.g., 5) SEPARATE individual guest
 * TicketDocuments, each with its own unique Ticket ID, cryptographically random QR token,
 * SHA-256 `qrTokenHash`, and AES-256-GCM `qrTokenEncrypted`.
 */
export async function approveManualBookingByAdmin(params: {
  bookingId: string;
  transactionReference?: string;
}): Promise<{
  booking: BookingDocument;
  payment: PaymentDocument;
  ticket: TicketDocument;
  tickets: TicketDocument[];
  issuedWithTokens: IssuedTicketWithToken[];
  alreadyConfirmed: boolean;
}> {
  const nowIso = new Date().toISOString();
  const paymentId = `PAY-QR-${params.bookingId}`;

  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const bookingRef = db
      .collection(TICKETING_COLLECTIONS.BOOKINGS)
      .doc(params.bookingId);
    const paymentRef = db
      .collection(TICKETING_COLLECTIONS.PAYMENTS)
      .doc(paymentId);

    const existingTicketsSnap = await db
      .collection(TICKETING_COLLECTIONS.TICKETS)
      .where('bookingId', '==', params.bookingId)
      .get();

    return db.runTransaction(async (tx) => {
      const bookingSnap = await tx.get(bookingRef);
      if (!bookingSnap.exists) {
        throw new TicketingError('Booking not found.', 404, 'BOOKING_NOT_FOUND');
      }
      const booking = bookingSnap.data() as BookingDocument;

      if (
        booking.paymentStatus === 'completed' &&
        !existingTicketsSnap.empty
      ) {
        const existingTickets = existingTicketsSnap.docs
          .map((d) => d.data() as TicketDocument)
          .sort((a, b) => (a.guestNumber || 1) - (b.guestNumber || 1));
        const existingPaySnap = await tx.get(paymentRef);
        const payment = existingPaySnap.exists
          ? (existingPaySnap.data() as PaymentDocument)
          : ({
              paymentId,
              bookingId: booking.bookingId,
              eventId: booking.eventId,
              paymentMethod: 'manual_qr',
              pidx: null,
              transactionId: booking.transactionId || null,
              qrTerminalId: DEFAULT_MANUAL_QR_CONFIG.terminalId,
              amount: booking.totalAmount,
              paymentStatus: 'Completed',
              verifiedAt: booking.updatedAt,
              createdAt: booking.createdAt,
              updatedAt: booking.updatedAt,
            } satisfies PaymentDocument);

        return {
          booking,
          payment,
          ticket: existingTickets[0],
          tickets: existingTickets,
          issuedWithTokens: [],
          alreadyConfirmed: true,
        };
      }

      const ticketTypeRef = db
        .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
        .doc(booking.ticketTypeId);
      const pLockRef = db
        .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
        .doc(buildPhoneLockId(booking.eventId, booking.mobileNumber));
      const eLockRef = db
        .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
        .doc(buildEmailLockId(booking.eventId, booking.email));
      const [ticketTypeSnap, existingPaySnap, pSnap, eSnap] = await Promise.all([
        tx.get(ticketTypeRef),
        tx.get(paymentRef),
        tx.get(pLockRef),
        tx.get(eLockRef),
      ]);

      if (!ticketTypeSnap.exists) {
        throw new TicketingError(
          'Ticket inventory record missing.',
          500,
          'TICKET_TYPE_MISSING'
        );
      }

      const ticketType = ticketTypeSnap.data() as TicketTypeDocument;
      const qty = Math.max(1, booking.quantity || 1);
      const txRef =
        params.transactionReference?.trim() ||
        booking.paymentRemarks ||
        `FONEPAY-${booking.bookingId}`;

      const guestNames = normalizeGuestNames(
        qty,
        booking.customerName,
        booking.guestNames
      );

      const issuedWithTokens: IssuedTicketWithToken[] = [];
      const createdTicketIds: string[] = [];

      for (let idx = 0; idx < qty; idx += 1) {
        let ticketId = generateTicketId();
        while (
          createdTicketIds.includes(ticketId) ||
          (
            await tx.get(
              db.collection(TICKETING_COLLECTIONS.TICKETS).doc(ticketId)
            )
          ).exists
        ) {
          ticketId = generateTicketId();
        }
        createdTicketIds.push(ticketId);

        const rawToken = generateCryptographicQrToken();
        const qrTokenHash = hashQrToken(rawToken);
        const qrTokenEncrypted = encryptQrTokenForStorage(rawToken);

        const ticketDoc: TicketDocument = {
          ticketId,
          bookingId: booking.bookingId,
          eventId: booking.eventId,
          eventName: booking.eventName,
          artistName: booking.artistName,
          venue: booking.venue,
          eventDateDisplay: booking.eventDateDisplay,
          eventTime: booking.eventTime,
          customerName: booking.customerName,
          mobileNumber: booking.mobileNumber,
          email: booking.email,
          guestNumber: idx + 1,
          totalGuestsInBooking: qty,
          guestName: guestNames[idx],
          ticketCategory: booking.ticketType,
          unitPrice: booking.unitFinalPrice,
          amountPaid: booking.totalAmount,
          currency: 'NPR',
          transactionId: txRef,
          qrTokenHash,
          qrTokenEncrypted,
          qrVersion: 2,
          ticketStatus: 'valid',
          checkedInAt: null,
          checkedInBy: null,
          checkedInByName: null,
          gateId: null,
          gateName: null,
          cancelledAt: null,
          emailSentAt: null,
          generatedAt: nowIso,
        };

        issuedWithTokens.push({ ticket: ticketDoc, rawToken });
      }

      const updatedBooking: BookingDocument = {
        ...booking,
        guestNames,
        bookingStatus: 'confirmed',
        paymentStatus: 'completed',
        transactionId: txRef,
        ticketId: createdTicketIds[0],
        ticketIds: createdTicketIds,
        updatedAt: nowIso,
      };

      const existingPay = existingPaySnap.exists
        ? (existingPaySnap.data() as PaymentDocument)
        : undefined;
      const updatedPayment: PaymentDocument = {
        paymentId,
        bookingId: booking.bookingId,
        eventId: booking.eventId,
        paymentMethod: 'manual_qr',
        pidx: null,
        transactionId: txRef,
        qrTerminalId: DEFAULT_MANUAL_QR_CONFIG.terminalId,
        amount: booking.totalAmount,
        paymentStatus: 'Completed',
        verifiedAt: nowIso,
        createdAt: existingPay?.createdAt || nowIso,
        updatedAt: nowIso,
      };

      tx.update(ticketTypeRef, {
        soldQuantity: ticketType.soldQuantity + qty,
        updatedAt: nowIso,
      });
      tx.set(bookingRef, updatedBooking);
      tx.set(paymentRef, updatedPayment);

      for (const item of issuedWithTokens) {
        tx.set(
          db.collection(TICKETING_COLLECTIONS.TICKETS).doc(item.ticket.ticketId),
          item.ticket
        );
      }

      if (
        pSnap.exists &&
        (pSnap.data() as BookingUniquenessLock).bookingId === booking.bookingId
      ) {
        tx.set(
          pLockRef,
          { lockState: 'locked_confirmed', updatedAt: nowIso },
          { merge: true }
        );
      }
      if (
        eSnap.exists &&
        (eSnap.data() as BookingUniquenessLock).bookingId === booking.bookingId
      ) {
        tx.set(
          eLockRef,
          { lockState: 'locked_confirmed', updatedAt: nowIso },
          { merge: true }
        );
      }

      const tickets = issuedWithTokens.map((i) => i.ticket);
      const txResult = {
        booking: updatedBooking,
        payment: updatedPayment,
        ticket: tickets[0],
        tickets,
        issuedWithTokens,
        alreadyConfirmed: false,
      };
      return txResult;
    }).then(async (txResult) => {
      if (!txResult.alreadyConfirmed && txResult.tickets.length > 0) {
        await bumpMonitoringStatsIfBootstrapped(txResult.booking.eventId, (doc) =>
          applyIssuedTicketsToMonitoringDoc(doc, txResult.tickets, nowIso)
        );
      }
      return txResult;
    });
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const booking = store.bookings.get(params.bookingId);
    if (!booking) {
      throw new TicketingError('Booking not found.', 404, 'BOOKING_NOT_FOUND');
    }

    const existingTickets = Array.from(store.tickets.values())
      .filter((t) => t.bookingId === booking.bookingId)
      .sort((a, b) => (a.guestNumber || 1) - (b.guestNumber || 1));

    if (booking.paymentStatus === 'completed' && existingTickets.length > 0) {
      const existingPay = store.payments.get(paymentId) || {
        paymentId,
        bookingId: booking.bookingId,
        eventId: booking.eventId,
        paymentMethod: 'manual_qr' as const,
        pidx: null,
        transactionId: booking.transactionId || null,
        qrTerminalId: DEFAULT_MANUAL_QR_CONFIG.terminalId,
        amount: booking.totalAmount,
        paymentStatus: 'Completed' as const,
        verifiedAt: booking.updatedAt,
        createdAt: booking.createdAt,
        updatedAt: booking.updatedAt,
      };
      return {
        booking: { ...booking },
        payment: { ...existingPay },
        ticket: { ...existingTickets[0] },
        tickets: existingTickets.map((t) => ({ ...t })),
        issuedWithTokens: [],
        alreadyConfirmed: true,
      };
    }

    const qty = Math.max(1, booking.quantity || 1);
    const ticketType = store.ticketTypes.get(booking.ticketTypeId);
    if (ticketType) {
      ticketType.soldQuantity += qty;
      ticketType.updatedAt = nowIso;
    }

    const txRef =
      params.transactionReference?.trim() ||
      booking.paymentRemarks ||
      `FONEPAY-${booking.bookingId}`;
    const guestNames = normalizeGuestNames(
      qty,
      booking.customerName,
      booking.guestNames
    );

    const issuedWithTokens: IssuedTicketWithToken[] = [];
    const createdTicketIds: string[] = [];

    for (let idx = 0; idx < qty; idx += 1) {
      let ticketId = generateTicketId();
      while (store.tickets.has(ticketId) || createdTicketIds.includes(ticketId)) {
        ticketId = generateTicketId();
      }
      createdTicketIds.push(ticketId);

      const rawToken = generateCryptographicQrToken();
      const ticketDoc: TicketDocument = {
        ticketId,
        bookingId: booking.bookingId,
        eventId: booking.eventId,
        eventName: booking.eventName,
        artistName: booking.artistName,
        venue: booking.venue,
        eventDateDisplay: booking.eventDateDisplay,
        eventTime: booking.eventTime,
        customerName: booking.customerName,
        mobileNumber: booking.mobileNumber,
        email: booking.email,
        guestNumber: idx + 1,
        totalGuestsInBooking: qty,
        guestName: guestNames[idx],
        ticketCategory: booking.ticketType,
        unitPrice: booking.unitFinalPrice,
        amountPaid: booking.totalAmount,
        currency: 'NPR',
        transactionId: txRef,
        qrTokenHash: hashQrToken(rawToken),
        qrTokenEncrypted: encryptQrTokenForStorage(rawToken),
        qrVersion: 2,
        ticketStatus: 'valid',
        checkedInAt: null,
        checkedInBy: null,
        checkedInByName: null,
        gateId: null,
        gateName: null,
        cancelledAt: null,
        emailSentAt: null,
        generatedAt: nowIso,
      };

      store.tickets.set(ticketId, ticketDoc);
      issuedWithTokens.push({ ticket: { ...ticketDoc }, rawToken });
    }

    booking.guestNames = guestNames;
    booking.bookingStatus = 'confirmed';
    booking.paymentStatus = 'completed';
    booking.transactionId = txRef;
    booking.ticketId = createdTicketIds[0];
    booking.ticketIds = createdTicketIds;
    booking.updatedAt = nowIso;

    const existingPay = store.payments.get(paymentId);
    const updatedPayment: PaymentDocument = {
      paymentId,
      bookingId: booking.bookingId,
      eventId: booking.eventId,
      paymentMethod: 'manual_qr',
      pidx: null,
      transactionId: txRef,
      qrTerminalId: DEFAULT_MANUAL_QR_CONFIG.terminalId,
      amount: booking.totalAmount,
      paymentStatus: 'Completed',
      verifiedAt: nowIso,
      createdAt: existingPay?.createdAt || nowIso,
      updatedAt: nowIso,
    };
    store.payments.set(paymentId, updatedPayment);

    const pLock = store.locks.get(
      buildPhoneLockId(booking.eventId, booking.mobileNumber)
    );
    if (pLock && pLock.bookingId === booking.bookingId) {
      pLock.lockState = 'locked_confirmed';
    }
    const eLock = store.locks.get(
      buildEmailLockId(booking.eventId, booking.email)
    );
    if (eLock && eLock.bookingId === booking.bookingId) {
      eLock.lockState = 'locked_confirmed';
    }

    const tickets = issuedWithTokens.map((i) => i.ticket);
    return {
      booking: { ...booking },
      payment: { ...updatedPayment },
      ticket: tickets[0],
      tickets,
      issuedWithTokens,
      alreadyConfirmed: false,
    };
  });
}

export async function cancelIndividualTicket(
  ticketId: string
): Promise<TicketDocument | null> {
  const cleanId = ticketId.trim();
  const nowIso = new Date().toISOString();

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const ticketRef = db.collection(TICKETING_COLLECTIONS.TICKETS).doc(cleanId);
      const updated = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ticketRef);
        if (!snap.exists) return null;
        const ticket = snap.data() as TicketDocument;
        if (ticket.ticketStatus === 'used') {
          throw new TicketingError(
            'Cannot cancel a ticket that has already been scanned for entry.',
            409,
            'TICKET_ALREADY_USED'
          );
        }
        if (ticket.ticketStatus === 'cancelled') {
          return ticket;
        }

        const batchRef = ticket.batchId
          ? db.collection(TICKETING_COLLECTIONS.QR_BATCHES).doc(ticket.batchId)
          : null;
        const statsRef = db
          .collection(TICKETING_COLLECTIONS.MONITORING_STATS)
          .doc(ticket.eventId);

        const [batchSnap, statsSnap] = await Promise.all([
          batchRef ? tx.get(batchRef) : Promise.resolve(null),
          tx.get(statsRef),
        ]);

        const nextTicket: TicketDocument = {
          ...ticket,
          ticketStatus: 'cancelled',
          cancelledAt: nowIso,
        };
        tx.set(ticketRef, nextTicket);

        if (batchRef && batchSnap?.exists) {
          const batchDoc = batchSnap.data() as QrBatchDocument;
          if (batchDoc.scanStats) {
            const nextScanStats = applyTicketTransitionToBatchStats(
              batchDoc.scanStats,
              ticket.ticketCategory || 'GENERAL',
              'valid',
              'cancelled'
            );
            tx.set(
              batchRef,
              { scanStats: nextScanStats, updatedAt: nowIso },
              { merge: true }
            );
          }
        }

        if (statsSnap.exists) {
          const currentStats = statsSnap.data() as MonitoringStatsDocument;
          tx.set(
            statsRef,
            applyTicketCancelledToMonitoringDoc(
              currentStats,
              ticket.ticketCategory || 'General',
              nowIso
            )
          );
        }

        return nextTicket;
      });

      // Keep local cache aligned if the ticket was cached
      const mem = getMemoryStore();
      if (updated && mem.tickets.has(cleanId)) {
        mem.tickets.set(cleanId, { ...updated });
        if (updated.batchId) {
          const memBatch = mem.qrBatches.get(updated.batchId);
          if (memBatch?.scanStats) {
            mem.qrBatches.set(updated.batchId, {
              ...memBatch,
              scanStats: applyTicketTransitionToBatchStats(
                memBatch.scanStats,
                updated.ticketCategory || 'GENERAL',
                'valid',
                'cancelled'
              ),
              updatedAt: nowIso,
            });
          }
        }
      }
      return updated;
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const ticket = store.tickets.get(cleanId);
    if (!ticket) return null;
    if (ticket.ticketStatus === 'used') {
      throw new TicketingError(
        'Cannot cancel a ticket that has already been scanned for entry.',
        409,
        'TICKET_ALREADY_USED'
      );
    }
    if (ticket.ticketStatus === 'cancelled') {
      return { ...ticket };
    }
    ticket.ticketStatus = 'cancelled';
    ticket.cancelledAt = nowIso;
    if (ticket.batchId) {
      const memBatch = store.qrBatches.get(ticket.batchId);
      if (memBatch?.scanStats) {
        memBatch.scanStats = applyTicketTransitionToBatchStats(
          memBatch.scanStats,
          ticket.ticketCategory || 'GENERAL',
          'valid',
          'cancelled'
        );
        memBatch.updatedAt = nowIso;
      }
    }
    return { ...ticket };
  });
}

export async function updateTicketGuestName(
  ticketId: string,
  guestName: string
): Promise<TicketDocument | null> {
  const cleanId = ticketId.trim();
  const cleanGuestName = guestName.trim().slice(0, 100);
  if (!cleanGuestName) {
    throw new TicketingError('Guest name cannot be empty.', 400);
  }

  if (shouldUseFirestorePrimary()) {
    try {
    const db = getTicketingFirestore();
    const ticketRef = db.collection(TICKETING_COLLECTIONS.TICKETS).doc(cleanId);
    const snap = await ticketRef.get();
    if (!snap.exists) return null;
    await ticketRef.set({ guestName: cleanGuestName }, { merge: true });
    return { ...(snap.data() as TicketDocument), guestName: cleanGuestName };
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const ticket = store.tickets.get(cleanId);
    if (!ticket) return null;
    ticket.guestName = cleanGuestName;
    return { ...ticket };
  });
}

export async function markTicketsEmailSent(ticketIds: string[]): Promise<void> {
  const nowIso = new Date().toISOString();

  if (shouldUseFirestorePrimary()) {
    try {
    const db = getTicketingFirestore();
    const batch = db.batch();
    for (const id of ticketIds) {
      batch.set(
        db.collection(TICKETING_COLLECTIONS.TICKETS).doc(id),
        { emailSentAt: nowIso },
        { merge: true }
      );
    }
    await batch.commit();
    return;
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  await withMemoryLock(() => {
    const store = getMemoryStore();
    for (const id of ticketIds) {
      const ticket = store.tickets.get(id);
      if (ticket) {
        ticket.emailSentAt = nowIso;
      }
    }
  });
}

export async function markTicketEmailSent(ticketId: string): Promise<void> {
  return markTicketsEmailSent([ticketId]);
}

// ============================================================================
// SCANNER ACCOUNTS & ATOMIC QR VERIFICATION
// ============================================================================

function normalizeScannerAccessCategories(list?: string[]): string[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of list) {
    const val = String(raw || '').trim();
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(val);
  }
  return cleaned;
}

export async function createScannerAccount(params: {
  scannerName: string;
  email: string;
  password?: string;
  assignedGateId: string;
  assignedGateName: string;
  allowedAccessCategories?: string[];
  eventId?: string;
}): Promise<ScannerDocument> {
  const nowIso = new Date().toISOString();
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = params.scannerName.trim();
  const gateId = params.assignedGateId.trim().toUpperCase();
  const gateName = params.assignedGateName.trim();
  const allowedCategories = normalizeScannerAccessCategories(
    params.allowedAccessCategories
  );
  const eventId = params.eventId?.trim() || DEFAULT_CONCERT_EVENT_ID;

  let resolvedAuthUid = '';
  let scannerId = generateScannerId();

  if (isTicketingAdminConfigured()) {
    const auth = getTicketingAuth();
    let uid: string;
    try {
      const existingUser = await auth.getUserByEmail(cleanEmail);
      if (existingUser.customClaims?.admin === true) {
        throw new TicketingError(
          'Cannot convert an administrator account into a gate scanner.',
          409,
          'ADMIN_ACCOUNT_CONFLICT'
        );
      }
      uid = existingUser.uid;
      await auth.updateUser(uid, {
        disabled: false,
        displayName: cleanName,
        ...(params.password ? { password: params.password } : {}),
      });
      const existingClaimId =
        typeof existingUser.customClaims?.scannerId === 'string'
          ? existingUser.customClaims.scannerId.trim()
          : '';
      if (existingClaimId) {
        scannerId = existingClaimId;
      }
    } catch (err) {
      if (err instanceof TicketingError) {
        throw err;
      }
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code !== 'auth/user-not-found') {
        throw err;
      }
      const created = await auth.createUser({
        email: cleanEmail,
        password: params.password || crypto.randomBytes(12).toString('base64url'),
        displayName: cleanName,
        emailVerified: true,
      });
      uid = created.uid;
    }
    resolvedAuthUid = uid;

    await auth.setCustomUserClaims(uid, {
      role: 'scanner',
      scannerId,
      gateId,
    });

    if (shouldUseFirestorePrimary()) {
      try {
        const db = getTicketingFirestore();
        const ref = db
          .collection(TICKETING_COLLECTIONS.SCANNERS)
          .doc(scannerId);
        const existingSnap = await ref.get();
        const existingDoc = existingSnap.exists
          ? (existingSnap.data() as ScannerDocument)
          : undefined;

        const scannerDoc: ScannerDocument = {
          scannerId,
          uid,
          email: cleanEmail,
          scannerName: cleanName,
          assignedGateId: gateId,
          assignedGateName: gateName,
          ...(allowedCategories !== undefined
            ? { allowedAccessCategories: allowedCategories }
            : existingDoc?.allowedAccessCategories
            ? { allowedAccessCategories: existingDoc.allowedAccessCategories }
            : {}),
          eventId,
          active: true,
          totalScans: existingDoc?.totalScans ?? 0,
          successfulEntries: existingDoc?.successfulEntries ?? 0,
          rejectedScans: existingDoc?.rejectedScans ?? 0,
          duplicateScans: existingDoc?.duplicateScans ?? 0,
          teamEntriesCount: existingDoc?.teamEntriesCount ?? 0,
          teamExitsCount: existingDoc?.teamExitsCount ?? 0,
          teamDeniedCount: existingDoc?.teamDeniedCount ?? 0,
          lastScanAt: existingDoc?.lastScanAt ?? null,
          createdAt: existingDoc?.createdAt ?? nowIso,
          updatedAt: nowIso,
        };

        await ref.set(scannerDoc);

        // Clear any tombstone if this scanner ID/UID was previously removed locally
        const store = getMemoryStore();
        store.deletedScannerUids.delete(uid);
        store.deletedScannerIds.delete(scannerId);
        if (store.scanners.has(scannerId)) {
          store.scanners.set(scannerId, { ...scannerDoc });
        }

        return scannerDoc;
      } catch (err) {
        if (!isFirestoreQuotaError(err)) throw err;
        activateQuotaFallback(err);
      }
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    if (resolvedAuthUid) {
      store.deletedScannerUids.delete(resolvedAuthUid);
    }
    store.deletedScannerIds.delete(scannerId);
    // Remove any stale placeholder mem-uid entry with the same email
    for (const [existingId, existingScanner] of Array.from(
      store.scanners.entries()
    )) {
      if (
        existingScanner.email === cleanEmail &&
        existingId !== scannerId
      ) {
        store.scanners.delete(existingId);
      }
    }

    const existing = store.scanners.get(scannerId);
    const scannerDoc: ScannerDocument = {
      scannerId,
      uid: resolvedAuthUid || existing?.uid || `mem-uid-${scannerId}`,
      email: cleanEmail,
      scannerName: cleanName,
      assignedGateId: gateId,
      assignedGateName: gateName,
      ...(allowedCategories !== undefined
        ? { allowedAccessCategories: allowedCategories }
        : existing?.allowedAccessCategories
        ? { allowedAccessCategories: existing.allowedAccessCategories }
        : {}),
      eventId,
      active: true,
      totalScans: existing?.totalScans ?? 0,
      successfulEntries: existing?.successfulEntries ?? 0,
      rejectedScans: existing?.rejectedScans ?? 0,
      duplicateScans: existing?.duplicateScans ?? 0,
      teamEntriesCount: existing?.teamEntriesCount ?? 0,
      teamExitsCount: existing?.teamExitsCount ?? 0,
      teamDeniedCount: existing?.teamDeniedCount ?? 0,
      lastScanAt: existing?.lastScanAt ?? null,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    store.scanners.set(scannerId, scannerDoc);
    persistMemoryStoreToDisk(store);
    return { ...scannerDoc };
  });
}

export async function syncScannerFromAuthClaims(params: {
  uid: string;
  email?: string;
  displayName?: string;
  scannerId?: string;
  gateId?: string;
}): Promise<ScannerDocument> {
  return withMemoryLock(() => {
    const store = getMemoryStore();
    const cleanUid = params.uid.trim();
    for (const existing of store.scanners.values()) {
      if (existing.uid === cleanUid) return { ...existing };
    }

    const cleanEmail = (params.email || '').trim().toLowerCase();
    const gateId = (params.gateId || 'GATE-1').trim().toUpperCase();
    const scannerId = (params.scannerId || generateScannerId()).trim();
    const nowIso = new Date().toISOString();

    for (const [id, existing] of Array.from(store.scanners.entries())) {
      if (cleanEmail && existing.email === cleanEmail && id !== scannerId) {
        store.scanners.delete(id);
      }
    }

    const scannerDoc: ScannerDocument = {
      scannerId,
      uid: cleanUid,
      email: cleanEmail || `${scannerId.toLowerCase()}@jaymedia.local`,
      scannerName:
        params.displayName?.trim() ||
        cleanEmail.split('@')[0] ||
        `Scanner ${gateId}`,
      assignedGateId: gateId,
      assignedGateName: gateId.replace(/^GATE-/i, 'Gate '),
      eventId: DEFAULT_CONCERT_EVENT_ID,
      active: true,
      totalScans: 0,
      successfulEntries: 0,
      rejectedScans: 0,
      duplicateScans: 0,
      lastScanAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.scanners.set(scannerId, scannerDoc);
    persistMemoryStoreToDisk(store);
    return { ...scannerDoc };
  });
}

export async function listScanners(
  eventId?: string
): Promise<ScannerDocument[]> {
  const cleanEventId = eventId?.trim() || undefined;
  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const query = cleanEventId
        ? db
            .collection(TICKETING_COLLECTIONS.SCANNERS)
            .where('eventId', '==', cleanEventId)
        : db.collection(TICKETING_COLLECTIONS.SCANNERS);
      const snap = await query.get();
      return snap.docs
        .map((d) => {
          const data = d.data() as ScannerDocument;
          return {
            ...data,
            duplicateScans: data.duplicateScans ?? 0,
          };
        })
        .sort((a, b) => a.assignedGateId.localeCompare(b.assignedGateId));
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  // Ensure Firebase Auth scanner accounts remain visible in Admin UI during quota fallback
  if (isTicketingAdminConfigured()) {
    try {
      const auth = getTicketingAuth();
      const list = await auth.listUsers(100);
      for (const userRecord of list.users) {
        if (userRecord.customClaims?.role === 'scanner') {
          await syncScannerFromAuthClaims({
            uid: userRecord.uid,
            email: userRecord.email,
            displayName: userRecord.displayName,
            scannerId:
              typeof userRecord.customClaims.scannerId === 'string'
                ? userRecord.customClaims.scannerId
                : undefined,
            gateId:
              typeof userRecord.customClaims.gateId === 'string'
                ? userRecord.customClaims.gateId
                : undefined,
          });
        }
      }
    } catch {
      // Ignore auth listing failures in fallback
    }
  }

  const store = getMemoryStore();
  return Array.from(store.scanners.values())
    .filter((s) => (!cleanEventId ? true : s.eventId === cleanEventId))
    .map((s) => ({ ...s, duplicateScans: s.duplicateScans ?? 0 }))
    .sort((a, b) => a.assignedGateId.localeCompare(b.assignedGateId));
}

export function isScannerDeletedTombstone(
  uid?: string | null,
  scannerId?: string | null
): boolean {
  const store = getMemoryStore();
  if (uid && store.deletedScannerUids.has(uid.trim())) return true;
  if (scannerId && store.deletedScannerIds.has(scannerId.trim())) return true;
  return false;
}

export async function getScannerByUid(
  uid: string
): Promise<ScannerDocument | null> {
  const cleanUid = uid.trim();
  if (!cleanUid) return null;

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.SCANNERS)
        .where('uid', '==', cleanUid)
        .limit(1)
        .get();
      if (!snap.empty) {
        return snap.docs[0].data() as ScannerDocument;
      }
      return null;
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  for (const s of store.scanners.values()) {
    if (s.uid === cleanUid) return { ...s };
  }

  if (isTicketingAdminConfigured() && isQuotaFallbackActive()) {
    try {
      const userRecord = await getTicketingAuth().getUser(cleanUid);
      const claimScannerId =
        typeof userRecord.customClaims?.scannerId === 'string'
          ? userRecord.customClaims.scannerId
          : undefined;
      if (
        userRecord.customClaims?.role === 'scanner' &&
        !userRecord.disabled &&
        !isScannerDeletedTombstone(userRecord.uid, claimScannerId)
      ) {
        return syncScannerFromAuthClaims({
          uid: userRecord.uid,
          email: userRecord.email,
          displayName: userRecord.displayName,
          scannerId: claimScannerId,
          gateId:
            typeof userRecord.customClaims.gateId === 'string'
              ? userRecord.customClaims.gateId
              : undefined,
        });
      }
    } catch {
      // Ignore unknown UID
    }
  }
  return null;
}

export async function getScannerById(
  scannerId: string
): Promise<ScannerDocument | null> {
  const cleanId = scannerId.trim();
  if (!cleanId) return null;

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.SCANNERS)
        .doc(cleanId)
        .get();
      if (snap.exists) {
        return snap.data() as ScannerDocument;
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  const s = store.scanners.get(cleanId);
  return s ? { ...s } : null;
}

export async function getScannerByIdentifier(
  identifier: string
): Promise<ScannerDocument | null> {
  const trimmed = identifier.trim();
  if (!trimmed) return null;

  const upper = trimmed.toUpperCase();
  const lower = trimmed.toLowerCase();

  // Fast O(1) lookup by Scanner ID before scanning the collection
  if (/^SCN-[A-Z0-9_-]{4,32}$/.test(upper)) {
    const direct = await getScannerById(upper);
    if (direct) return direct;
  }

  if (lower.includes('@') && shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.SCANNERS)
        .where('email', '==', lower)
        .limit(1)
        .get();
      if (!snap.empty) {
        const data = snap.docs[0].data() as ScannerDocument;
        return { ...data, duplicateScans: data.duplicateScans ?? 0 };
      }
      return null;
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const all = await listScanners();
  return (
    all.find(
      (s) =>
        s.scannerId.toUpperCase() === upper ||
        s.email.toLowerCase() === lower
    ) ?? null
  );
}

const SCANNER_LAUNCH_TTL_MS = 3 * 60 * 1000;

function purgeLaunchLinksForScanner(store: MemoryTicketingStore, scannerId: string) {
  const nowMs = Date.now();
  for (const [hash, rec] of store.scannerLaunchLinks.entries()) {
    if (rec.scannerId === scannerId || rec.expiresAt <= nowMs) {
      store.scannerLaunchLinks.delete(hash);
    }
  }
}

async function purgeFirestoreLaunchLinksForScanner(scannerId: string): Promise<void> {
  if (!shouldUseFirestorePrimary()) return;
  try {
    const db = getTicketingFirestore();
    const snap = await db
      .collection(TICKETING_COLLECTIONS.SCANNER_LAUNCH_LINKS)
      .where('scannerId', '==', scannerId)
      .get();
    if (snap.empty) return;
    const batch = db.batch();
    for (const doc of snap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      activateQuotaFallback(err);
    }
  }
}

export async function mintScannerLoginToken(scannerId: string): Promise<{
  scanner: ScannerDocument;
  customToken: string;
} | null> {
  const scanner =
    (await getScannerById(scannerId)) ??
    (await getScannerByIdentifier(scannerId));
  if (!scanner) return null;

  if (!scanner.active) {
    throw new TicketingError(
      `Scanner ${scanner.scannerId} (${scanner.scannerName}) is currently Disabled. Re-enable it before logging in.`,
      403,
      'SCANNER_DISABLED'
    );
  }

  if (!isTicketingAdminConfigured()) {
    throw new TicketingError(
      'Firebase Admin SDK is required to generate scanner login links.',
      503,
      'ADMIN_SDK_UNAVAILABLE'
    );
  }

  const customToken = await getTicketingAuth().createCustomToken(scanner.uid, {
    role: 'scanner',
    scannerId: scanner.scannerId,
    gateId: scanner.assignedGateId,
  });

  return { scanner, customToken };
}

/**
 * Generates a short-lived (3-minute), single-use opaque launch code (`JMM_SL_...`)
 * persisted in Firestore `scannerLaunchLinks/{codeHash}` so multi-isolate Cloudflare Workers
 * deployments reliably exchange one-click mobile scanner links across isolates.
 */
export async function mintScannerLaunchCode(scannerId: string): Promise<{
  scanner: ScannerDocument;
  launchCode: string;
  expiresInSeconds: number;
} | null> {
  const scanner =
    (await getScannerById(scannerId)) ??
    (await getScannerByIdentifier(scannerId));
  if (!scanner) return null;

  if (!scanner.active) {
    throw new TicketingError(
      `Scanner ${scanner.scannerId} (${scanner.scannerName}) is currently Disabled. Re-enable it before generating a launch link.`,
      403,
      'SCANNER_DISABLED'
    );
  }

  if (!isTicketingAdminConfigured()) {
    throw new TicketingError(
      'Firebase Admin SDK is required to generate scanner login links.',
      503,
      'ADMIN_SDK_UNAVAILABLE'
    );
  }

  const launchCode = `JMM_SL_${crypto.randomBytes(24).toString('base64url')}`;
  const codeHash = hashQrToken(launchCode);
  const expiresAt = Date.now() + SCANNER_LAUNCH_TTL_MS;
  const createdAt = new Date().toISOString();

  let persistedInFirestore = false;
  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await purgeFirestoreLaunchLinksForScanner(scanner.scannerId);
      await db
        .collection(TICKETING_COLLECTIONS.SCANNER_LAUNCH_LINKS)
        .doc(codeHash)
        .set({
          codeHash,
          scannerId: scanner.scannerId,
          expiresAt,
          createdAt,
        });
      persistedInFirestore = true;
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  if (!persistedInFirestore) {
    await withMemoryLock(() => {
      const store = getMemoryStore();
      purgeLaunchLinksForScanner(store, scanner.scannerId);
      store.scannerLaunchLinks.set(codeHash, {
        codeHash,
        scannerId: scanner.scannerId,
        expiresAt,
      });
      persistMemoryStoreToDisk(store);
    });
  }

  return {
    scanner,
    launchCode,
    expiresInSeconds: Math.floor(SCANNER_LAUNCH_TTL_MS / 1000),
  };
}

/**
 * Atomically consumes a single-use launch code from Firestore (or local quota fallback)
 * and mints the Firebase customToken server-side.
 */
export async function exchangeScannerLaunchCode(rawCode: string): Promise<{
  scanner: ScannerDocument;
  customToken: string;
}> {
  const trimmed = rawCode.trim();
  if (!trimmed || !trimmed.startsWith('JMM_SL_')) {
    throw new TicketingError(
      'Invalid or malformed scanner quick-login link.',
      401,
      'INVALID_LAUNCH_CODE'
    );
  }

  const codeHash = hashQrToken(trimmed);
  let consumed: ScannerLaunchLinkRecord | null = null;

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const linkRef = db
        .collection(TICKETING_COLLECTIONS.SCANNER_LAUNCH_LINKS)
        .doc(codeHash);

      consumed = await db.runTransaction(async (tx) => {
        const snap = await tx.get(linkRef);
        if (!snap.exists) return null;
        const data = snap.data() as ScannerLaunchLinkRecord;
        tx.delete(linkRef);
        return data;
      });
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  if (!consumed) {
    consumed = await withMemoryLock(() => {
      const store = getMemoryStore();
      const record = store.scannerLaunchLinks.get(codeHash);
      if (!record) return null;
      store.scannerLaunchLinks.delete(codeHash);
      persistMemoryStoreToDisk(store);
      return record;
    });
  }

  if (!consumed || consumed.expiresAt <= Date.now()) {
    throw new TicketingError(
      'This scanner quick-login link has expired or already been used. Ask Admin for a fresh link.',
      401,
      'EXPIRED_LAUNCH_CODE'
    );
  }

  const minted = await mintScannerLoginToken(consumed.scannerId);
  if (!minted) {
    throw new TicketingError(
      'This scanner account no longer exists.',
      404,
      'SCANNER_NOT_FOUND'
    );
  }
  return minted;
}

export async function updateScannerAccount(params: {
  scannerId: string;
  active?: boolean;
  assignedGateId?: string;
  assignedGateName?: string;
  allowedAccessCategories?: string[];
  scannerName?: string;
  eventId?: string;
  password?: string;
}): Promise<ScannerDocument | null> {
  const nowIso = new Date().toISOString();
  const existing = await getScannerById(params.scannerId);
  if (!existing) return null;

  const nextAllowedCategories = normalizeScannerAccessCategories(
    params.allowedAccessCategories
  );

  const nextGateId =
    params.assignedGateId !== undefined
      ? params.assignedGateId.trim().toUpperCase()
      : existing.assignedGateId;
  const nextGateName =
    params.assignedGateName !== undefined
      ? params.assignedGateName.trim()
      : existing.assignedGateName;
  const nextScannerName =
    params.scannerName !== undefined
      ? params.scannerName.trim()
      : existing.scannerName;
  const nextEventId =
    params.eventId !== undefined
      ? params.eventId.trim() || DEFAULT_CONCERT_EVENT_ID
      : existing.eventId;

  if (isTicketingAdminConfigured() && existing.uid && !existing.uid.startsWith('mem-uid-')) {
    const auth = getTicketingAuth();
    const authUpdates: {
      password?: string;
      disabled?: boolean;
      displayName?: string;
    } = {};
    if (params.password) authUpdates.password = params.password;
    if (params.active !== undefined) authUpdates.disabled = !params.active;
    if (params.scannerName !== undefined) {
      authUpdates.displayName = nextScannerName;
    }

    if (Object.keys(authUpdates).length > 0) {
      try {
        await auth.updateUser(existing.uid, authUpdates);
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code)
            : '';
        if (code !== 'auth/user-not-found') {
          throw err;
        }
      }
    }

    if (params.assignedGateId !== undefined && nextGateId !== existing.assignedGateId) {
      await auth
        .setCustomUserClaims(existing.uid, {
          role: 'scanner',
          scannerId: existing.scannerId,
          gateId: nextGateId,
        })
        .catch(() => {});
    }

    if (params.active === false) {
      await auth.revokeRefreshTokens(existing.uid).catch(() => {});
    }
  }

  if (params.active === false) {
    await purgeFirestoreLaunchLinksForScanner(params.scannerId);
    await withMemoryLock(() => {
      const store = getMemoryStore();
      purgeLaunchLinksForScanner(store, params.scannerId);
      persistMemoryStoreToDisk(store);
    });
  }

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const ref = db
        .collection(TICKETING_COLLECTIONS.SCANNERS)
        .doc(params.scannerId);
      const snap = await ref.get();
      if (snap.exists) {
        const current = snap.data() as ScannerDocument;
        const updated: ScannerDocument = {
          ...current,
          duplicateScans: current.duplicateScans ?? 0,
          ...(params.active !== undefined ? { active: params.active } : {}),
          ...(nextAllowedCategories !== undefined
            ? { allowedAccessCategories: nextAllowedCategories }
            : {}),
          assignedGateId: nextGateId,
          assignedGateName: nextGateName,
          scannerName: nextScannerName,
          eventId: nextEventId,
          updatedAt: nowIso,
        };
        await ref.set(updated, { merge: true });
        const store = getMemoryStore();
        if (store.scanners.has(params.scannerId)) {
          store.scanners.set(params.scannerId, { ...updated });
        }
        return updated;
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const current = store.scanners.get(params.scannerId);
    if (!current) return null;
    const updated: ScannerDocument = {
      ...current,
      duplicateScans: current.duplicateScans ?? 0,
      ...(params.active !== undefined ? { active: params.active } : {}),
      ...(nextAllowedCategories !== undefined
        ? { allowedAccessCategories: nextAllowedCategories }
        : {}),
      assignedGateId: nextGateId,
      assignedGateName: nextGateName,
      scannerName: nextScannerName,
      eventId: nextEventId,
      updatedAt: nowIso,
    };
    store.scanners.set(params.scannerId, updated);
    persistMemoryStoreToDisk(store);
    return { ...updated };
  });
}

/**
 * Permanently removes a gate scanner staff account (Firebase Auth user + scanner registry),
 * revokes active tokens, purges launch links, and preserves historical scanLogs for audit integrity.
 */
export async function deleteScannerAccount(
  scannerId: string
): Promise<{ deleted: boolean; scannerId: string }> {
  const cleanId = scannerId.trim();
  if (!cleanId) return { deleted: false, scannerId: '' };

  const existing = await getScannerById(cleanId);
  if (!existing) {
    return { deleted: false, scannerId: cleanId };
  }

  if (
    isTicketingAdminConfigured() &&
    existing.uid &&
    !existing.uid.startsWith('mem-uid-')
  ) {
    const auth = getTicketingAuth();
    await auth.revokeRefreshTokens(existing.uid).catch(() => {});
    try {
      await auth.deleteUser(existing.uid);
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code !== 'auth/user-not-found') {
        throw err;
      }
    }
  }

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await purgeFirestoreLaunchLinksForScanner(cleanId);
      await db.collection(TICKETING_COLLECTIONS.SCANNERS).doc(cleanId).delete();
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  await withMemoryLock(() => {
    const store = getMemoryStore();
    store.scanners.delete(cleanId);
    if (existing.uid) {
      store.deletedScannerUids.add(existing.uid);
    }
    store.deletedScannerIds.add(cleanId);
    purgeLaunchLinksForScanner(store, cleanId);
    persistMemoryStoreToDisk(store);
  });

  return { deleted: true, scannerId: cleanId };
}

export interface VerifyTicketScanResponse {
  valid: boolean;
  statusCode: number;
  scanResult: ScanLogDocument['scanResult'];
  message: string;
  rejectionReason: string | null;
  scanId: string;
  timestamp: string;
  ticket?: {
    ticketId: string;
    bookingId: string;
    guestNumber: number;
    categorySequence?: number;
    totalGuestsInBooking: number;
    guestName: string;
    ticketCategory: string;
    tableNumber?: string;
    customGuestName?: string;
    checkedInAt: string | null;
    gateId: string | null;
    gateName: string | null;
    scannerId: string;
    scannerName: string;
  };
  previousCheckIn?: PreviousCheckInDetails | null;
  logEntry?: ScanLogDocument;
  updatedCounters?: {
    totalScans: number;
    successfulEntries: number;
    duplicateScans: number;
    rejectedScans: number;
    lastScanAt: string;
  };
}

function buildTicketSummaryForScan(
  ticket: TicketDocument,
  scanner: ScannerDocument,
  checkedInAtOverride?: string | null
): NonNullable<VerifyTicketScanResponse['ticket']> {
  return {
    ticketId: ticket.ticketId,
    bookingId: ticket.bookingId,
    guestNumber: ticket.guestNumber || 1,
    ...(ticket.categorySequence !== undefined
      ? { categorySequence: ticket.categorySequence }
      : {}),
    totalGuestsInBooking: ticket.totalGuestsInBooking || 1,
    guestName: ticket.guestName || ticket.customerName,
    ticketCategory: ticket.ticketCategory,
    ...(ticket.tableNumber ? { tableNumber: ticket.tableNumber } : {}),
    ...(ticket.customGuestName ? { customGuestName: ticket.customGuestName } : {}),
    checkedInAt:
      checkedInAtOverride !== undefined
        ? checkedInAtOverride
        : ticket.checkedInAt,
    gateId:
      checkedInAtOverride !== undefined
        ? scanner.assignedGateId
        : ticket.gateId,
    gateName:
      checkedInAtOverride !== undefined
        ? scanner.assignedGateName
        : ticket.gateName,
    scannerId: scanner.scannerId,
    scannerName: scanner.scannerName,
  };
}

/**
 * Atomic QR Verification Engine:
 * 1. Extracts & SHA-256 hashes the scanned QR token.
 * 2. Finds the corresponding individual guest ticket by `qrTokenHash`.
 * 3. Runs an atomic Firestore `runTransaction` scoped ONLY to `tickets/{ticketId}`,
 *    `scanLogs/{scanId}`, `scanners/{scannerId}`, and optional `bookings/{bookingId}`
 *    so concurrent gate lanes never contend on shared event/batch summary documents.
 * 4. Marks ONLY that single ticket as `used` and writes its audit log atomically.
 * 5. Updates `monitoringStats/{eventId}` and `qrBatches/{batchId}` outside the lock
 *    via lock-free Firestore server-side atomic increments.
 */
export async function verifyTicketQrScan(params: {
  rawInput: string;
  scanner: ScannerDocument;
}): Promise<VerifyTicketScanResponse> {
  const { scanner } = params;
  const rawToken = extractQrTokenFromScanInput(params.rawInput);
  const nowIso = new Date().toISOString();
  const scanId = generateScanId();

  if (!rawToken || rawToken.length < 8) {
    const logDoc: ScanLogDocument = {
      scanId,
      ticketId: null,
      bookingId: null,
      guestName: null,
      ticketCategory: null,
      eventId: scanner.eventId || DEFAULT_CONCERT_EVENT_ID,
      scannerId: scanner.scannerId,
      scannerName: scanner.scannerName,
      gateId: scanner.assignedGateId,
      gateName: scanner.assignedGateName,
      scanResult: 'INVALID',
      rejectionReason: 'Empty or malformed QR token.',
      previousCheckIn: null,
      timestamp: nowIso,
    };
    const updatedCounters = await recordScanAuditAndCounter(logDoc, false);
    return {
      valid: false,
      statusCode: 400,
      scanResult: 'INVALID',
      message: 'Invalid QR code format.',
      rejectionReason: logDoc.rejectionReason,
      scanId,
      timestamp: nowIso,
      logEntry: logDoc,
      updatedCounters,
    };
  }

  const tokenHash = hashQrToken(rawToken);

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const matchSnap = await db
        .collection(TICKETING_COLLECTIONS.TICKETS)
        .where('qrTokenHash', '==', tokenHash)
        .limit(1)
        .get();

      if (matchSnap.empty) {
        const localStore = getMemoryStore();
        const existsInLocal = Array.from(localStore.tickets.values()).some(
          (t) => t.qrTokenHash === tokenHash
        );
        if (existsInLocal) {
          throw Object.assign(new Error('Fallback lookup hit'), {
            __jmmLocalHit: true,
          });
        }

        const logDoc: ScanLogDocument = {
          scanId,
          ticketId: null,
          bookingId: null,
          guestName: null,
          ticketCategory: null,
          eventId: scanner.eventId || DEFAULT_CONCERT_EVENT_ID,
          scannerId: scanner.scannerId,
          scannerName: scanner.scannerName,
          gateId: scanner.assignedGateId,
          gateName: scanner.assignedGateName,
          scanResult: 'INVALID',
          rejectionReason: 'Unknown or invalid QR token: ticket not found.',
          previousCheckIn: null,
          timestamp: nowIso,
        };
        const updatedCounters = await recordScanAuditAndCounter(logDoc, false);
        return {
          valid: false,
          statusCode: 404,
          scanResult: 'INVALID',
          message: 'Invalid Ticket: QR token not recognized.',
          rejectionReason: logDoc.rejectionReason,
          scanId,
          timestamp: nowIso,
          logEntry: logDoc,
          updatedCounters,
        };
      }

      const ticketRef = matchSnap.docs[0].ref;
      const previewTicket = matchSnap.docs[0].data() as TicketDocument;
      const scannerRef = db
        .collection(TICKETING_COLLECTIONS.SCANNERS)
        .doc(scanner.scannerId);
      const scanLogRef = db
        .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
        .doc(scanId);
      const bookingRef =
        !previewTicket.batchId && typeof previewTicket.bookingId === 'string'
          ? db.collection(TICKETING_COLLECTIONS.BOOKINGS).doc(previewTicket.bookingId)
          : null;

      const txResult = await db.runTransaction(async (tx) => {
        const [
          freshTicketSnap,
          freshScannerSnap,
          freshBookingSnap,
        ] = await Promise.all([
          tx.get(ticketRef),
          tx.get(scannerRef),
          bookingRef ? tx.get(bookingRef) : Promise.resolve(null),
        ]);

        const freshScanner = freshScannerSnap.exists
          ? (freshScannerSnap.data() as ScannerDocument)
          : scanner;
        const baseCounters = {
          totalScans: freshScanner.totalScans || 0,
          successfulEntries: freshScanner.successfulEntries || 0,
          duplicateScans: freshScanner.duplicateScans || 0,
          rejectedScans: freshScanner.rejectedScans || 0,
          lastScanAt: nowIso,
        };

        if (!freshTicketSnap.exists) {
          const logDoc: ScanLogDocument = {
            scanId,
            ticketId: null,
            bookingId: null,
            guestName: null,
            ticketCategory: null,
            eventId: scanner.eventId || DEFAULT_CONCERT_EVENT_ID,
            scannerId: freshScanner.scannerId,
            scannerName: freshScanner.scannerName,
            gateId: freshScanner.assignedGateId,
            gateName: freshScanner.assignedGateName,
            scanResult: 'INVALID',
            rejectionReason: 'Ticket record missing.',
            previousCheckIn: null,
            timestamp: nowIso,
          };
          tx.set(scanLogRef, logDoc);
          const nextCounters = {
            ...baseCounters,
            totalScans: baseCounters.totalScans + 1,
            rejectedScans: baseCounters.rejectedScans + 1,
          };
          if (freshScannerSnap.exists) {
            tx.update(scannerRef, { ...nextCounters, updatedAt: nowIso });
          }
          return {
            valid: false,
            statusCode: 404,
            scanResult: 'INVALID' as const,
            message: 'Ticket record not found.',
            rejectionReason: logDoc.rejectionReason,
            scanId,
            timestamp: nowIso,
            logEntry: logDoc,
            updatedCounters: nextCounters,
          };
        }

        const ticket = freshTicketSnap.data() as TicketDocument;

        if (!freshScanner.active) {
          const reason = `Scanner ${freshScanner.scannerId} (${freshScanner.scannerName}) has been deactivated by an administrator.`;
          const logDoc: ScanLogDocument = {
            scanId,
            ticketId: ticket.ticketId,
            bookingId: ticket.bookingId,
            guestName: ticket.guestName,
            ticketCategory: ticket.ticketCategory,
            eventId: ticket.eventId,
            scannerId: freshScanner.scannerId,
            scannerName: freshScanner.scannerName,
            gateId: freshScanner.assignedGateId,
            gateName: freshScanner.assignedGateName,
            scanResult: 'INVALID',
            rejectionReason: reason,
            previousCheckIn: null,
            timestamp: nowIso,
          };
          tx.set(scanLogRef, logDoc);
          return {
            valid: false,
            statusCode: 403,
            scanResult: 'INVALID' as const,
            message: 'SCANNER DISABLED: Verification Blocked',
            rejectionReason: reason,
            scanId,
            timestamp: nowIso,
            ticket: buildTicketSummaryForScan(ticket, freshScanner),
            logEntry: logDoc,
            updatedCounters: baseCounters,
          };
        }

        if (
          freshScanner.eventId &&
          ticket.eventId &&
          ticket.eventId !== freshScanner.eventId
        ) {
          const reason = `Cross-event ticket mismatch: pass is for ${ticket.eventId}, scanner is assigned to ${freshScanner.eventId}.`;
          const logDoc: ScanLogDocument = {
            scanId,
            ticketId: ticket.ticketId,
            bookingId: ticket.bookingId,
            guestName: ticket.guestName,
            ticketCategory: ticket.ticketCategory,
            eventId: ticket.eventId,
            scannerId: freshScanner.scannerId,
            scannerName: freshScanner.scannerName,
            gateId: freshScanner.assignedGateId,
            gateName: freshScanner.assignedGateName,
            scanResult: 'WRONG_EVENT',
            rejectionReason: reason,
            previousCheckIn: null,
            timestamp: nowIso,
          };
          tx.set(scanLogRef, logDoc);
          const nextCounters = {
            ...baseCounters,
            totalScans: baseCounters.totalScans + 1,
            rejectedScans: baseCounters.rejectedScans + 1,
          };
          if (freshScannerSnap.exists) {
            tx.update(scannerRef, { ...nextCounters, updatedAt: nowIso });
          }
          return {
            valid: false,
            statusCode: 403,
            scanResult: 'WRONG_EVENT' as const,
            message: 'WRONG EVENT: Pass Not Valid Here',
            rejectionReason: reason,
            scanId,
            timestamp: nowIso,
            ticket: buildTicketSummaryForScan(ticket, freshScanner),
            logEntry: logDoc,
            updatedCounters: nextCounters,
          };
        }

        if (ticket.ticketStatus === 'used') {
          const prev: PreviousCheckInDetails = {
            checkedInAt: ticket.checkedInAt || ticket.generatedAt,
            checkedInBy: ticket.checkedInBy || 'unknown',
            checkedInByName: ticket.checkedInByName || null,
            gateId: ticket.gateId || 'unknown',
            gateName: ticket.gateName || null,
          };
          const reason = `Ticket ${ticket.ticketId} was ALREADY SCANNED at ${prev.gateName || prev.gateId} (${prev.checkedInByName || prev.checkedInBy}) at ${formatNepalTime(prev.checkedInAt)} NPT.`;

          const logDoc: ScanLogDocument = {
            scanId,
            ticketId: ticket.ticketId,
            bookingId: ticket.bookingId,
            guestName: ticket.guestName,
            ticketCategory: ticket.ticketCategory,
            eventId: ticket.eventId,
            scannerId: freshScanner.scannerId,
            scannerName: freshScanner.scannerName,
            gateId: freshScanner.assignedGateId,
            gateName: freshScanner.assignedGateName,
            scanResult: 'ALREADY_USED',
            rejectionReason: reason,
            previousCheckIn: prev,
            timestamp: nowIso,
          };

          tx.set(scanLogRef, logDoc);
          const nextCounters = {
            ...baseCounters,
            totalScans: baseCounters.totalScans + 1,
            duplicateScans: baseCounters.duplicateScans + 1,
          };
          if (freshScannerSnap.exists) {
            tx.update(scannerRef, { ...nextCounters, updatedAt: nowIso });
          }

          return {
            valid: false,
            statusCode: 409,
            scanResult: 'ALREADY_USED' as const,
            message: 'ALREADY SCANNED: Duplicate Entry Blocked',
            rejectionReason: reason,
            scanId,
            timestamp: nowIso,
            ticket: buildTicketSummaryForScan(ticket, freshScanner),
            previousCheckIn: prev,
            logEntry: logDoc,
            updatedCounters: nextCounters,
          };
        }

        const associatedBooking = freshBookingSnap?.exists
          ? (freshBookingSnap.data() as BookingDocument)
          : null;
        const bookingCancelledOrUnpaid =
          !ticket.batchId &&
          associatedBooking &&
          (associatedBooking.bookingStatus === 'cancelled' ||
            associatedBooking.bookingStatus === 'expired' ||
            associatedBooking.paymentStatus === 'failed');

        if (ticket.ticketStatus === 'cancelled' || bookingCancelledOrUnpaid) {
          const reason = `Ticket ${ticket.ticketId} has been CANCELLED and is no longer valid for entry.`;
          const logDoc: ScanLogDocument = {
            scanId,
            ticketId: ticket.ticketId,
            bookingId: ticket.bookingId,
            guestName: ticket.guestName,
            ticketCategory: ticket.ticketCategory,
            eventId: ticket.eventId,
            scannerId: freshScanner.scannerId,
            scannerName: freshScanner.scannerName,
            gateId: freshScanner.assignedGateId,
            gateName: freshScanner.assignedGateName,
            scanResult: 'CANCELLED',
            rejectionReason: reason,
            previousCheckIn: null,
            timestamp: nowIso,
          };

          tx.set(scanLogRef, logDoc);
          const nextCounters = {
            ...baseCounters,
            totalScans: baseCounters.totalScans + 1,
            rejectedScans: baseCounters.rejectedScans + 1,
          };
          if (freshScannerSnap.exists) {
            tx.update(scannerRef, { ...nextCounters, updatedAt: nowIso });
          }

          return {
            valid: false,
            statusCode: 409,
            scanResult: 'CANCELLED' as const,
            message: 'TICKET CANCELLED: Entry Denied',
            rejectionReason: reason,
            scanId,
            timestamp: nowIso,
            ticket: buildTicketSummaryForScan(ticket, freshScanner),
            logEntry: logDoc,
            updatedCounters: nextCounters,
          };
        }

        // Ticket is VALID -> atomically transition ONLY this ticket to USED
        tx.update(ticketRef, {
          ticketStatus: 'used',
          checkedInAt: nowIso,
          checkedInBy: freshScanner.scannerId,
          checkedInByName: freshScanner.scannerName,
          gateId: freshScanner.assignedGateId,
          gateName: freshScanner.assignedGateName,
        });

        const successLog: ScanLogDocument = {
          scanId,
          ticketId: ticket.ticketId,
          bookingId: ticket.bookingId,
          guestName: ticket.guestName,
          ticketCategory: ticket.ticketCategory,
          eventId: ticket.eventId,
          scannerId: freshScanner.scannerId,
          scannerName: freshScanner.scannerName,
          gateId: freshScanner.assignedGateId,
          gateName: freshScanner.assignedGateName,
          scanResult: 'SUCCESS',
          rejectionReason: null,
          previousCheckIn: null,
          timestamp: nowIso,
        };
        tx.set(scanLogRef, successLog);

        const nextCounters = {
          ...baseCounters,
          totalScans: baseCounters.totalScans + 1,
          successfulEntries: baseCounters.successfulEntries + 1,
        };
        if (freshScannerSnap.exists) {
          tx.update(scannerRef, { ...nextCounters, updatedAt: nowIso });
        }

        return {
          valid: true,
          statusCode: 200,
          scanResult: 'SUCCESS' as const,
          message: 'ENTRY ALLOWED: Welcome to the Event!',
          rejectionReason: null,
          scanId,
          timestamp: nowIso,
          ticket: buildTicketSummaryForScan(ticket, freshScanner, nowIso),
          logEntry: successLog,
          updatedCounters: nextCounters,
        };
      });

      // Update shared event monitoring & batch summary counters outside the ticket lock
      // using lock-free Firestore server-side atomic increments so gates never contend.
      const postCommitTasks: Array<Promise<void>> = [];
      if (txResult.logEntry) {
        postCommitTasks.push(
          applyScanToMonitoringStatsAtomic(db, txResult.logEntry)
        );
      }
      if (txResult.scanResult === 'SUCCESS' && previewTicket.batchId) {
        postCommitTasks.push(
          applyUsedTicketToQrBatchAtomic(
            db,
            previewTicket.batchId,
            previewTicket.ticketCategory || 'GENERAL',
            nowIso
          )
        );
      }
      if (postCommitTasks.length > 0) {
        await Promise.allSettled(postCommitTasks);
      }

      return txResult;
    } catch (err) {
      if (
        err &&
        typeof err === 'object' &&
        (err as { __jmmLocalHit?: boolean }).__jmmLocalHit
      ) {
        // Proceed cleanly to local fallback verification
      } else {
        if (!isFirestoreQuotaError(err)) throw err;
        activateQuotaFallback(err);
      }
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    let matchedTicket: TicketDocument | undefined;
    for (const t of store.tickets.values()) {
      if (t.qrTokenHash === tokenHash) {
        matchedTicket = t;
        break;
      }
    }

    const storedScanner = store.scanners.get(scanner.scannerId) || scanner;
    const currentCounters = () => ({
      totalScans: storedScanner.totalScans || 0,
      successfulEntries: storedScanner.successfulEntries || 0,
      duplicateScans: storedScanner.duplicateScans || 0,
      rejectedScans: storedScanner.rejectedScans || 0,
      lastScanAt: nowIso,
    });

    if (!storedScanner.active) {
      const reason = `Scanner ${storedScanner.scannerId} (${storedScanner.scannerName}) has been deactivated by an administrator.`;
      const logDoc: ScanLogDocument = {
        scanId,
        ticketId: matchedTicket?.ticketId ?? null,
        bookingId: matchedTicket?.bookingId ?? null,
        guestName: matchedTicket?.guestName ?? null,
        ticketCategory: matchedTicket?.ticketCategory ?? null,
        eventId:
          matchedTicket?.eventId || storedScanner.eventId || DEFAULT_CONCERT_EVENT_ID,
        scannerId: storedScanner.scannerId,
        scannerName: storedScanner.scannerName,
        gateId: storedScanner.assignedGateId,
        gateName: storedScanner.assignedGateName,
        scanResult: 'INVALID',
        rejectionReason: reason,
        previousCheckIn: null,
        timestamp: nowIso,
      };
      store.scanLogs.set(scanId, logDoc);
      persistMemoryStoreToDisk(store);
      return {
        valid: false,
        statusCode: 403,
        scanResult: 'INVALID',
        message: 'SCANNER DISABLED: Verification Blocked',
        rejectionReason: reason,
        scanId,
        timestamp: nowIso,
        ...(matchedTicket
          ? { ticket: buildTicketSummaryForScan(matchedTicket, storedScanner) }
          : {}),
        logEntry: logDoc,
        updatedCounters: currentCounters(),
      };
    }

    if (!matchedTicket) {
      const logDoc: ScanLogDocument = {
        scanId,
        ticketId: null,
        bookingId: null,
        guestName: null,
        ticketCategory: null,
        eventId: storedScanner.eventId || DEFAULT_CONCERT_EVENT_ID,
        scannerId: storedScanner.scannerId,
        scannerName: storedScanner.scannerName,
        gateId: storedScanner.assignedGateId,
        gateName: storedScanner.assignedGateName,
        scanResult: 'INVALID',
        rejectionReason: 'Unknown or invalid QR token: ticket not found.',
        previousCheckIn: null,
        timestamp: nowIso,
      };
      store.scanLogs.set(scanId, logDoc);
      storedScanner.totalScans += 1;
      storedScanner.rejectedScans += 1;
      storedScanner.lastScanAt = nowIso;
      persistMemoryStoreToDisk(store);
      return {
        valid: false,
        statusCode: 404,
        scanResult: 'INVALID',
        message: 'Invalid Ticket: QR token not recognized.',
        rejectionReason: logDoc.rejectionReason,
        scanId,
        timestamp: nowIso,
        logEntry: logDoc,
        updatedCounters: currentCounters(),
      };
    }

    if (
      storedScanner.eventId &&
      matchedTicket.eventId &&
      matchedTicket.eventId !== storedScanner.eventId
    ) {
      const reason = `Cross-event ticket mismatch: pass is for ${matchedTicket.eventId}, scanner is assigned to ${storedScanner.eventId}.`;
      const logDoc: ScanLogDocument = {
        scanId,
        ticketId: matchedTicket.ticketId,
        bookingId: matchedTicket.bookingId,
        guestName: matchedTicket.guestName,
        ticketCategory: matchedTicket.ticketCategory,
        eventId: matchedTicket.eventId,
        scannerId: storedScanner.scannerId,
        scannerName: storedScanner.scannerName,
        gateId: storedScanner.assignedGateId,
        gateName: storedScanner.assignedGateName,
        scanResult: 'WRONG_EVENT',
        rejectionReason: reason,
        previousCheckIn: null,
        timestamp: nowIso,
      };
      store.scanLogs.set(scanId, logDoc);
      storedScanner.totalScans += 1;
      storedScanner.rejectedScans += 1;
      storedScanner.lastScanAt = nowIso;
      persistMemoryStoreToDisk(store);
      return {
        valid: false,
        statusCode: 403,
        scanResult: 'WRONG_EVENT',
        message: 'WRONG EVENT: Pass Not Valid Here',
        rejectionReason: reason,
        scanId,
        timestamp: nowIso,
        ticket: buildTicketSummaryForScan(matchedTicket, storedScanner),
        logEntry: logDoc,
        updatedCounters: currentCounters(),
      };
    }

    if (matchedTicket.ticketStatus === 'used') {
      const prev: PreviousCheckInDetails = {
        checkedInAt: matchedTicket.checkedInAt || matchedTicket.generatedAt,
        checkedInBy: matchedTicket.checkedInBy || 'unknown',
        checkedInByName: matchedTicket.checkedInByName || null,
        gateId: matchedTicket.gateId || 'unknown',
        gateName: matchedTicket.gateName || null,
      };
      const reason = `Ticket ${matchedTicket.ticketId} was ALREADY SCANNED at ${prev.gateName || prev.gateId} (${prev.checkedInByName || prev.checkedInBy}) at ${formatNepalTime(prev.checkedInAt)} NPT.`;
      const logDoc: ScanLogDocument = {
        scanId,
        ticketId: matchedTicket.ticketId,
        bookingId: matchedTicket.bookingId,
        guestName: matchedTicket.guestName,
        ticketCategory: matchedTicket.ticketCategory,
        eventId: matchedTicket.eventId,
        scannerId: storedScanner.scannerId,
        scannerName: storedScanner.scannerName,
        gateId: storedScanner.assignedGateId,
        gateName: storedScanner.assignedGateName,
        scanResult: 'ALREADY_USED',
        rejectionReason: reason,
        previousCheckIn: prev,
        timestamp: nowIso,
      };
      store.scanLogs.set(scanId, logDoc);
      storedScanner.totalScans += 1;
      storedScanner.duplicateScans = (storedScanner.duplicateScans || 0) + 1;
      storedScanner.lastScanAt = nowIso;
      persistMemoryStoreToDisk(store);
      return {
        valid: false,
        statusCode: 409,
        scanResult: 'ALREADY_USED',
        message: 'ALREADY SCANNED: Duplicate Entry Blocked',
        rejectionReason: reason,
        scanId,
        timestamp: nowIso,
        ticket: buildTicketSummaryForScan(matchedTicket, storedScanner),
        previousCheckIn: prev,
        logEntry: logDoc,
        updatedCounters: currentCounters(),
      };
    }

    const assocBooking = !matchedTicket.batchId
      ? store.bookings.get(matchedTicket.bookingId)
      : undefined;
    const bookingCancelled =
      assocBooking &&
      (assocBooking.bookingStatus === 'cancelled' ||
        assocBooking.bookingStatus === 'expired' ||
        assocBooking.paymentStatus === 'failed');

    if (matchedTicket.ticketStatus === 'cancelled' || bookingCancelled) {
      const reason = `Ticket ${matchedTicket.ticketId} has been CANCELLED and is no longer valid for entry.`;
      const logDoc: ScanLogDocument = {
        scanId,
        ticketId: matchedTicket.ticketId,
        bookingId: matchedTicket.bookingId,
        guestName: matchedTicket.guestName,
        ticketCategory: matchedTicket.ticketCategory,
        eventId: matchedTicket.eventId,
        scannerId: storedScanner.scannerId,
        scannerName: storedScanner.scannerName,
        gateId: storedScanner.assignedGateId,
        gateName: storedScanner.assignedGateName,
        scanResult: 'CANCELLED',
        rejectionReason: reason,
        previousCheckIn: null,
        timestamp: nowIso,
      };
      store.scanLogs.set(scanId, logDoc);
      storedScanner.totalScans += 1;
      storedScanner.rejectedScans += 1;
      storedScanner.lastScanAt = nowIso;
      persistMemoryStoreToDisk(store);
      return {
        valid: false,
        statusCode: 409,
        scanResult: 'CANCELLED',
        message: 'TICKET CANCELLED: Entry Denied',
        rejectionReason: reason,
        scanId,
        timestamp: nowIso,
        ticket: buildTicketSummaryForScan(matchedTicket, storedScanner),
        logEntry: logDoc,
        updatedCounters: currentCounters(),
      };
    }

    matchedTicket.ticketStatus = 'used';
    matchedTicket.checkedInAt = nowIso;
    matchedTicket.checkedInBy = storedScanner.scannerId;
    matchedTicket.checkedInByName = storedScanner.scannerName;
    matchedTicket.gateId = storedScanner.assignedGateId;
    matchedTicket.gateName = storedScanner.assignedGateName;

    if (matchedTicket.batchId) {
      const memBatch = store.qrBatches.get(matchedTicket.batchId);
      if (memBatch?.scanStats) {
        memBatch.scanStats = applyTicketTransitionToBatchStats(
          memBatch.scanStats,
          matchedTicket.ticketCategory || 'GENERAL',
          'valid',
          'used'
        );
        memBatch.updatedAt = nowIso;
      }
    }

    const successLog: ScanLogDocument = {
      scanId,
      ticketId: matchedTicket.ticketId,
      bookingId: matchedTicket.bookingId,
      guestName: matchedTicket.guestName,
      ticketCategory: matchedTicket.ticketCategory,
      eventId: matchedTicket.eventId,
      scannerId: storedScanner.scannerId,
      scannerName: storedScanner.scannerName,
      gateId: storedScanner.assignedGateId,
      gateName: storedScanner.assignedGateName,
      scanResult: 'SUCCESS',
      rejectionReason: null,
      previousCheckIn: null,
      timestamp: nowIso,
    };
    store.scanLogs.set(scanId, successLog);
    storedScanner.totalScans += 1;
    storedScanner.successfulEntries += 1;
    storedScanner.lastScanAt = nowIso;
    persistMemoryStoreToDisk(store);

    return {
      valid: true,
      statusCode: 200,
      scanResult: 'SUCCESS',
      message: 'ENTRY ALLOWED: Welcome to the Event!',
      rejectionReason: null,
      scanId,
      timestamp: nowIso,
      ticket: buildTicketSummaryForScan(matchedTicket, storedScanner, nowIso),
      logEntry: successLog,
      updatedCounters: currentCounters(),
    };
  });
}

async function recordScanAuditAndCounter(
  logDoc: ScanLogDocument,
  isSuccess: boolean
): Promise<VerifyTicketScanResponse['updatedCounters']> {
  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const scannerRef = db
        .collection(TICKETING_COLLECTIONS.SCANNERS)
        .doc(logDoc.scannerId);
      const logRef = db
        .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
        .doc(logDoc.scanId);

      const updatedCounters = await db.runTransaction(async (tx) => {
        const scannerSnap = await tx.get(scannerRef);
        tx.set(logRef, logDoc);
        let nextCounters: VerifyTicketScanResponse['updatedCounters'];
        if (scannerSnap.exists) {
          const s = scannerSnap.data() as ScannerDocument;
          nextCounters = {
            totalScans: (s.totalScans || 0) + 1,
            successfulEntries:
              (s.successfulEntries || 0) + (isSuccess ? 1 : 0),
            duplicateScans: s.duplicateScans || 0,
            rejectedScans: (s.rejectedScans || 0) + (isSuccess ? 0 : 1),
            lastScanAt: logDoc.timestamp,
          };
          tx.update(scannerRef, {
            ...nextCounters,
            updatedAt: logDoc.timestamp,
          });
        }
        return nextCounters;
      });

      await applyScanToMonitoringStatsAtomic(db, logDoc);
      return updatedCounters;
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    store.scanLogs.set(logDoc.scanId, logDoc);
    const s = store.scanners.get(logDoc.scannerId);
    let updatedCounters: VerifyTicketScanResponse['updatedCounters'];
    if (s) {
      s.totalScans += 1;
      if (isSuccess) s.successfulEntries += 1;
      else s.rejectedScans += 1;
      s.lastScanAt = logDoc.timestamp;
      updatedCounters = {
        totalScans: s.totalScans,
        successfulEntries: s.successfulEntries,
        duplicateScans: s.duplicateScans || 0,
        rejectedScans: s.rejectedScans,
        lastScanAt: logDoc.timestamp,
      };
    }
    persistMemoryStoreToDisk(store);
    return updatedCounters;
  });
}

export async function getScannerLogs(
  scannerId: string,
  limit = 25
): Promise<ScanLogDocument[]> {
  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      try {
        const orderedSnap = await db
          .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
          .where('scannerId', '==', scannerId)
          .orderBy('timestamp', 'desc')
          .limit(limit)
          .get();
        return orderedSnap.docs.map((d) => d.data() as ScanLogDocument);
      } catch (indexErr) {
        if (!isFirestoreIndexError(indexErr)) {
          throw indexErr;
        }
        const fallbackSnap = await db
          .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
          .where('scannerId', '==', scannerId)
          .get();
        return fallbackSnap.docs
          .map((d) => d.data() as ScanLogDocument)
          .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
          .slice(0, limit);
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  return Array.from(store.scanLogs.values())
    .filter((l) => l.scannerId === scannerId)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, limit);
}

// ============================================================================
// MONITORING STATS AGGREGATION & SINGLE-DOC LIVE SUMMARY
// ============================================================================

function buildBatchScanStatsFromCategories(
  categories: QrBatchCategorySummary[]
): QrBatchScanStats {
  const byCategory: QrBatchScanStats['byCategory'] = {};
  let totalValid = 0;
  for (const c of categories) {
    byCategory[c.category] = {
      scannedCount: 0,
      validCount: c.quantity,
      cancelledCount: 0,
    };
    totalValid += c.quantity;
  }
  return {
    scannedCount: 0,
    validCount: totalValid,
    cancelledCount: 0,
    byCategory,
  };
}

function applyTicketTransitionToBatchStats(
  stats: QrBatchScanStats,
  category: string,
  fromStatus: 'valid',
  toStatus: 'used' | 'cancelled'
): QrBatchScanStats {
  void fromStatus;
  const cat = stats.byCategory[category] ?? {
    scannedCount: 0,
    validCount: 0,
    cancelledCount: 0,
  };
  const nextCat = {
    scannedCount: cat.scannedCount + (toStatus === 'used' ? 1 : 0),
    validCount: Math.max(0, cat.validCount - 1),
    cancelledCount: cat.cancelledCount + (toStatus === 'cancelled' ? 1 : 0),
  };
  return {
    scannedCount: stats.scannedCount + (toStatus === 'used' ? 1 : 0),
    validCount: Math.max(0, stats.validCount - 1),
    cancelledCount: stats.cancelledCount + (toStatus === 'cancelled' ? 1 : 0),
    byCategory: {
      ...stats.byCategory,
      [category]: nextCat,
    },
  };
}

function applyIssuedTicketsToMonitoringDoc(
  doc: MonitoringStatsDocument,
  tickets: TicketDocument[],
  nowIso: string
): MonitoringStatsDocument {
  const byCategory = { ...doc.byCategory };
  let added = 0;
  for (const t of tickets) {
    const cat = t.ticketCategory || 'General';
    const current = byCategory[cat] ?? {
      issued: 0,
      checkedIn: 0,
      remaining: 0,
      cancelled: 0,
    };
    byCategory[cat] = {
      ...current,
      issued: current.issued + 1,
      remaining: current.remaining + 1,
    };
    added += 1;
  }
  return {
    ...doc,
    totalTicketsIssued: doc.totalTicketsIssued + added,
    remainingGuests: doc.remainingGuests + added,
    byCategory,
    version: (doc.version || 0) + 1,
    updatedAt: nowIso,
  };
}

function applyTicketCancelledToMonitoringDoc(
  doc: MonitoringStatsDocument,
  category: string,
  nowIso: string
): MonitoringStatsDocument {
  const current = doc.byCategory[category] ?? {
    issued: 0,
    checkedIn: 0,
    remaining: 0,
    cancelled: 0,
  };
  return {
    ...doc,
    remainingGuests: Math.max(0, doc.remainingGuests - 1),
    totalCancelledTickets: doc.totalCancelledTickets + 1,
    byCategory: {
      ...doc.byCategory,
      [category]: {
        ...current,
        remaining: Math.max(0, current.remaining - 1),
        cancelled: current.cancelled + 1,
      },
    },
    version: (doc.version || 0) + 1,
    updatedAt: nowIso,
  };
}

function applyRemovedScanLogsToMonitoringDoc(
  doc: MonitoringStatsDocument,
  removedLogs: ScanLogDocument[],
  nowIso: string
): MonitoringStatsDocument {
  if (removedLogs.length === 0) return doc;

  const byGate = { ...doc.byGate };
  const byScanner = { ...doc.byScanner };
  let removedTotal = 0;
  let removedDup = 0;
  let removedRej = 0;

  for (const log of removedLogs) {
    removedTotal += 1;
    const isSuccess = log.scanResult === 'SUCCESS';
    const isDup = log.scanResult === 'ALREADY_USED';
    const isRej = !isSuccess && !isDup;
    if (isDup) removedDup += 1;
    if (isRej) removedRej += 1;

    const gateKey = log.gateId || 'UNKNOWN';
    if (byGate[gateKey]) {
      const cur = byGate[gateKey];
      const next = {
        ...cur,
        successfulEntries: Math.max(0, cur.successfulEntries - (isSuccess ? 1 : 0)),
        duplicateAttempts: Math.max(0, cur.duplicateAttempts - (isDup ? 1 : 0)),
        rejectedScans: Math.max(0, cur.rejectedScans - (isRej ? 1 : 0)),
      };
      if (
        next.successfulEntries === 0 &&
        next.duplicateAttempts === 0 &&
        next.rejectedScans === 0
      ) {
        delete byGate[gateKey];
      } else {
        byGate[gateKey] = next;
      }
    }

    const scnKey = log.scannerId || 'UNKNOWN';
    if (byScanner[scnKey]) {
      const cur = byScanner[scnKey];
      const next = {
        ...cur,
        successfulEntries: Math.max(0, cur.successfulEntries - (isSuccess ? 1 : 0)),
        duplicateAttempts: Math.max(0, cur.duplicateAttempts - (isDup ? 1 : 0)),
        rejectedScans: Math.max(0, cur.rejectedScans - (isRej ? 1 : 0)),
      };
      if (
        next.successfulEntries === 0 &&
        next.duplicateAttempts === 0 &&
        next.rejectedScans === 0
      ) {
        delete byScanner[scnKey];
      } else {
        byScanner[scnKey] = next;
      }
    }
  }

  return {
    ...doc,
    totalScanAttempts: Math.max(0, doc.totalScanAttempts - removedTotal),
    duplicateScanAttempts: Math.max(0, doc.duplicateScanAttempts - removedDup),
    rejectedScans: Math.max(0, doc.rejectedScans - removedRej),
    byGate,
    byScanner,
    version: (doc.version || 0) + 1,
    updatedAt: nowIso,
  };
}

function applyBatchCancelledToMonitoringDoc(
  doc: MonitoringStatsDocument,
  cancelledTickets: TicketDocument[],
  removedLogs: ScanLogDocument[],
  nowIso: string
): MonitoringStatsDocument {
  const byCategory = { ...doc.byCategory };
  let validToCancelled = 0;
  let usedToCancelled = 0;

  for (const t of cancelledTickets) {
    const cat = t.ticketCategory || 'GENERAL';
    const current = byCategory[cat] ?? {
      issued: 0,
      checkedIn: 0,
      remaining: 0,
      cancelled: 0,
    };
    if (t.ticketStatus === 'used') {
      usedToCancelled += 1;
      byCategory[cat] = {
        ...current,
        checkedIn: Math.max(0, current.checkedIn - 1),
        cancelled: current.cancelled + 1,
      };
    } else if (t.ticketStatus === 'valid') {
      validToCancelled += 1;
      byCategory[cat] = {
        ...current,
        remaining: Math.max(0, current.remaining - 1),
        cancelled: current.cancelled + 1,
      };
    }
  }

  const totalNewlyCancelled = validToCancelled + usedToCancelled;
  const afterTickets: MonitoringStatsDocument = {
    ...doc,
    totalGuestsCheckedIn: Math.max(0, doc.totalGuestsCheckedIn - usedToCancelled),
    remainingGuests: Math.max(0, doc.remainingGuests - validToCancelled),
    totalCancelledTickets: doc.totalCancelledTickets + totalNewlyCancelled,
    byCategory,
    version: (doc.version || 0) + 1,
    updatedAt: nowIso,
  };

  return applyRemovedScanLogsToMonitoringDoc(afterTickets, removedLogs, nowIso);
}

function applyBatchDeletedToMonitoringDoc(
  doc: MonitoringStatsDocument,
  deletedTickets: TicketDocument[],
  removedLogs: ScanLogDocument[],
  nowIso: string
): MonitoringStatsDocument {
  const byCategory = { ...doc.byCategory };
  let removedTotal = 0;
  let removedCheckedIn = 0;
  let removedRemaining = 0;
  let removedCancelled = 0;
  for (const t of deletedTickets) {
    const cat = t.ticketCategory || 'General';
    const current = byCategory[cat] ?? {
      issued: 0,
      checkedIn: 0,
      remaining: 0,
      cancelled: 0,
    };
    removedTotal += 1;
    if (t.ticketStatus === 'used') {
      removedCheckedIn += 1;
      byCategory[cat] = {
        ...current,
        issued: Math.max(0, current.issued - 1),
        checkedIn: Math.max(0, current.checkedIn - 1),
      };
    } else if (t.ticketStatus === 'cancelled') {
      removedCancelled += 1;
      byCategory[cat] = {
        ...current,
        issued: Math.max(0, current.issued - 1),
        cancelled: Math.max(0, current.cancelled - 1),
      };
    } else {
      removedRemaining += 1;
      byCategory[cat] = {
        ...current,
        issued: Math.max(0, current.issued - 1),
        remaining: Math.max(0, current.remaining - 1),
      };
    }
    if (byCategory[cat].issued === 0) {
      delete byCategory[cat];
    }
  }
  const afterTickets: MonitoringStatsDocument = {
    ...doc,
    totalTicketsIssued: Math.max(0, doc.totalTicketsIssued - removedTotal),
    totalGuestsCheckedIn: Math.max(0, doc.totalGuestsCheckedIn - removedCheckedIn),
    remainingGuests: Math.max(0, doc.remainingGuests - removedRemaining),
    totalCancelledTickets: Math.max(0, doc.totalCancelledTickets - removedCancelled),
    byCategory,
    version: (doc.version || 0) + 1,
    updatedAt: nowIso,
  };

  return applyRemovedScanLogsToMonitoringDoc(afterTickets, removedLogs, nowIso);
}

/**
 * Updates `monitoringStats/{eventId}` with lock-free Firestore server-side atomic increments
 * outside the ticket check-in transaction so concurrent gates never contend or abort scans.
 */
async function applyScanToMonitoringStatsAtomic(
  db: RestFirestore,
  logDoc: ScanLogDocument
): Promise<void> {
  const eventId = logDoc.eventId || DEFAULT_CONCERT_EVENT_ID;
  const statsRef = db
    .collection(TICKETING_COLLECTIONS.MONITORING_STATS)
    .doc(eventId);
  const gateKey = logDoc.gateId || 'UNKNOWN';
  const scnKey = logDoc.scannerId || 'UNKNOWN';
  const isSuccess = logDoc.scanResult === 'SUCCESS';
  const isDup = logDoc.scanResult === 'ALREADY_USED';
  const isRej = !isSuccess && !isDup;

  const setFields: AtomicFieldAssignment[] = [
    { path: ['lastScanAt'], value: logDoc.timestamp },
    { path: ['updatedAt'], value: logDoc.timestamp },
    { path: ['byGate', gateKey, 'gateId'], value: gateKey },
    { path: ['byGate', gateKey, 'gateName'], value: logDoc.gateName || gateKey },
    { path: ['byScanner', scnKey, 'scannerId'], value: scnKey },
    {
      path: ['byScanner', scnKey, 'scannerName'],
      value: logDoc.scannerName || scnKey,
    },
    { path: ['byScanner', scnKey, 'assignedGateId'], value: gateKey },
    {
      path: ['byScanner', scnKey, 'assignedGateName'],
      value: logDoc.gateName || gateKey,
    },
    { path: ['byScanner', scnKey, 'lastScanAt'], value: logDoc.timestamp },
  ];

  const increments: AtomicFieldIncrement[] = [
    { path: ['totalScanAttempts'], delta: 1 },
    { path: ['version'], delta: 1 },
  ];

  if (isSuccess) {
    increments.push(
      { path: ['totalGuestsCheckedIn'], delta: 1 },
      { path: ['remainingGuests'], delta: -1 },
      { path: ['byGate', gateKey, 'successfulEntries'], delta: 1 },
      { path: ['byScanner', scnKey, 'successfulEntries'], delta: 1 }
    );
    if (logDoc.ticketCategory) {
      increments.push(
        { path: ['byCategory', logDoc.ticketCategory, 'checkedIn'], delta: 1 },
        { path: ['byCategory', logDoc.ticketCategory, 'remaining'], delta: -1 }
      );
    }
  } else if (isDup) {
    increments.push(
      { path: ['duplicateScanAttempts'], delta: 1 },
      { path: ['byGate', gateKey, 'duplicateAttempts'], delta: 1 },
      { path: ['byScanner', scnKey, 'duplicateAttempts'], delta: 1 }
    );
  } else if (isRej) {
    increments.push(
      { path: ['rejectedScans'], delta: 1 },
      { path: ['byGate', gateKey, 'rejectedScans'], delta: 1 },
      { path: ['byScanner', scnKey, 'rejectedScans'], delta: 1 }
    );
  }

  try {
    await statsRef.atomicUpdate({
      set: setFields,
      increments,
      requireExists: true,
    });
  } catch (err) {
    if (err instanceof RestApiError && err.status === 404) {
      // Monitoring summary doc has not been bootstrapped yet; first admin load reconciles it.
      return;
    }
    if (isFirestoreQuotaError(err)) {
      activateQuotaFallback(err);
      return;
    }
    console.warn('[applyScanToMonitoringStatsAtomic] Non-fatal stats update error:', err);
  }
}

/**
 * Updates `qrBatches/{batchId}.scanStats` via lock-free server-side increments after a
 * valid pass is marked `used`, avoiding cross-gate transaction contention on shared batches.
 */
async function applyUsedTicketToQrBatchAtomic(
  db: RestFirestore,
  batchId: string,
  ticketCategory: string,
  nowIso: string
): Promise<void> {
  const batchRef = db
    .collection(TICKETING_COLLECTIONS.QR_BATCHES)
    .doc(batchId);
  const category = ticketCategory || 'GENERAL';

  try {
    await batchRef.atomicUpdate({
      set: [{ path: ['updatedAt'], value: nowIso }],
      increments: [
        { path: ['scanStats', 'scannedCount'], delta: 1 },
        { path: ['scanStats', 'validCount'], delta: -1 },
        { path: ['scanStats', 'byCategory', category, 'scannedCount'], delta: 1 },
        { path: ['scanStats', 'byCategory', category, 'validCount'], delta: -1 },
      ],
      requireExists: true,
    });
  } catch (err) {
    if (err instanceof RestApiError && err.status === 404) {
      return;
    }
    if (isFirestoreQuotaError(err)) {
      activateQuotaFallback(err);
      return;
    }
    console.warn('[applyUsedTicketToQrBatchAtomic] Non-fatal batch stats update error:', err);
  }
}

async function bumpMonitoringStatsIfBootstrapped(
  eventId: string,
  updater: (current: MonitoringStatsDocument) => MonitoringStatsDocument
): Promise<void> {
  if (!shouldUseFirestorePrimary()) return;
  try {
    const db = getTicketingFirestore();
    const ref = db
      .collection(TICKETING_COLLECTIONS.MONITORING_STATS)
      .doc(eventId);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const updated = updater(snap.data() as MonitoringStatsDocument);
      tx.set(ref, updated);
    });
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      activateQuotaFallback(err);
    }
  }
}

function computeVelocityAndTimeline(
  scanLogs: ScanLogDocument[],
  nowMs: number = Date.now()
): {
  recentEntries5m: number;
  recentEntries15m: number;
  entriesPerMinute: number;
  timelineBuckets: GateTimelineBucket[];
} {
  const fiveMinAgo = nowMs - 5 * 60 * 1000;
  const fifteenMinAgo = nowMs - 15 * 60 * 1000;

  let recentEntries5m = 0;
  let recentEntries15m = 0;
  let latestLogMs = 0;

  for (const log of scanLogs) {
    const ts = Date.parse(log.timestamp);
    if (Number.isNaN(ts)) continue;
    if (ts > latestLogMs) latestLogMs = ts;
    if (log.scanResult === 'SUCCESS') {
      if (ts >= fiveMinAgo) recentEntries5m += 1;
      if (ts >= fifteenMinAgo) recentEntries15m += 1;
    }
  }

  const entriesPerMinute =
    recentEntries5m > 0
      ? Math.round((recentEntries5m / 5) * 10) / 10
      : Math.round((recentEntries15m / 15) * 10) / 10;

  // Build 12 x 15-minute buckets (3-hour window anchored to latest scan or now)
  const BUCKET_MS = 15 * 60 * 1000;
  const BUCKET_COUNT = 12;
  const anchorMs =
    latestLogMs > 0 && nowMs - latestLogMs > 3 * 60 * 60 * 1000
      ? Math.ceil(latestLogMs / BUCKET_MS) * BUCKET_MS
      : Math.ceil(nowMs / BUCKET_MS) * BUCKET_MS;
  const windowStart = anchorMs - BUCKET_COUNT * BUCKET_MS;

  const buckets: GateTimelineBucket[] = [];
  for (let i = 0; i < BUCKET_COUNT; i += 1) {
    const start = windowStart + i * BUCKET_MS;
    buckets.push({
      label: formatNepalBucketLabel(start),
      isoStart: new Date(start).toISOString(),
      accepted: 0,
      duplicate: 0,
      rejected: 0,
    });
  }

  for (const log of scanLogs) {
    const ts = Date.parse(log.timestamp);
    if (Number.isNaN(ts) || ts < windowStart || ts >= anchorMs) continue;
    const idx = Math.min(
      BUCKET_COUNT - 1,
      Math.max(0, Math.floor((ts - windowStart) / BUCKET_MS))
    );
    if (log.scanResult === 'SUCCESS') {
      buckets[idx].accepted += 1;
    } else if (log.scanResult === 'ALREADY_USED') {
      buckets[idx].duplicate += 1;
    } else {
      buckets[idx].rejected += 1;
    }
  }

  return {
    recentEntries5m,
    recentEntries15m,
    entriesPerMinute,
    timelineBuckets: buckets,
  };
}

export function computeMonitoringStats(params: {
  tickets: TicketDocument[];
  scanLogs: ScanLogDocument[];
  scanners: ScannerDocument[];
  nowMs?: number;
}): GateMonitoringStats {
  const { tickets, scanLogs, scanners, nowMs = Date.now() } = params;

  const totalTicketsIssued = tickets.length;
  const totalGuestsCheckedIn = tickets.filter(
    (t) => t.ticketStatus === 'used'
  ).length;
  const remainingGuests = tickets.filter(
    (t) => t.ticketStatus === 'valid'
  ).length;
  const totalCancelledTickets = tickets.filter(
    (t) => t.ticketStatus === 'cancelled'
  ).length;

  const activeIssued = Math.max(0, totalTicketsIssued - totalCancelledTickets);
  const checkInRatePercent =
    activeIssued > 0
      ? Math.round((totalGuestsCheckedIn / activeIssued) * 1000) / 10
      : 0;

  const rejectedScans = scanLogs.filter(
    (l) => l.scanResult !== 'SUCCESS' && l.scanResult !== 'ALREADY_USED'
  ).length;
  const duplicateScanAttempts = scanLogs.filter(
    (l) => l.scanResult === 'ALREADY_USED'
  ).length;

  const gateMap = new Map<
    string,
    {
      gateId: string;
      gateName: string;
      successfulEntries: number;
      rejectedScans: number;
      duplicateAttempts: number;
    }
  >();

  const scannerStatMap = new Map<
    string,
    {
      scannerId: string;
      scannerName: string;
      assignedGateId: string;
      assignedGateName: string;
      successfulEntries: number;
      rejectedScans: number;
      duplicateAttempts: number;
      active: boolean;
      removed: boolean;
      lastScanAt: string | null;
    }
  >();

  for (const s of scanners) {
    if (!gateMap.has(s.assignedGateId)) {
      gateMap.set(s.assignedGateId, {
        gateId: s.assignedGateId,
        gateName: s.assignedGateName,
        successfulEntries: 0,
        rejectedScans: 0,
        duplicateAttempts: 0,
      });
    }
    scannerStatMap.set(s.scannerId, {
      scannerId: s.scannerId,
      scannerName: s.scannerName,
      assignedGateId: s.assignedGateId,
      assignedGateName: s.assignedGateName,
      successfulEntries: 0,
      rejectedScans: 0,
      duplicateAttempts: 0,
      active: s.active,
      removed: false,
      lastScanAt: s.lastScanAt ?? null,
    });
  }

  for (const log of scanLogs) {
    const existing = gateMap.get(log.gateId) || {
      gateId: log.gateId,
      gateName: log.gateName,
      successfulEntries: 0,
      rejectedScans: 0,
      duplicateAttempts: 0,
    };
    const scnEntry = scannerStatMap.get(log.scannerId) || {
      scannerId: log.scannerId,
      scannerName: log.scannerName || log.scannerId,
      assignedGateId: log.gateId,
      assignedGateName: log.gateName || log.gateId,
      successfulEntries: 0,
      rejectedScans: 0,
      duplicateAttempts: 0,
      active: false,
      removed: true,
      lastScanAt: null,
    };

    if (log.scanResult === 'SUCCESS') {
      existing.successfulEntries += 1;
      scnEntry.successfulEntries += 1;
    } else if (log.scanResult === 'ALREADY_USED') {
      existing.duplicateAttempts += 1;
      scnEntry.duplicateAttempts += 1;
    } else {
      existing.rejectedScans += 1;
      scnEntry.rejectedScans += 1;
    }
    if (!scnEntry.lastScanAt || log.timestamp > scnEntry.lastScanAt) {
      scnEntry.lastScanAt = log.timestamp;
    }
    gateMap.set(log.gateId, existing);
    scannerStatMap.set(log.scannerId, scnEntry);
  }

  const categoryMap = new Map<
    string,
    {
      category: string;
      issued: number;
      checkedIn: number;
      remaining: number;
      cancelled: number;
    }
  >();
  for (const t of tickets) {
    const cat = t.ticketCategory || 'General';
    const entry = categoryMap.get(cat) || {
      category: cat,
      issued: 0,
      checkedIn: 0,
      remaining: 0,
      cancelled: 0,
    };
    entry.issued += 1;
    if (t.ticketStatus === 'used') entry.checkedIn += 1;
    else if (t.ticketStatus === 'cancelled') entry.cancelled += 1;
    else entry.remaining += 1;
    categoryMap.set(cat, entry);
  }

  const velocity = computeVelocityAndTimeline(scanLogs, nowMs);

  return {
    totalTicketsIssued,
    totalGuestsCheckedIn,
    remainingGuests,
    totalCancelledTickets,
    totalScanAttempts: scanLogs.length,
    rejectedScans,
    duplicateScanAttempts,
    checkInRatePercent,
    ...velocity,
    entriesByGate: Array.from(gateMap.values()).sort((a, b) =>
      a.gateId.localeCompare(b.gateId)
    ),
    entriesByScanner: Array.from(scannerStatMap.values()).sort((a, b) =>
      a.assignedGateId.localeCompare(b.assignedGateId)
    ),
    entriesByCategory: Array.from(categoryMap.values()).sort((a, b) =>
      a.category.localeCompare(b.category)
    ),
  };
}

function monitoringDocToGateStats(
  doc: MonitoringStatsDocument,
  scanners: ScannerDocument[],
  recentLogs: ScanLogDocument[]
): GateMonitoringStats {
  const totalTicketsIssued = Math.max(0, doc.totalTicketsIssued ?? 0);
  const totalCancelledTickets = Math.max(0, doc.totalCancelledTickets ?? 0);
  const totalGuestsCheckedIn = Math.max(0, doc.totalGuestsCheckedIn ?? 0);
  const activeIssued = Math.max(0, totalTicketsIssued - totalCancelledTickets);
  const checkInRatePercent =
    activeIssued > 0
      ? Math.round((totalGuestsCheckedIn / activeIssued) * 1000) / 10
      : 0;

  const gateMap = new Map(
    Object.values(doc.byGate || {}).map((g) => [
      g.gateId,
      {
        gateId: g.gateId,
        gateName: g.gateName || g.gateId,
        successfulEntries: Math.max(0, g.successfulEntries ?? 0),
        rejectedScans: Math.max(0, g.rejectedScans ?? 0),
        duplicateAttempts: Math.max(0, g.duplicateAttempts ?? 0),
      },
    ])
  );
  const scannerById = new Map(scanners.map((s) => [s.scannerId, s]));
  const scannerStatMap = new Map<
    string,
    GateMonitoringStats['entriesByScanner'][number]
  >();

  for (const s of scanners) {
    if (!gateMap.has(s.assignedGateId)) {
      gateMap.set(s.assignedGateId, {
        gateId: s.assignedGateId,
        gateName: s.assignedGateName,
        successfulEntries: 0,
        rejectedScans: 0,
        duplicateAttempts: 0,
      });
    }
    const stored = doc.byScanner?.[s.scannerId];
    scannerStatMap.set(s.scannerId, {
      scannerId: s.scannerId,
      scannerName: s.scannerName,
      assignedGateId: s.assignedGateId,
      assignedGateName: s.assignedGateName,
      successfulEntries: Math.max(0, stored?.successfulEntries ?? 0),
      rejectedScans: Math.max(0, stored?.rejectedScans ?? 0),
      duplicateAttempts: Math.max(0, stored?.duplicateAttempts ?? 0),
      active: s.active,
      removed: false,
      lastScanAt: s.lastScanAt || stored?.lastScanAt || null,
    });
  }

  for (const stored of Object.values(doc.byScanner || {})) {
    if (scannerById.has(stored.scannerId)) continue;
    scannerStatMap.set(stored.scannerId, {
      scannerId: stored.scannerId,
      scannerName: stored.scannerName || stored.scannerId,
      assignedGateId: stored.assignedGateId || 'UNKNOWN',
      assignedGateName: stored.assignedGateName || stored.assignedGateId || 'UNKNOWN',
      successfulEntries: Math.max(0, stored.successfulEntries ?? 0),
      rejectedScans: Math.max(0, stored.rejectedScans ?? 0),
      duplicateAttempts: Math.max(0, stored.duplicateAttempts ?? 0),
      active: false,
      removed: true,
      lastScanAt: stored.lastScanAt ?? null,
    });
  }

  const entriesByCategory = Object.entries(doc.byCategory || {})
    .map(([category, counts]) => ({
      category,
      issued: Math.max(0, counts.issued ?? 0),
      checkedIn: Math.max(0, counts.checkedIn ?? 0),
      remaining: Math.max(0, counts.remaining ?? 0),
      cancelled: Math.max(0, counts.cancelled ?? 0),
    }))
    .sort((a, b) => a.category.localeCompare(b.category));

  const velocity = computeVelocityAndTimeline(recentLogs);

  return {
    totalTicketsIssued,
    totalGuestsCheckedIn,
    remainingGuests: Math.max(0, doc.remainingGuests ?? 0),
    totalCancelledTickets,
    totalScanAttempts: Math.max(0, doc.totalScanAttempts ?? 0),
    rejectedScans: Math.max(0, doc.rejectedScans ?? 0),
    duplicateScanAttempts: Math.max(0, doc.duplicateScanAttempts ?? 0),
    checkInRatePercent,
    ...velocity,
    entriesByGate: Array.from(gateMap.values()).sort((a, b) =>
      a.gateId.localeCompare(b.gateId)
    ),
    entriesByScanner: Array.from(scannerStatMap.values()).sort((a, b) =>
      a.assignedGateId.localeCompare(b.assignedGateId)
    ),
    entriesByCategory,
  };
}

/**
 * Rebuilds the compact `monitoringStats/{eventId}` summary document from source Firestore collections.
 * Runs automatically once when bootstrapping an event, or on demand when Admin clicks "Recalculate Totals".
 */
export async function reconcileGateMonitoringStats(
  eventId: string = DEFAULT_CONCERT_EVENT_ID
): Promise<{
  statsDoc: MonitoringStatsDocument;
  stats: GateMonitoringStats;
  recentLogs: ScanLogDocument[];
  scanners: ScannerDocument[];
  scannedTickets: PublicTicketRecord[];
}> {
  const nowIso = new Date().toISOString();
  const store = getMemoryStore();

  const ticketMap = new Map<string, TicketDocument>();
  for (const t of store.tickets.values()) {
    if (t.eventId === eventId) ticketMap.set(t.ticketId, { ...t });
  }
  const logMap = new Map<string, ScanLogDocument>();
  for (const l of store.scanLogs.values()) {
    if (l.eventId === eventId) logMap.set(l.scanId, { ...l });
  }
  const scannerMap = new Map<string, ScannerDocument>();
  for (const s of store.scanners.values()) {
    if (!store.deletedScannerIds.has(s.scannerId) && s.eventId === eventId) {
      scannerMap.set(s.scannerId, { ...s });
    }
  }

  let firestoreReadSucceeded = false;

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const [ticketsSnap, logsSnap, scannersSnap] = await Promise.all([
        db
          .collection(TICKETING_COLLECTIONS.TICKETS)
          .where('eventId', '==', eventId)
          .get(),
        db
          .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
          .where('eventId', '==', eventId)
          .get(),
        db
          .collection(TICKETING_COLLECTIONS.SCANNERS)
          .where('eventId', '==', eventId)
          .get(),
      ]);

      for (const doc of ticketsSnap.docs) {
        const fsTicket = doc.data() as TicketDocument;
        ticketMap.set(fsTicket.ticketId, fsTicket);
      }
      for (const doc of logsSnap.docs) {
        const l = doc.data() as ScanLogDocument;
        logMap.set(l.scanId, l);
      }
      for (const doc of scannersSnap.docs) {
        const fsScanner = doc.data() as ScannerDocument;
        if (store.deletedScannerIds.has(fsScanner.scannerId)) continue;
        scannerMap.set(fsScanner.scannerId, {
          ...fsScanner,
          duplicateScans: fsScanner.duplicateScans ?? 0,
        });
      }
      firestoreReadSucceeded = true;
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const tickets = Array.from(ticketMap.values());
  const scanLogs = Array.from(logMap.values()).sort((a, b) =>
    (b.timestamp || '').localeCompare(a.timestamp || '')
  );
  const scanners = Array.from(scannerMap.values()).sort((a, b) =>
    a.assignedGateId.localeCompare(b.assignedGateId)
  );
  const stats = computeMonitoringStats({ tickets, scanLogs, scanners });

  const byCategory: MonitoringStatsDocument['byCategory'] = {};
  for (const c of stats.entriesByCategory) {
    byCategory[c.category] = {
      issued: c.issued,
      checkedIn: c.checkedIn,
      remaining: c.remaining,
      cancelled: c.cancelled,
    };
  }
  const byGate: MonitoringStatsDocument['byGate'] = {};
  for (const g of stats.entriesByGate) {
    byGate[g.gateId] = { ...g };
  }
  const byScanner: MonitoringStatsDocument['byScanner'] = {};
  for (const s of stats.entriesByScanner) {
    byScanner[s.scannerId] = {
      scannerId: s.scannerId,
      scannerName: s.scannerName,
      assignedGateId: s.assignedGateId,
      assignedGateName: s.assignedGateName,
      successfulEntries: s.successfulEntries,
      rejectedScans: s.rejectedScans,
      duplicateAttempts: s.duplicateAttempts ?? 0,
      lastScanAt: s.lastScanAt ?? null,
    };
  }

  const statsDoc: MonitoringStatsDocument = {
    eventId,
    totalTicketsIssued: stats.totalTicketsIssued,
    totalGuestsCheckedIn: stats.totalGuestsCheckedIn,
    remainingGuests: stats.remainingGuests,
    totalCancelledTickets: stats.totalCancelledTickets,
    totalScanAttempts: stats.totalScanAttempts,
    rejectedScans: stats.rejectedScans,
    duplicateScanAttempts: stats.duplicateScanAttempts,
    byCategory,
    byGate,
    byScanner,
    lastScanAt: scanLogs[0]?.timestamp ?? null,
    version: 1,
    reconciledAt: nowIso,
    updatedAt: nowIso,
  };

  if (firestoreReadSucceeded && shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await db
        .collection(TICKETING_COLLECTIONS.MONITORING_STATS)
        .doc(eventId)
        .set(statsDoc);
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        activateQuotaFallback(err);
      }
    }
  }

  const scannedTickets = tickets
    .filter((t) => t.ticketStatus === 'used')
    .sort((a, b) => (b.checkedInAt || '').localeCompare(a.checkedInAt || ''))
    .map(toPublicTicketRecord);

  return {
    statsDoc,
    stats,
    recentLogs: scanLogs.slice(0, 150),
    scanners,
    scannedTickets,
  };
}

/**
 * Low-read live monitoring snapshot:
 * Reads 1 `monitoringStats/{eventId}` summary doc + latest 150 `scanLogs` (single-field auto-index)
 * + checked-in tickets (`ticketStatus == 'used'`) + event `scanners` instead of downloading all un-scanned tickets.
 */
export async function getGateMonitoringSnapshot(
  eventId: string = DEFAULT_CONCERT_EVENT_ID
): Promise<{
  stats: GateMonitoringStats;
  recentLogs: ScanLogDocument[];
  scanners: ScannerDocument[];
  scannedTickets: PublicTicketRecord[];
  reconciledAt?: string;
}> {
  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const statsSnap = await db
        .collection(TICKETING_COLLECTIONS.MONITORING_STATS)
        .doc(eventId)
        .get();

      if (!statsSnap.exists) {
        const bootstrapped = await reconcileGateMonitoringStats(eventId);
        return {
          stats: bootstrapped.stats,
          recentLogs: bootstrapped.recentLogs,
          scanners: bootstrapped.scanners,
          scannedTickets: bootstrapped.scannedTickets,
          reconciledAt: bootstrapped.statsDoc.reconciledAt,
        };
      }

      const statsDoc = statsSnap.data() as MonitoringStatsDocument;

      const [logsSnap, usedTicketsSnap, scannersSnap] = await Promise.all([
        db
          .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
          .orderBy('timestamp', 'desc')
          .limit(150)
          .get(),
        db
          .collection(TICKETING_COLLECTIONS.TICKETS)
          .where('ticketStatus', '==', 'used')
          .get(),
        db
          .collection(TICKETING_COLLECTIONS.SCANNERS)
          .where('eventId', '==', eventId)
          .get(),
      ]);

      const store = getMemoryStore();
      const recentLogs = logsSnap.docs
        .map((d) => d.data() as ScanLogDocument)
        .filter((l) => l.eventId === eventId)
        .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
        .slice(0, 150);

      const scanners = scannersSnap.docs
        .map((d) => {
          const s = d.data() as ScannerDocument;
          return { ...s, duplicateScans: s.duplicateScans ?? 0 };
        })
        .filter((s) => !store.deletedScannerIds.has(s.scannerId))
        .sort((a, b) => a.assignedGateId.localeCompare(b.assignedGateId));

      const scannedTickets = usedTicketsSnap.docs
        .map((d) => d.data() as TicketDocument)
        .filter((t) => t.eventId === eventId)
        .sort((a, b) =>
          (b.checkedInAt || '').localeCompare(a.checkedInAt || '')
        )
        .map(toPublicTicketRecord);

      return {
        stats: monitoringDocToGateStats(statsDoc, scanners, recentLogs),
        recentLogs,
        scanners,
        scannedTickets,
        reconciledAt: statsDoc.reconciledAt,
      };
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  const tickets = Array.from(store.tickets.values())
    .filter((t) => t.eventId === eventId)
    .map((t) => ({ ...t }));
  const scanLogs = Array.from(store.scanLogs.values())
    .filter((l) => l.eventId === eventId)
    .map((l) => ({ ...l }))
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
  const scanners = Array.from(store.scanners.values())
    .filter(
      (s) => !store.deletedScannerIds.has(s.scannerId) && s.eventId === eventId
    )
    .map((s) => ({ ...s, duplicateScans: s.duplicateScans ?? 0 }))
    .sort((a, b) => a.assignedGateId.localeCompare(b.assignedGateId));
  const scannedTickets = tickets
    .filter((t) => t.ticketStatus === 'used')
    .sort((a, b) => (b.checkedInAt || '').localeCompare(a.checkedInAt || ''))
    .map(toPublicTicketRecord);

  return {
    stats: computeMonitoringStats({ tickets, scanLogs, scanners }),
    recentLogs: scanLogs.slice(0, 150),
    scanners,
    scannedTickets,
  };
}

/**
 * Looks up a specific ticket (by exact Ticket ID, Booking ID, or Batch ID)
 * alongside its scan audit history for admin Gate Control troubleshooting.
 */
export async function lookupEventTickets(params: {
  eventId?: string;
  query: string;
}): Promise<{
  tickets: PublicTicketRecord[];
  scanLogs: ScanLogDocument[];
}> {
  const cleanQuery = params.query.trim();
  if (!cleanQuery) return { tickets: [], scanLogs: [] };
  const upper = cleanQuery.toUpperCase();
  const eventId = params.eventId?.trim();

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const matchedTickets: TicketDocument[] = [];

      // 1. Direct O(1) lookup by Ticket ID
      if (/^TKT-/i.test(upper)) {
        const snap = await db
          .collection(TICKETING_COLLECTIONS.TICKETS)
          .doc(upper)
          .get();
        if (snap.exists) {
          const t = snap.data() as TicketDocument;
          if (!eventId || t.eventId === eventId) matchedTickets.push(t);
        }
      } else if (/^BATCH-/i.test(upper)) {
        const snap = await db
          .collection(TICKETING_COLLECTIONS.TICKETS)
          .where('batchId', '==', upper)
          .limit(25)
          .get();
        for (const d of snap.docs) {
          const t = d.data() as TicketDocument;
          if (!eventId || t.eventId === eventId) matchedTickets.push(t);
        }
      } else if (/^JMM-/i.test(upper)) {
        const snap = await db
          .collection(TICKETING_COLLECTIONS.TICKETS)
          .where('bookingId', '==', upper)
          .limit(25)
          .get();
        for (const d of snap.docs) {
          const t = d.data() as TicketDocument;
          if (!eventId || t.eventId === eventId) matchedTickets.push(t);
        }
      } else {
        // Try exact doc ID fallback first
        const exact = await db
          .collection(TICKETING_COLLECTIONS.TICKETS)
          .doc(cleanQuery)
          .get();
        if (exact.exists) {
          const t = exact.data() as TicketDocument;
          if (!eventId || t.eventId === eventId) matchedTickets.push(t);
        }
      }

      const logs: ScanLogDocument[] = [];
      if (matchedTickets.length > 0 && matchedTickets.length <= 5) {
        const logSnaps = await Promise.all(
          matchedTickets.map((t) =>
            db
              .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
              .where('ticketId', '==', t.ticketId)
              .get()
          )
        );
        for (const s of logSnaps) {
          for (const d of s.docs) logs.push(d.data() as ScanLogDocument);
        }
      }

      return {
        tickets: matchedTickets
          .sort((a, b) => (a.guestNumber || 1) - (b.guestNumber || 1))
          .map(toPublicTicketRecord),
        scanLogs: logs.sort((a, b) =>
          (b.timestamp || '').localeCompare(a.timestamp || '')
        ),
      };
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  const qLower = cleanQuery.toLowerCase();
  const matchedTickets = Array.from(store.tickets.values())
    .filter(
      (t) =>
        (!eventId || t.eventId === eventId) &&
        (t.ticketId.toLowerCase().includes(qLower) ||
          t.bookingId.toLowerCase().includes(qLower) ||
          (t.batchId || '').toLowerCase().includes(qLower) ||
          t.guestName.toLowerCase().includes(qLower))
    )
    .slice(0, 25);

  const ticketIdSet = new Set(matchedTickets.map((t) => t.ticketId));
  const scanLogs = Array.from(store.scanLogs.values())
    .filter((l) => l.ticketId && ticketIdSet.has(l.ticketId))
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));

  return {
    tickets: matchedTickets.map(toPublicTicketRecord),
    scanLogs,
  };
}

/**
 * Lightweight booking count summary for AdminSidebar badge (avoids reading all tickets/payments on every navigation).
 */
export async function getAdminBookingCounts(
  eventId: string = DEFAULT_CONCERT_EVENT_ID
): Promise<{
  total: number;
  submitted: number;
  confirmed: number;
  pending: number;
}> {
  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.BOOKINGS)
        .where('eventId', '==', eventId)
        .get();
      let submitted = 0;
      let confirmed = 0;
      let pending = 0;
      for (const doc of snap.docs) {
        const b = doc.data() as BookingDocument;
        if (b.bookingStatus === 'submitted') submitted += 1;
        else if (b.paymentStatus === 'completed') confirmed += 1;
        else if (b.bookingStatus === 'pending') pending += 1;
      }
      return {
        total: snap.size,
        submitted,
        confirmed,
        pending,
      };
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  const list = Array.from(store.bookings.values()).filter(
    (b) => b.eventId === eventId
  );
  return {
    total: list.length,
    submitted: list.filter((b) => b.bookingStatus === 'submitted').length,
    confirmed: list.filter((b) => b.paymentStatus === 'completed').length,
    pending: list.filter((b) => b.bookingStatus === 'pending').length,
  };
}

export async function getAdminTicketingOverview(
  eventId: string = DEFAULT_CONCERT_EVENT_ID
): Promise<{
  event: ConcertEventDocument;
  ticketTypes: TicketTypeDocument[];
  bookings: PublicBookingSummary[];
  ticketsByBooking: Record<string, PublicTicketRecord[]>;
  payments: PaymentDocument[];
  gatewayConfig: ManualQrPaymentConfig;
  metrics: {
    totalVerifiedRevenue: number;
    pendingVerificationRevenue: number;
    totalTicketsSold: number;
    submittedAwaitingVerificationCount: number;
    availableTickets: number;
    confirmedBookingsCount: number;
    pendingBookingsCount: number;
  };
}> {
  await releaseExpiredBookings();

  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const [
      eventSnap,
      ticketTypesSnap,
      bookingsSnap,
      ticketsSnap,
      paymentsSnap,
      gwSnap,
    ] = await Promise.all([
      db.collection(TICKETING_COLLECTIONS.EVENTS).doc(eventId).get(),
      db
        .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
        .where('eventId', '==', eventId)
        .get(),
      db
        .collection(TICKETING_COLLECTIONS.BOOKINGS)
        .where('eventId', '==', eventId)
        .get(),
      db
        .collection(TICKETING_COLLECTIONS.TICKETS)
        .where('eventId', '==', eventId)
        .get(),
      db
        .collection(TICKETING_COLLECTIONS.PAYMENTS)
        .where('eventId', '==', eventId)
        .get(),
      db
        .collection(TICKETING_COLLECTIONS.GATEWAY_SETTINGS)
        .doc('default')
        .get(),
    ]);

    const event = mapRawToConcertEvent(
      eventSnap.data() as Record<string, unknown> | undefined
    );
    const ticketTypes = ticketTypesSnap.docs.map(
      (d) => d.data() as TicketTypeDocument
    );
    const bookings = bookingsSnap.docs
      .map((d) => toPublicBookingSummary(d.data() as BookingDocument))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const ticketsByBooking: Record<string, PublicTicketRecord[]> = {};
    for (const d of ticketsSnap.docs) {
      const t = d.data() as TicketDocument;
      if (!ticketsByBooking[t.bookingId]) {
        ticketsByBooking[t.bookingId] = [];
      }
      ticketsByBooking[t.bookingId].push(toPublicTicketRecord(t));
    }
    for (const list of Object.values(ticketsByBooking)) {
      list.sort((a, b) => (a.guestNumber || 1) - (b.guestNumber || 1));
    }

    const payments = paymentsSnap.docs
      .map((d) => d.data() as PaymentDocument)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const gatewayConfig = gwSnap.exists
      ? {
          ...DEFAULT_MANUAL_QR_CONFIG,
          ...(gwSnap.data() as Partial<ManualQrPaymentConfig>),
        }
      : { ...DEFAULT_MANUAL_QR_CONFIG };

    const confirmed = bookings.filter((b) => b.paymentStatus === 'completed');
    const submitted = bookings.filter((b) => b.bookingStatus === 'submitted');
    const pending = bookings.filter((b) => b.bookingStatus === 'pending');

    return {
      event,
      ticketTypes,
      bookings,
      ticketsByBooking,
      payments,
      gatewayConfig,
      metrics: {
        totalVerifiedRevenue: confirmed.reduce(
          (sum, b) => sum + b.totalAmount,
          0
        ),
        pendingVerificationRevenue: submitted.reduce(
          (sum, b) => sum + b.totalAmount,
          0
        ),
        totalTicketsSold: confirmed.reduce((sum, b) => sum + b.quantity, 0),
        submittedAwaitingVerificationCount: submitted.length,
        availableTickets: ticketTypes.reduce(
          (sum, t) => sum + t.availableQuantity,
          0
        ),
        confirmedBookingsCount: confirmed.length,
        pendingBookingsCount: pending.length,
      },
    };
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  const event = store.events.get(eventId) || { ...SEEDED_CONCERT_EVENT };
  const ticketTypes = Array.from(store.ticketTypes.values()).filter(
    (t) => t.eventId === eventId
  );
  const bookings = Array.from(store.bookings.values())
    .filter((b) => b.eventId === eventId)
    .map(toPublicBookingSummary)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const ticketsByBooking: Record<string, PublicTicketRecord[]> = {};
  for (const t of store.tickets.values()) {
    if (t.eventId === eventId) {
      if (!ticketsByBooking[t.bookingId]) ticketsByBooking[t.bookingId] = [];
      ticketsByBooking[t.bookingId].push(toPublicTicketRecord(t));
    }
  }
  for (const list of Object.values(ticketsByBooking)) {
    list.sort((a, b) => (a.guestNumber || 1) - (b.guestNumber || 1));
  }
  const payments = Array.from(store.payments.values())
    .filter((p) => p.eventId === eventId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const confirmed = bookings.filter((b) => b.paymentStatus === 'completed');
  const submitted = bookings.filter((b) => b.bookingStatus === 'submitted');
  const pending = bookings.filter((b) => b.bookingStatus === 'pending');

  return {
    event: { ...event },
    ticketTypes: ticketTypes.map((t) => ({ ...t })),
    bookings,
    ticketsByBooking,
    payments: payments.map((p) => ({ ...p })),
    gatewayConfig: { ...store.gatewayConfig },
    metrics: {
      totalVerifiedRevenue: confirmed.reduce(
        (sum, b) => sum + b.totalAmount,
        0
      ),
      pendingVerificationRevenue: submitted.reduce(
        (sum, b) => sum + b.totalAmount,
        0
      ),
      totalTicketsSold: confirmed.reduce((sum, b) => sum + b.quantity, 0),
      submittedAwaitingVerificationCount: submitted.length,
      availableTickets: ticketTypes.reduce(
        (sum, t) => sum + t.availableQuantity,
        0
      ),
      confirmedBookingsCount: confirmed.length,
      pendingBookingsCount: pending.length,
    },
  };
}

export async function updateAdminTicketingConfig(params: {
  eventId: string;
  eventUpdates?: Partial<ConcertEventDocument>;
  ticketTypeId?: string;
  originalPrice?: number;
  discountAmount?: number;
  availableQuantity?: number;
  maxPerOrder?: number;
  ticketStatus?: TicketTypeDocument['status'];
  gatewayUpdates?: Partial<ManualQrPaymentConfig>;
}): Promise<{
  event: ConcertEventDocument;
  ticketType: TicketTypeDocument;
  gatewayConfig: ManualQrPaymentConfig;
}> {
  const nowIso = new Date().toISOString();
  const targetTicketId =
    params.ticketTypeId || DEFAULT_GENERAL_TICKET_TYPE_ID;

  if (shouldUseFirestorePrimary()) {
    try {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const eventRef = db
      .collection(TICKETING_COLLECTIONS.EVENTS)
      .doc(params.eventId);
    const ticketRef = db
      .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
      .doc(targetTicketId);
    const gwRef = db
      .collection(TICKETING_COLLECTIONS.GATEWAY_SETTINGS)
      .doc('default');

    return db.runTransaction(async (tx) => {
      const [eventSnap, ticketSnap, gwSnap] = await Promise.all([
        tx.get(eventRef),
        tx.get(ticketRef),
        tx.get(gwRef),
      ]);

      const currentEvent = mapRawToConcertEvent(
        eventSnap.data() as Record<string, unknown> | undefined
      );
      const nextEvent: ConcertEventDocument = {
        ...currentEvent,
        ...(params.eventUpdates || {}),
        eventId: params.eventId,
        updatedAt: nowIso,
      };

      const currentTicket = ticketSnap.exists
        ? (ticketSnap.data() as TicketTypeDocument)
        : { ...SEEDED_GENERAL_TICKET_TYPE, eventId: params.eventId };

      const nextOriginal =
        params.originalPrice ?? currentTicket.originalPrice;
      const nextDiscount = Math.min(
        nextOriginal,
        params.discountAmount ?? currentTicket.discountAmount
      );
      const nextAvailable =
        params.availableQuantity ?? currentTicket.availableQuantity;

      const nextTicket: TicketTypeDocument = {
        ...currentTicket,
        originalPrice: nextOriginal,
        discountAmount: nextDiscount,
        finalPrice: nextOriginal - nextDiscount,
        availableQuantity: nextAvailable,
        maxPerOrder:
          params.maxPerOrder ??
          currentTicket.maxPerOrder ??
          MAX_TICKETS_PER_BOOKING,
        status:
          params.ticketStatus ??
          (nextAvailable > 0 ? 'active' : 'sold_out'),
        updatedAt: nowIso,
      };

      const currentGw = gwSnap.exists
        ? {
            ...DEFAULT_MANUAL_QR_CONFIG,
            ...(gwSnap.data() as Partial<ManualQrPaymentConfig>),
          }
        : { ...DEFAULT_MANUAL_QR_CONFIG };
      const nextGw: ManualQrPaymentConfig = {
        ...currentGw,
        ...(params.gatewayUpdates || {}),
        updatedAt: nowIso,
      };

      tx.set(eventRef, toFirestoreEventPayload(nextEvent), { merge: true });
      tx.set(ticketRef, nextTicket, { merge: true });
      tx.set(gwRef, nextGw, { merge: true });

      return {
        event: nextEvent,
        ticketType: nextTicket,
        gatewayConfig: nextGw,
      };
    });
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const currentEvent =
      store.events.get(params.eventId) || { ...SEEDED_CONCERT_EVENT };
    const nextEvent: ConcertEventDocument = {
      ...currentEvent,
      ...(params.eventUpdates || {}),
      eventId: params.eventId,
      updatedAt: nowIso,
    };
    store.events.set(params.eventId, nextEvent);

    const currentTicket =
      store.ticketTypes.get(targetTicketId) || {
        ...SEEDED_GENERAL_TICKET_TYPE,
        eventId: params.eventId,
      };
    const nextOriginal = params.originalPrice ?? currentTicket.originalPrice;
    const nextDiscount = Math.min(
      nextOriginal,
      params.discountAmount ?? currentTicket.discountAmount
    );
    const nextAvailable =
      params.availableQuantity ?? currentTicket.availableQuantity;

    const nextTicket: TicketTypeDocument = {
      ...currentTicket,
      originalPrice: nextOriginal,
      discountAmount: nextDiscount,
      finalPrice: nextOriginal - nextDiscount,
      availableQuantity: nextAvailable,
      maxPerOrder:
        params.maxPerOrder ??
        currentTicket.maxPerOrder ??
        MAX_TICKETS_PER_BOOKING,
      status:
        params.ticketStatus ?? (nextAvailable > 0 ? 'active' : 'sold_out'),
      updatedAt: nowIso,
    };
    store.ticketTypes.set(targetTicketId, nextTicket);

    store.gatewayConfig = {
      ...store.gatewayConfig,
      ...(params.gatewayUpdates || {}),
      updatedAt: nowIso,
    };

    return {
      event: { ...nextEvent },
      ticketType: { ...nextTicket },
      gatewayConfig: { ...store.gatewayConfig },
    };
  });
}

function buildCategoryCodePrefix(category: string): string {
  const upper = category.trim().toUpperCase();
  if (upper.includes('VVIP')) return 'VVIP';
  if (upper.includes('VIP')) return 'VIP';
  if (upper.includes('PREMIUM')) return 'PRM';
  if (upper.includes('TABLE')) return 'TBL';
  if (upper.includes('GENERAL')) return 'GEN';
  const alpha = upper.replace(/[^A-Z0-9]/g, '').slice(0, 3);
  return alpha.length >= 2 ? alpha : 'GST';
}

/**
 * Generates an arbitrary batch of individual guest QR passes across one or more categories
 * (e.g., 48 VIP LOUNGE + 240 TABLE ACCESS + 8 PREMIUM LOUNGE + 1,304 GENERAL = 1,600 passes),
 * persisting them in Firestore using <= 400-write chunks so gate scanners can verify them live.
 */
export async function generateBulkGuestQrBatch(
  params: CreateQrBatchRequest & { createdByEmail: string }
): Promise<{
  batch: QrBatchDocument;
  tickets: TicketDocument[];
  issuedWithTokens: IssuedTicketWithToken[];
}> {
  const eventId = params.eventId?.trim() || DEFAULT_CONCERT_EVENT_ID;
  const pageData = await getConcertBookingPageData(eventId);
  const event = pageData.event;
  const nowIso = new Date().toISOString();
  const shortHex = crypto.randomBytes(3).toString('hex').toUpperCase();
  const batchId = `BATCH-${shortHex}`;

  const totalQuantity = params.categories.reduce(
    (sum, item) => sum + item.quantity,
    0
  );

  const categorySummaries: QrBatchCategorySummary[] = [];
  const tickets: TicketDocument[] = [];
  const issuedWithTokens: IssuedTicketWithToken[] = [];

  let globalGuestSeq = 0;

  for (const catInput of params.categories) {
    const baseCategory = catInput.category.trim();
    const tableNumber = (catInput.tableNumber || '').trim().toUpperCase();
    // Each VVIP table is its own category key (e.g. "VVIP TABLE N-1") so stats,
    // exports and duplicate checks stay per-table without schema changes elsewhere.
    const cleanCategory =
      tableNumber && !baseCategory.toUpperCase().endsWith(tableNumber)
        ? `${baseCategory} ${tableNumber}`
        : baseCategory;
    const codePrefix = tableNumber
      ? `${buildCategoryCodePrefix(baseCategory)}-${tableNumber.replace('-', '')}`
      : buildCategoryCodePrefix(cleanCategory);
    const guestPrefix = catInput.guestPrefix?.trim() || cleanCategory;
    const namedList = (catInput.guestNames ?? []).map((n) =>
      n.replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, 80)
    );

    categorySummaries.push({
      category: cleanCategory,
      quantity: catInput.quantity,
      guestPrefix,
      codePrefix,
      ...(tableNumber ? { tableNumber } : {}),
      namedCount: namedList.filter(Boolean).length,
    });

    for (let idx = 1; idx <= catInput.quantity; idx += 1) {
      globalGuestSeq += 1;
      const ticketSuffix = crypto.randomBytes(2).toString('hex').toUpperCase();
      const ticketId = `TKT-${codePrefix}-${shortHex}-${String(idx).padStart(4, '0')}-${ticketSuffix}`;
      const rawToken = generateCryptographicQrToken();
      const qrTokenHash = hashQrToken(rawToken);
      const qrTokenEncrypted = encryptQrTokenForStorage(rawToken);
      const customGuestName = namedList[idx - 1] || '';
      const guestName =
        customGuestName || `${guestPrefix} #${String(idx).padStart(4, '0')}`;

      const ticketDoc: TicketDocument = {
        ticketId,
        bookingId: batchId,
        batchId,
        eventId: event.eventId,
        eventName: event.eventName,
        artistName: event.artistName,
        venue: event.venue,
        eventDateDisplay: event.eventDateDisplay,
        eventTime: event.eventTime,
        customerName: params.label.trim(),
        mobileNumber: 'BATCH-ISSUED',
        email: params.createdByEmail,
        guestNumber: globalGuestSeq,
        categorySequence: idx,
        totalGuestsInBooking: totalQuantity,
        guestName,
        ticketCategory: cleanCategory,
        ...(tableNumber ? { tableNumber } : {}),
        ...(customGuestName ? { customGuestName } : {}),
        unitPrice: 0,
        amountPaid: 0,
        currency: 'NPR',
        transactionId: batchId,
        qrTokenHash,
        qrTokenEncrypted,
        qrVersion: 2,
        ticketStatus: 'valid',
        checkedInAt: null,
        checkedInBy: null,
        checkedInByName: null,
        gateId: null,
        gateName: null,
        cancelledAt: null,
        emailSentAt: null,
        generatedAt: nowIso,
      };

      tickets.push(ticketDoc);
      issuedWithTokens.push({ ticket: ticketDoc, rawToken });
    }
  }

  const batchDoc: QrBatchDocument = {
    batchId,
    eventId: event.eventId,
    eventName: event.eventName,
    label: params.label.trim(),
    ...(params.notes?.trim() ? { notes: params.notes.trim() } : {}),
    ticketDesign: params.ticketDesign ?? 'mobile_pass',
    categories: categorySummaries,
    totalQuantity,
    createdByEmail: params.createdByEmail,
    status: 'active',
    scanStats: buildBatchScanStatsFromCategories(categorySummaries),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const CHUNK_SIZE = 400;

      for (let i = 0; i < tickets.length; i += CHUNK_SIZE) {
        const slice = tickets.slice(i, i + CHUNK_SIZE);
        const writeBatch = db.batch();
        for (const ticket of slice) {
          writeBatch.set(
            db.collection(TICKETING_COLLECTIONS.TICKETS).doc(ticket.ticketId),
            ticket
          );
        }
        await writeBatch.commit();
      }

      await db
        .collection(TICKETING_COLLECTIONS.QR_BATCHES)
        .doc(batchId)
        .set(batchDoc);

      await bumpMonitoringStatsIfBootstrapped(event.eventId, (doc) =>
        applyIssuedTicketsToMonitoringDoc(doc, tickets, nowIso)
      );

      return { batch: batchDoc, tickets, issuedWithTokens };
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    for (const ticket of tickets) {
      store.tickets.set(ticket.ticketId, ticket);
    }
    store.qrBatches.set(batchId, batchDoc);
    return { batch: batchDoc, tickets, issuedWithTokens };
  });
}

export async function listQrBatches(
  eventId?: string
): Promise<QrBatchDocument[]> {
  const localBatches = Array.from(getMemoryStore().qrBatches.values()).filter(
    (b) => (!eventId ? true : b.eventId === eventId)
  );

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const baseQuery = eventId
        ? db
            .collection(TICKETING_COLLECTIONS.QR_BATCHES)
            .where('eventId', '==', eventId)
        : db.collection(TICKETING_COLLECTIONS.QR_BATCHES);

      const snap = await baseQuery.get();
      const combined = new Map<string, QrBatchDocument>();
      for (const b of localBatches) combined.set(b.batchId, b);
      for (const d of snap.docs) {
        const doc = d.data() as QrBatchDocument;
        combined.set(doc.batchId, doc);
      }
      return Array.from(combined.values()).sort((a, b) =>
        (b.createdAt || '').localeCompare(a.createdAt || '')
      );
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return localBatches.sort((a, b) =>
    (b.createdAt || '').localeCompare(a.createdAt || '')
  );
}

function computeScanStatsFromBatchTickets(
  tickets: TicketDocument[],
  fallbackBatch: QrBatchDocument
): QrBatchScanStats {
  if (tickets.length === 0) {
    return {
      scannedCount: 0,
      validCount: fallbackBatch.status === 'cancelled' ? 0 : fallbackBatch.totalQuantity,
      cancelledCount:
        fallbackBatch.status === 'cancelled' ? fallbackBatch.totalQuantity : 0,
      byCategory: {},
    };
  }
  const entry: QrBatchScanStats = {
    scannedCount: 0,
    validCount: 0,
    cancelledCount: 0,
    byCategory: {},
  };
  for (const t of tickets) {
    const catKey = t.ticketCategory || 'GENERAL';
    const catStats = entry.byCategory[catKey] ?? {
      scannedCount: 0,
      validCount: 0,
      cancelledCount: 0,
    };
    if (t.ticketStatus === 'used') {
      entry.scannedCount += 1;
      catStats.scannedCount += 1;
    } else if (t.ticketStatus === 'cancelled') {
      entry.cancelledCount += 1;
      catStats.cancelledCount += 1;
    } else {
      entry.validCount += 1;
      catStats.validCount += 1;
    }
    entry.byCategory[catKey] = catStats;
  }
  return entry;
}

/**
 * Loads QR batches with scan stats without scanning the entire `tickets` collection.
 * Batches created or backfilled with embedded `scanStats` return immediately in O(batches) reads;
 * only legacy batches missing `scanStats` are queried once and persisted back to Firestore.
 */
export async function listQrBatchesWithStats(
  eventId?: string
): Promise<QrBatchDocument[]> {
  const batches = await listQrBatches(eventId);
  if (batches.length === 0) return [];

  const needsBackfill = batches.filter(
    (b) =>
      !b.scanStats ||
      !b.scanStats.byCategory ||
      Object.keys(b.scanStats.byCategory).length === 0 ||
      typeof b.scanStats.validCount !== 'number' ||
      b.scanStats.validCount < 0
  );

  if (needsBackfill.length === 0) {
    return batches;
  }

  const backfilledStats = new Map<string, QrBatchScanStats>();

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      await Promise.all(
        needsBackfill.map(async (batch) => {
          const snap = await db
            .collection(TICKETING_COLLECTIONS.TICKETS)
            .where('batchId', '==', batch.batchId)
            .get();
          const tickets = snap.docs.map((d) => d.data() as TicketDocument);
          const computed = computeScanStatsFromBatchTickets(tickets, batch);
          backfilledStats.set(batch.batchId, computed);
          if (!snap.empty) {
            await db
              .collection(TICKETING_COLLECTIONS.QR_BATCHES)
              .doc(batch.batchId)
              .set({ scanStats: computed }, { merge: true })
              .catch(() => {});
          }
        })
      );
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  for (const batch of needsBackfill) {
    if (backfilledStats.has(batch.batchId)) continue;
    const memTickets = Array.from(store.tickets.values()).filter(
      (t) => t.batchId === batch.batchId
    );
    backfilledStats.set(
      batch.batchId,
      computeScanStatsFromBatchTickets(memTickets, batch)
    );
  }

  return batches.map((b) => ({
    ...b,
    scanStats: backfilledStats.get(b.batchId) ?? b.scanStats,
  }));
}

export async function getQrBatchById(
  batchId: string
): Promise<QrBatchDocument | null> {
  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.QR_BATCHES)
        .doc(batchId)
        .get();
      if (snap.exists) {
        return snap.data() as QrBatchDocument;
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return getMemoryStore().qrBatches.get(batchId) ?? null;
}

export async function getQrBatchTickets(
  batchId: string,
  category?: string
): Promise<TicketDocument[]> {
  const cleanCategory = category?.trim();

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db
        .collection(TICKETING_COLLECTIONS.TICKETS)
        .where('batchId', '==', batchId)
        .get();
      if (!snap.empty) {
        return snap.docs
          .map((d) => d.data() as TicketDocument)
          .filter((t) =>
            !cleanCategory ? true : t.ticketCategory === cleanCategory
          )
          .sort((a, b) => (a.guestNumber || 1) - (b.guestNumber || 1));
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const store = getMemoryStore();
  return Array.from(store.tickets.values())
    .filter(
      (t) =>
        t.batchId === batchId &&
        (!cleanCategory ? true : t.ticketCategory === cleanCategory)
    )
    .sort((a, b) => (a.guestNumber || 1) - (b.guestNumber || 1));
}

function summarizeRemovedLogsByScanner(
  removedLogs: ScanLogDocument[]
): Map<
  string,
  { total: number; success: number; duplicate: number; rejected: number }
> {
  const byScanner = new Map<
    string,
    { total: number; success: number; duplicate: number; rejected: number }
  >();
  for (const log of removedLogs) {
    if (!log.scannerId) continue;
    const cur = byScanner.get(log.scannerId) ?? {
      total: 0,
      success: 0,
      duplicate: 0,
      rejected: 0,
    };
    cur.total += 1;
    if (log.scanResult === 'SUCCESS') cur.success += 1;
    else if (log.scanResult === 'ALREADY_USED') cur.duplicate += 1;
    else cur.rejected += 1;
    byScanner.set(log.scannerId, cur);
  }
  return byScanner;
}

function decrementScannerCountersInMemory(
  store: ReturnType<typeof getMemoryStore>,
  removedLogs: ScanLogDocument[],
  nowIso: string
): void {
  const deltas = summarizeRemovedLogsByScanner(removedLogs);
  for (const [scannerId, d] of deltas.entries()) {
    const scanner = store.scanners.get(scannerId);
    if (!scanner) continue;
    const nextTotal = Math.max(0, (scanner.totalScans || 0) - d.total);
    scanner.totalScans = nextTotal;
    scanner.successfulEntries = Math.max(
      0,
      (scanner.successfulEntries || 0) - d.success
    );
    scanner.duplicateScans = Math.max(
      0,
      (scanner.duplicateScans || 0) - d.duplicate
    );
    scanner.rejectedScans = Math.max(
      0,
      (scanner.rejectedScans || 0) - d.rejected
    );
    if (nextTotal === 0) {
      scanner.lastScanAt = null;
    }
    scanner.updatedAt = nowIso;
    store.scanners.set(scannerId, scanner);
  }
}

async function purgeBatchScanLogsInFirestore(
  db: ReturnType<typeof getTicketingFirestore>,
  batchId: string,
  nowIso: string
): Promise<ScanLogDocument[]> {
  const logsSnap = await db
    .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
    .where('bookingId', '==', batchId)
    .get();
  if (logsSnap.empty) return [];

  const removedLogs = logsSnap.docs.map((d) => d.data() as ScanLogDocument);
  const CHUNK_SIZE = 400;
  for (let i = 0; i < logsSnap.docs.length; i += CHUNK_SIZE) {
    const slice = logsSnap.docs.slice(i, i + CHUNK_SIZE);
    const writeBatch = db.batch();
    for (const doc of slice) {
      writeBatch.delete(doc.ref);
    }
    await writeBatch.commit();
  }

  // Roll back scanner account counters so scanner totals stay consistent
  const deltas = summarizeRemovedLogsByScanner(removedLogs);
  for (const [scannerId, d] of deltas.entries()) {
    try {
      const scannerRef = db
        .collection(TICKETING_COLLECTIONS.SCANNERS)
        .doc(scannerId);
      const scannerSnap = await scannerRef.get();
      if (!scannerSnap.exists) continue;
      const cur = scannerSnap.data() as ScannerDocument;
      const nextTotal = Math.max(0, (cur.totalScans || 0) - d.total);
      await scannerRef.update({
        totalScans: nextTotal,
        successfulEntries: Math.max(
          0,
          (cur.successfulEntries || 0) - d.success
        ),
        duplicateScans: Math.max(0, (cur.duplicateScans || 0) - d.duplicate),
        rejectedScans: Math.max(0, (cur.rejectedScans || 0) - d.rejected),
        ...(nextTotal === 0 ? { lastScanAt: null } : {}),
        updatedAt: nowIso,
      });
    } catch (err) {
      if (isFirestoreQuotaError(err)) throw err;
    }
  }

  return removedLogs;
}

export async function cancelQrBatch(batchId: string): Promise<{
  batch: QrBatchDocument | null;
  cancelledCount: number;
  clearedScannedCount: number;
  removedScanLogsCount: number;
}> {
  const nowIso = new Date().toISOString();

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const batchRef = db
        .collection(TICKETING_COLLECTIONS.QR_BATCHES)
        .doc(batchId);
      const batchSnap = await batchRef.get();
      if (batchSnap.exists) {
        const existingBatch = batchSnap.data() as QrBatchDocument;
        const ticketsSnap = await db
          .collection(TICKETING_COLLECTIONS.TICKETS)
          .where('batchId', '==', batchId)
          .get();

        // Cancel BOTH valid AND already-scanned ('used') tickets and strip check-in records
        const docsToCancel = ticketsSnap.docs.filter((d) => {
          const status = (d.data() as TicketDocument).ticketStatus;
          return status === 'valid' || status === 'used';
        });
        const priorCancelledTickets = docsToCancel.map(
          (d) => d.data() as TicketDocument
        );
        const clearedScannedCount = priorCancelledTickets.filter(
          (t) => t.ticketStatus === 'used'
        ).length;
        const ticketIdSet = new Set(
          ticketsSnap.docs.map((d) => (d.data() as TicketDocument).ticketId)
        );

        const updatedTicketList: TicketDocument[] = ticketsSnap.docs.map((d) => {
          const t = d.data() as TicketDocument;
          if (t.ticketStatus === 'valid' || t.ticketStatus === 'used') {
            return {
              ...t,
              ticketStatus: 'cancelled',
              cancelledAt: nowIso,
              checkedInAt: null,
              checkedInBy: null,
              checkedInByName: null,
              gateId: null,
              gateName: null,
            };
          }
          return t;
        });

        const CHUNK_SIZE = 400;
        for (let i = 0; i < docsToCancel.length; i += CHUNK_SIZE) {
          const slice = docsToCancel.slice(i, i + CHUNK_SIZE);
          const writeBatch = db.batch();
          for (const doc of slice) {
            writeBatch.update(doc.ref, {
              ticketStatus: 'cancelled',
              cancelledAt: nowIso,
              checkedInAt: null,
              checkedInBy: null,
              checkedInByName: null,
              gateId: null,
              gateName: null,
            });
          }
          await writeBatch.commit();
        }

        // Purge all scan audit logs & roll back scanner counters for this batch
        const removedLogs = await purgeBatchScanLogsInFirestore(
          db,
          batchId,
          nowIso
        );

        const nextScanStats = computeScanStatsFromBatchTickets(
          updatedTicketList,
          { ...existingBatch, status: 'cancelled' }
        );
        const updatedBatch: QrBatchDocument = {
          ...existingBatch,
          status: 'cancelled',
          scanStats: nextScanStats,
          updatedAt: nowIso,
        };
        await batchRef.set(updatedBatch, { merge: true });

        if (priorCancelledTickets.length > 0 || removedLogs.length > 0) {
          await bumpMonitoringStatsIfBootstrapped(existingBatch.eventId, (doc) =>
            applyBatchCancelledToMonitoringDoc(
              doc,
              priorCancelledTickets,
              removedLogs,
              nowIso
            )
          );
        }

        // Keep local fallback store aligned if cached
        await withMemoryLock(() => {
          const mem = getMemoryStore();
          if (mem.qrBatches.has(batchId)) {
            mem.qrBatches.set(batchId, updatedBatch);
          }
          for (const t of updatedTicketList) {
            if (mem.tickets.has(t.ticketId)) mem.tickets.set(t.ticketId, t);
          }
          const memRemovedLogs: ScanLogDocument[] = [];
          for (const [scanId, log] of Array.from(mem.scanLogs.entries())) {
            if (
              log.bookingId === batchId ||
              (log.ticketId && ticketIdSet.has(log.ticketId))
            ) {
              mem.scanLogs.delete(scanId);
              memRemovedLogs.push(log);
            }
          }
          if (memRemovedLogs.length > 0) {
            decrementScannerCountersInMemory(mem, memRemovedLogs, nowIso);
          } else if (removedLogs.length > 0) {
            decrementScannerCountersInMemory(mem, removedLogs, nowIso);
          }
        });

        return {
          batch: updatedBatch,
          cancelledCount: docsToCancel.length,
          clearedScannedCount,
          removedScanLogsCount: removedLogs.length,
        };
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const batch = store.qrBatches.get(batchId);
    if (!batch) {
      return {
        batch: null,
        cancelledCount: 0,
        clearedScannedCount: 0,
        removedScanLogsCount: 0,
      };
    }

    let cancelledCount = 0;
    let clearedScannedCount = 0;
    const batchTickets: TicketDocument[] = [];
    const ticketIdSet = new Set<string>();

    for (const [id, ticket] of store.tickets.entries()) {
      if (ticket.batchId === batchId) {
        ticketIdSet.add(ticket.ticketId);
        if (ticket.ticketStatus === 'valid' || ticket.ticketStatus === 'used') {
          if (ticket.ticketStatus === 'used') clearedScannedCount += 1;
          const next: TicketDocument = {
            ...ticket,
            ticketStatus: 'cancelled',
            cancelledAt: nowIso,
            checkedInAt: null,
            checkedInBy: null,
            checkedInByName: null,
            gateId: null,
            gateName: null,
          };
          store.tickets.set(id, next);
          batchTickets.push(next);
          cancelledCount += 1;
        } else {
          batchTickets.push(ticket);
        }
      }
    }

    const removedLogs: ScanLogDocument[] = [];
    for (const [scanId, log] of Array.from(store.scanLogs.entries())) {
      if (
        log.bookingId === batchId ||
        (log.ticketId && ticketIdSet.has(log.ticketId))
      ) {
        store.scanLogs.delete(scanId);
        removedLogs.push(log);
      }
    }
    if (removedLogs.length > 0) {
      decrementScannerCountersInMemory(store, removedLogs, nowIso);
    }

    const updatedBatch: QrBatchDocument = {
      ...batch,
      status: 'cancelled',
      scanStats: computeScanStatsFromBatchTickets(batchTickets, {
        ...batch,
        status: 'cancelled',
      }),
      updatedAt: nowIso,
    };
    store.qrBatches.set(batchId, updatedBatch);
    persistMemoryStoreToDisk(store);
    return {
      batch: updatedBatch,
      cancelledCount,
      clearedScannedCount,
      removedScanLogsCount: removedLogs.length,
    };
  });
}

/**
 * Permanently deletes a cancelled QR batch, all of its generated tickets, and any
 * remaining scan audit logs + scanner counter contributions using chunked <= 400-doc writes.
 */
export async function deleteQrBatch(batchId: string): Promise<{
  deleted: boolean;
  deletedTicketsCount: number;
  removedScanLogsCount: number;
}> {
  const nowIso = new Date().toISOString();

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const batchRef = db
        .collection(TICKETING_COLLECTIONS.QR_BATCHES)
        .doc(batchId);
      const batchSnap = await batchRef.get();
      if (batchSnap.exists) {
        const batchDoc = batchSnap.data() as QrBatchDocument;
        if (batchDoc.status !== 'cancelled') {
          throw new TicketingError(
            'Cancel the batch before deleting it.',
            400,
            'BATCH_MUST_BE_CANCELLED'
          );
        }

        const ticketsSnap = await db
          .collection(TICKETING_COLLECTIONS.TICKETS)
          .where('batchId', '==', batchId)
          .get();
        const deletedTickets = ticketsSnap.docs.map(
          (d) => d.data() as TicketDocument
        );
        const ticketIdSet = new Set(deletedTickets.map((t) => t.ticketId));

        const CHUNK_SIZE = 400;
        for (let i = 0; i < ticketsSnap.docs.length; i += CHUNK_SIZE) {
          const slice = ticketsSnap.docs.slice(i, i + CHUNK_SIZE);
          const writeBatch = db.batch();
          for (const doc of slice) {
            writeBatch.delete(doc.ref);
          }
          await writeBatch.commit();
        }

        // Purge any remaining scan audit logs & roll back scanner counters
        const removedLogs = await purgeBatchScanLogsInFirestore(
          db,
          batchId,
          nowIso
        );

        await batchRef.delete();

        if (deletedTickets.length > 0 || removedLogs.length > 0) {
          await bumpMonitoringStatsIfBootstrapped(batchDoc.eventId, (doc) =>
            applyBatchDeletedToMonitoringDoc(
              doc,
              deletedTickets,
              removedLogs,
              nowIso
            )
          );
        }

        // Purge from local cache so deleted Firestore batches & scan logs can never ghost back
        await withMemoryLock(() => {
          const store = getMemoryStore();
          for (const [id, ticket] of Array.from(store.tickets.entries())) {
            if (ticket.batchId === batchId) store.tickets.delete(id);
          }
          const memRemovedLogs: ScanLogDocument[] = [];
          for (const [scanId, log] of Array.from(store.scanLogs.entries())) {
            if (
              log.bookingId === batchId ||
              (log.ticketId && ticketIdSet.has(log.ticketId))
            ) {
              store.scanLogs.delete(scanId);
              memRemovedLogs.push(log);
            }
          }
          if (memRemovedLogs.length > 0) {
            decrementScannerCountersInMemory(store, memRemovedLogs, nowIso);
          } else if (removedLogs.length > 0) {
            decrementScannerCountersInMemory(store, removedLogs, nowIso);
          }
          store.qrBatches.delete(batchId);
        });

        return {
          deleted: true,
          deletedTicketsCount: ticketsSnap.docs.length,
          removedScanLogsCount: removedLogs.length,
        };
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const batch = store.qrBatches.get(batchId);
    if (!batch) {
      return { deleted: false, deletedTicketsCount: 0, removedScanLogsCount: 0 };
    }
    if (batch.status !== 'cancelled') {
      throw new TicketingError(
        'Cancel the batch before deleting it.',
        400,
        'BATCH_MUST_BE_CANCELLED'
      );
    }

    let deletedTicketsCount = 0;
    const ticketIdSet = new Set<string>();
    for (const [id, ticket] of Array.from(store.tickets.entries())) {
      if (ticket.batchId === batchId) {
        ticketIdSet.add(ticket.ticketId);
        store.tickets.delete(id);
        deletedTicketsCount += 1;
      }
    }

    const removedLogs: ScanLogDocument[] = [];
    for (const [scanId, log] of Array.from(store.scanLogs.entries())) {
      if (
        log.bookingId === batchId ||
        (log.ticketId && ticketIdSet.has(log.ticketId))
      ) {
        store.scanLogs.delete(scanId);
        removedLogs.push(log);
      }
    }
    if (removedLogs.length > 0) {
      decrementScannerCountersInMemory(store, removedLogs, nowIso);
    }

    store.qrBatches.delete(batchId);
    persistMemoryStoreToDisk(store);

    return {
      deleted: true,
      deletedTicketsCount,
      removedScanLogsCount: removedLogs.length,
    };
  });
}
