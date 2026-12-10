import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  getTicketingAuth,
  getTicketingFirestore,
  isTicketingAdminConfigured,
} from '@/lib/firebaseAdmin';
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
  type InternalCreateBookingInput,
  type IssuedTicketWithToken,
  type ManualQrPaymentConfig,
  type PaymentDocument,
  type PreviousCheckInDetails,
  type PublicBookingSummary,
  type PublicTicketAvailability,
  type PublicTicketRecord,
  type QrBatchCategorySummary,
  type QrBatchDocument,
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
  const e = err as { code?: unknown; details?: unknown; message?: unknown };
  const text = `${String(e.details ?? '')} ${String(e.message ?? '')}`;
  return (
    e.code === 8 ||
    e.code === 'resource-exhausted' ||
    text.includes('RESOURCE_EXHAUSTED') ||
    text.includes('Quota exceeded')
  );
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

function shouldUseFirestorePrimary(): boolean {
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
  field?: 'mobileNumber' | 'email';

  constructor(
    message: string,
    statusCode = 400,
    code = 'TICKETING_ERROR',
    field?: 'mobileNumber' | 'email'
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
      return {
        booking: updatedBooking,
        payment: updatedPayment,
        ticket: tickets[0],
        tickets,
        issuedWithTokens,
        alreadyConfirmed: false,
      };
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
    return db.runTransaction(async (tx) => {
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
      const updated: TicketDocument = {
        ...ticket,
        ticketStatus: 'cancelled',
        cancelledAt: nowIso,
      };
      tx.set(ticketRef, updated);
      return updated;
    });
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
    ticket.ticketStatus = 'cancelled';
    ticket.cancelledAt = nowIso;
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

export async function createScannerAccount(params: {
  scannerName: string;
  email: string;
  password?: string;
  assignedGateId: string;
  assignedGateName: string;
  eventId?: string;
}): Promise<ScannerDocument> {
  const nowIso = new Date().toISOString();
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = params.scannerName.trim();
  const gateId = params.assignedGateId.trim().toUpperCase();
  const gateName = params.assignedGateName.trim();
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
    } catch {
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
        const scannerDoc: ScannerDocument = {
          scannerId,
          uid,
          email: cleanEmail,
          scannerName: cleanName,
          assignedGateId: gateId,
          assignedGateName: gateName,
          eventId,
          active: true,
          totalScans: 0,
          successfulEntries: 0,
          rejectedScans: 0,
          lastScanAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        await db
          .collection(TICKETING_COLLECTIONS.SCANNERS)
          .doc(scannerId)
          .set(scannerDoc);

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
      eventId,
      active: true,
      totalScans: existing?.totalScans ?? 0,
      successfulEntries: existing?.successfulEntries ?? 0,
      rejectedScans: existing?.rejectedScans ?? 0,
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
      lastScanAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.scanners.set(scannerId, scannerDoc);
    persistMemoryStoreToDisk(store);
    return { ...scannerDoc };
  });
}

export async function listScanners(): Promise<ScannerDocument[]> {
  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const snap = await db.collection(TICKETING_COLLECTIONS.SCANNERS).get();
      return snap.docs
        .map((d) => d.data() as ScannerDocument)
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
    .map((s) => ({ ...s }))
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
 * so Admin one-click scanner links never place raw Firebase customTokens into URLs or browser history.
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

  return {
    scanner,
    launchCode,
    expiresInSeconds: Math.floor(SCANNER_LAUNCH_TTL_MS / 1000),
  };
}

/**
 * Atomically consumes a single-use launch code and mints the Firebase customToken server-side.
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
  const consumed = await withMemoryLock(() => {
    const store = getMemoryStore();
    const record = store.scannerLaunchLinks.get(codeHash);
    if (!record) return null;
    store.scannerLaunchLinks.delete(codeHash);
    persistMemoryStoreToDisk(store);
    return record;
  });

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
  scannerName?: string;
  password?: string;
}): Promise<ScannerDocument | null> {
  const nowIso = new Date().toISOString();
  const existing = await getScannerById(params.scannerId);
  if (!existing) return null;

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
      authUpdates.displayName = params.scannerName.trim();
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

    if (params.active === false) {
      await auth.revokeRefreshTokens(existing.uid).catch(() => {});
    }
  }

  if (params.active === false) {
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
          ...(params.active !== undefined ? { active: params.active } : {}),
          ...(params.assignedGateId !== undefined
            ? { assignedGateId: params.assignedGateId.trim().toUpperCase() }
            : {}),
          ...(params.assignedGateName !== undefined
            ? { assignedGateName: params.assignedGateName.trim() }
            : {}),
          ...(params.scannerName !== undefined
            ? { scannerName: params.scannerName.trim() }
            : {}),
          updatedAt: nowIso,
        };
        await ref.set(updated, { merge: true });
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
      ...(params.active !== undefined ? { active: params.active } : {}),
      ...(params.assignedGateId !== undefined
        ? { assignedGateId: params.assignedGateId.trim().toUpperCase() }
        : {}),
      ...(params.assignedGateName !== undefined
        ? { assignedGateName: params.assignedGateName.trim() }
        : {}),
      ...(params.scannerName !== undefined
        ? { scannerName: params.scannerName.trim() }
        : {}),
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
    totalGuestsInBooking: number;
    guestName: string;
    ticketCategory: string;
    checkedInAt: string;
    gateId: string;
    gateName: string;
    scannerId: string;
    scannerName: string;
  };
  previousCheckIn?: PreviousCheckInDetails | null;
}

/**
 * Atomic QR Verification Engine (Section 3 & Section 5):
 * 1. Extracts & SHA-256 hashes the scanned QR token.
 * 2. Finds the corresponding individual guest ticket by `qrTokenHash`.
 * 3. Runs an atomic Firestore `runTransaction` re-checking `ticketStatus === 'valid'`.
 * 4. Marks ONLY that single ticket as `used` (`checkedInAt`, `checkedInBy`, `gateId`).
 * 5. Writes an audit log (`scanLogs/{scanId}`) for EVERY attempt (success, duplicate, cancelled, invalid).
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
    await recordScanAuditAndCounter(logDoc, false);
    return {
      valid: false,
      statusCode: 400,
      scanResult: 'INVALID',
      message: 'Invalid QR code format.',
      rejectionReason: logDoc.rejectionReason,
      scanId,
      timestamp: nowIso,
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
        rejectionReason: 'Unknown or invalid QR token — ticket not found.',
        previousCheckIn: null,
        timestamp: nowIso,
      };
      await recordScanAuditAndCounter(logDoc, false);
      return {
        valid: false,
        statusCode: 404,
        scanResult: 'INVALID',
        message: 'Invalid Ticket — QR token not recognized.',
        rejectionReason: logDoc.rejectionReason,
        scanId,
        timestamp: nowIso,
      };
    }

    const ticketRef = matchSnap.docs[0].ref;
    const scannerRef = db
      .collection(TICKETING_COLLECTIONS.SCANNERS)
      .doc(scanner.scannerId);
    const scanLogRef = db
      .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
      .doc(scanId);

    return db.runTransaction(async (tx) => {
      const bookingId = matchSnap.docs[0].data().bookingId;
      const bookingRef = db
        .collection(TICKETING_COLLECTIONS.BOOKINGS)
        .doc(typeof bookingId === 'string' ? bookingId : '_none');
      const [freshTicketSnap, freshScannerSnap, freshBookingSnap] = await Promise.all([
        tx.get(ticketRef),
        tx.get(scannerRef),
        tx.get(bookingRef),
      ]);

      if (!freshTicketSnap.exists) {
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
          rejectionReason: 'Ticket record missing.',
          previousCheckIn: null,
          timestamp: nowIso,
        };
        tx.set(scanLogRef, logDoc);
        return {
          valid: false,
          statusCode: 404,
          scanResult: 'INVALID' as const,
          message: 'Ticket record not found.',
          rejectionReason: logDoc.rejectionReason,
          scanId,
          timestamp: nowIso,
        };
      }

      const ticket = freshTicketSnap.data() as TicketDocument;
      const freshScanner = freshScannerSnap.exists
        ? (freshScannerSnap.data() as ScannerDocument)
        : scanner;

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
          message: 'SCANNER DISABLED — Verification Blocked',
          rejectionReason: reason,
          scanId,
          timestamp: nowIso,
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
          scanResult: 'INVALID',
          rejectionReason: reason,
          previousCheckIn: null,
          timestamp: nowIso,
        };
        tx.set(scanLogRef, logDoc);
        if (freshScannerSnap.exists) {
          tx.update(scannerRef, {
            totalScans: (freshScanner.totalScans || 0) + 1,
            rejectedScans: (freshScanner.rejectedScans || 0) + 1,
            lastScanAt: nowIso,
            updatedAt: nowIso,
          });
        }
        return {
          valid: false,
          statusCode: 403,
          scanResult: 'INVALID' as const,
          message: 'WRONG EVENT — Pass Not Valid Here',
          rejectionReason: reason,
          scanId,
          timestamp: nowIso,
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
        const reason = `Ticket ${ticket.ticketId} was ALREADY USED at ${prev.gateName || prev.gateId} (${prev.checkedInByName || prev.checkedInBy}) at ${new Date(prev.checkedInAt).toLocaleTimeString('en-NP')}.`;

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
        if (freshScannerSnap.exists) {
          tx.update(scannerRef, {
            totalScans: (freshScanner.totalScans || 0) + 1,
            duplicateScans: (freshScanner.duplicateScans || 0) + 1,
            lastScanAt: nowIso,
            updatedAt: nowIso,
          });
        }

        return {
          valid: false,
          statusCode: 409,
          scanResult: 'ALREADY_USED' as const,
          message: 'ALREADY USED — Duplicate Entry Blocked',
          rejectionReason: reason,
          scanId,
          timestamp: nowIso,
          previousCheckIn: prev,
        };
      }

      const associatedBooking = freshBookingSnap.exists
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
        if (freshScannerSnap.exists) {
          tx.update(scannerRef, {
            totalScans: (freshScanner.totalScans || 0) + 1,
            rejectedScans: (freshScanner.rejectedScans || 0) + 1,
            lastScanAt: nowIso,
            updatedAt: nowIso,
          });
        }

        return {
          valid: false,
          statusCode: 409,
          scanResult: 'CANCELLED' as const,
          message: 'TICKET CANCELLED — Entry Denied',
          rejectionReason: reason,
          scanId,
          timestamp: nowIso,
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

      if (freshScannerSnap.exists) {
        tx.update(scannerRef, {
          totalScans: (freshScanner.totalScans || 0) + 1,
          successfulEntries: (freshScanner.successfulEntries || 0) + 1,
          lastScanAt: nowIso,
          updatedAt: nowIso,
        });
      }

      return {
        valid: true,
        statusCode: 200,
        scanResult: 'SUCCESS' as const,
        message: 'VALID ENTRY — Welcome to the Concert!',
        rejectionReason: null,
        scanId,
        timestamp: nowIso,
        ticket: {
          ticketId: ticket.ticketId,
          bookingId: ticket.bookingId,
          guestNumber: ticket.guestNumber || 1,
          totalGuestsInBooking: ticket.totalGuestsInBooking || 1,
          guestName: ticket.guestName || ticket.customerName,
          ticketCategory: ticket.ticketCategory,
          checkedInAt: nowIso,
          gateId: freshScanner.assignedGateId,
          gateName: freshScanner.assignedGateName,
          scannerId: freshScanner.scannerId,
          scannerName: freshScanner.scannerName,
        },
      };
    });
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

    if (!storedScanner.active) {
      const reason = `Scanner ${storedScanner.scannerId} (${storedScanner.scannerName}) has been deactivated by an administrator.`;
      const logDoc: ScanLogDocument = {
        scanId,
        ticketId: matchedTicket?.ticketId ?? null,
        bookingId: matchedTicket?.bookingId ?? null,
        guestName: matchedTicket?.guestName ?? null,
        ticketCategory: matchedTicket?.ticketCategory ?? null,
        eventId: matchedTicket?.eventId || storedScanner.eventId || DEFAULT_CONCERT_EVENT_ID,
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
        message: 'SCANNER DISABLED — Verification Blocked',
        rejectionReason: reason,
        scanId,
        timestamp: nowIso,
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
        rejectionReason: 'Unknown or invalid QR token — ticket not found.',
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
        message: 'Invalid Ticket — QR token not recognized.',
        rejectionReason: logDoc.rejectionReason,
        scanId,
        timestamp: nowIso,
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
        scanResult: 'INVALID',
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
        scanResult: 'INVALID',
        message: 'WRONG EVENT — Pass Not Valid Here',
        rejectionReason: reason,
        scanId,
        timestamp: nowIso,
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
      const reason = `Ticket ${matchedTicket.ticketId} was ALREADY USED at ${prev.gateName || prev.gateId} (${prev.checkedInByName || prev.checkedInBy}).`;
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
        message: 'ALREADY USED — Duplicate Entry Blocked',
        rejectionReason: reason,
        scanId,
        timestamp: nowIso,
        previousCheckIn: prev,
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
      const reason = `Ticket ${matchedTicket.ticketId} has been CANCELLED.`;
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
        message: 'TICKET CANCELLED — Entry Denied',
        rejectionReason: reason,
        scanId,
        timestamp: nowIso,
      };
    }

    matchedTicket.ticketStatus = 'used';
    matchedTicket.checkedInAt = nowIso;
    matchedTicket.checkedInBy = storedScanner.scannerId;
    matchedTicket.checkedInByName = storedScanner.scannerName;
    matchedTicket.gateId = storedScanner.assignedGateId;
    matchedTicket.gateName = storedScanner.assignedGateName;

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
      message: 'VALID ENTRY — Welcome to the Concert!',
      rejectionReason: null,
      scanId,
      timestamp: nowIso,
      ticket: {
        ticketId: matchedTicket.ticketId,
        bookingId: matchedTicket.bookingId,
        guestNumber: matchedTicket.guestNumber || 1,
        totalGuestsInBooking: matchedTicket.totalGuestsInBooking || 1,
        guestName: matchedTicket.guestName || matchedTicket.customerName,
        ticketCategory: matchedTicket.ticketCategory,
        checkedInAt: nowIso,
        gateId: storedScanner.assignedGateId,
        gateName: storedScanner.assignedGateName,
        scannerId: storedScanner.scannerId,
        scannerName: storedScanner.scannerName,
      },
    };
  });
}

async function recordScanAuditAndCounter(
  logDoc: ScanLogDocument,
  isSuccess: boolean
): Promise<void> {
  if (shouldUseFirestorePrimary()) {
    try {
    const db = getTicketingFirestore();
    const scannerRef = db
      .collection(TICKETING_COLLECTIONS.SCANNERS)
      .doc(logDoc.scannerId);
    const logRef = db
      .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
      .doc(logDoc.scanId);

    await db.runTransaction(async (tx) => {
      const scannerSnap = await tx.get(scannerRef);
      tx.set(logRef, logDoc);
      if (scannerSnap.exists) {
        const s = scannerSnap.data() as ScannerDocument;
        tx.update(scannerRef, {
          totalScans: (s.totalScans || 0) + 1,
          ...(isSuccess
            ? { successfulEntries: (s.successfulEntries || 0) + 1 }
            : { rejectedScans: (s.rejectedScans || 0) + 1 }),
          lastScanAt: logDoc.timestamp,
          updatedAt: logDoc.timestamp,
        });
      }
    });
    return;
      } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  await withMemoryLock(() => {
    const store = getMemoryStore();
    store.scanLogs.set(logDoc.scanId, logDoc);
    const s = store.scanners.get(logDoc.scannerId);
    if (s) {
      s.totalScans += 1;
      if (isSuccess) s.successfulEntries += 1;
      else s.rejectedScans += 1;
      s.lastScanAt = logDoc.timestamp;
    }
    persistMemoryStoreToDisk(store);
  });
}

export async function getScannerLogs(
  scannerId: string,
  limit = 25
): Promise<ScanLogDocument[]> {
  if (shouldUseFirestorePrimary()) {
    try {
    const db = getTicketingFirestore();
    const snap = await db
      .collection(TICKETING_COLLECTIONS.SCAN_LOGS)
      .where('scannerId', '==', scannerId)
      .get();
    return snap.docs
      .map((d) => d.data() as ScanLogDocument)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, limit);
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

export function computeMonitoringStats(params: {
  tickets: TicketDocument[];
  scanLogs: ScanLogDocument[];
  scanners: ScannerDocument[];
}): GateMonitoringStats {
  const { tickets, scanLogs, scanners } = params;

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
      active: true,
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

  return {
    totalTicketsIssued,
    totalGuestsCheckedIn,
    remainingGuests,
    totalCancelledTickets,
    totalScanAttempts: scanLogs.length,
    rejectedScans,
    duplicateScanAttempts,
    entriesByGate: Array.from(gateMap.values()).sort((a, b) =>
      a.gateId.localeCompare(b.gateId)
    ),
    entriesByScanner: Array.from(scannerStatMap.values()).sort((a, b) =>
      a.assignedGateId.localeCompare(b.assignedGateId)
    ),
    entriesByCategory: Array.from(categoryMap.values()),
  };
}

export async function getGateMonitoringSnapshot(
  eventId: string = DEFAULT_CONCERT_EVENT_ID
): Promise<{
  stats: GateMonitoringStats;
  recentLogs: ScanLogDocument[];
  scanners: ScannerDocument[];
  scannedTickets: PublicTicketRecord[];
}> {
  const store = getMemoryStore();

  const ticketMap = new Map<string, TicketDocument>();
  for (const t of store.tickets.values()) {
    if (t.eventId === eventId) {
      ticketMap.set(t.ticketId, { ...t });
    }
  }

  const logMap = new Map<string, ScanLogDocument>();
  for (const l of store.scanLogs.values()) {
    if (l.eventId === eventId) {
      logMap.set(l.scanId, { ...l });
    }
  }

  const scannerMap = new Map<string, ScannerDocument>();
  for (const s of store.scanners.values()) {
    if (!store.deletedScannerIds.has(s.scannerId)) {
      scannerMap.set(s.scannerId, { ...s });
    }
  }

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
        db.collection(TICKETING_COLLECTIONS.SCANNERS).get(),
      ]);

      for (const doc of ticketsSnap.docs) {
        const fsTicket = doc.data() as TicketDocument;
        const localTicket = ticketMap.get(fsTicket.ticketId);
        if (!localTicket) {
          ticketMap.set(fsTicket.ticketId, fsTicket);
        } else if (
          localTicket.ticketStatus === 'valid' &&
          fsTicket.ticketStatus !== 'valid'
        ) {
          ticketMap.set(fsTicket.ticketId, fsTicket);
        } else if (
          fsTicket.ticketStatus === localTicket.ticketStatus &&
          (fsTicket.checkedInAt || '') > (localTicket.checkedInAt || '')
        ) {
          ticketMap.set(fsTicket.ticketId, fsTicket);
        }
      }

      for (const doc of logsSnap.docs) {
        const l = doc.data() as ScanLogDocument;
        if (!logMap.has(l.scanId)) {
          logMap.set(l.scanId, l);
        }
      }

      for (const doc of scannersSnap.docs) {
        const fsScanner = doc.data() as ScannerDocument;
        if (store.deletedScannerIds.has(fsScanner.scannerId)) continue;
        const localScanner = scannerMap.get(fsScanner.scannerId);
        if (!localScanner) {
          scannerMap.set(fsScanner.scannerId, fsScanner);
        } else {
          scannerMap.set(
            fsScanner.scannerId,
            (localScanner.updatedAt || '') > (fsScanner.updatedAt || '')
              ? localScanner
              : fsScanner
          );
        }
      }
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
  const scannedTickets = tickets
    .filter((t) => t.ticketStatus === 'used')
    .sort((a, b) => (b.checkedInAt || '').localeCompare(a.checkedInAt || ''))
    .map(toPublicTicketRecord);

  return {
    stats: computeMonitoringStats({ tickets, scanLogs, scanners }),
    recentLogs: scanLogs.slice(0, 100),
    scanners,
    scannedTickets,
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
    const cleanCategory = catInput.category.trim();
    const codePrefix = buildCategoryCodePrefix(cleanCategory);
    const guestPrefix =
      catInput.guestPrefix?.trim() || `${cleanCategory} Guest`;

    categorySummaries.push({
      category: cleanCategory,
      quantity: catInput.quantity,
      guestPrefix,
      codePrefix,
    });

    for (let idx = 1; idx <= catInput.quantity; idx += 1) {
      globalGuestSeq += 1;
      const ticketSuffix = crypto.randomBytes(2).toString('hex').toUpperCase();
      const ticketId = `TKT-${codePrefix}-${shortHex}-${String(idx).padStart(4, '0')}-${ticketSuffix}`;
      const rawToken = generateCryptographicQrToken();
      const qrTokenHash = hashQrToken(rawToken);
      const qrTokenEncrypted = encryptQrTokenForStorage(rawToken);
      const guestName = `${guestPrefix} #${String(idx).padStart(4, '0')}`;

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
        totalGuestsInBooking: totalQuantity,
        guestName,
        ticketCategory: cleanCategory,
        unitPrice: 0,
        amountPaid: 0,
        currency: 'NPR',
        transactionId: batchId,
        qrTokenHash,
        qrTokenEncrypted,
        qrVersion: 2,
        qrCode: ticketId,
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
    categories: categorySummaries,
    totalQuantity,
    createdByEmail: params.createdByEmail,
    status: 'active',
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

export async function listQrBatchesWithStats(
  eventId?: string
): Promise<QrBatchDocument[]> {
  const batches = await listQrBatches(eventId);
  if (batches.length === 0) return [];

  const allTicketsMap = new Map<string, TicketDocument>();
  for (const t of getMemoryStore().tickets.values()) {
    if (t.batchId && (!eventId || t.eventId === eventId)) {
      allTicketsMap.set(t.ticketId, t);
    }
  }

  if (shouldUseFirestorePrimary()) {
    try {
      const db = getTicketingFirestore();
      const q = eventId
        ? db.collection(TICKETING_COLLECTIONS.TICKETS).where('eventId', '==', eventId)
        : db.collection(TICKETING_COLLECTIONS.TICKETS);
      const snap = await q.get();
      for (const doc of snap.docs) {
        const t = doc.data() as TicketDocument;
        if (t.batchId) {
          allTicketsMap.set(t.ticketId, t);
        }
      }
    } catch (err) {
      if (!isFirestoreQuotaError(err)) throw err;
      activateQuotaFallback(err);
    }
  }

  const statsByBatch = new Map<
    string,
    {
      scannedCount: number;
      validCount: number;
      cancelledCount: number;
      byCategory: Record<
        string,
        { scannedCount: number; validCount: number; cancelledCount: number }
      >;
    }
  >();

  for (const t of allTicketsMap.values()) {
    if (!t.batchId) continue;
    const entry = statsByBatch.get(t.batchId) ?? {
      scannedCount: 0,
      validCount: 0,
      cancelledCount: 0,
      byCategory: {},
    };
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
    statsByBatch.set(t.batchId, entry);
  }

  return batches.map((b) => ({
    ...b,
    scanStats: statsByBatch.get(b.batchId) ?? {
      scannedCount: 0,
      validCount: b.status === 'cancelled' ? 0 : b.totalQuantity,
      cancelledCount: b.status === 'cancelled' ? b.totalQuantity : 0,
      byCategory: {},
    },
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

export async function cancelQrBatch(batchId: string): Promise<{
  batch: QrBatchDocument | null;
  cancelledCount: number;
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
        const ticketsSnap = await db
          .collection(TICKETING_COLLECTIONS.TICKETS)
          .where('batchId', '==', batchId)
          .get();
        const validRefs = ticketsSnap.docs
          .filter((d) => (d.data() as TicketDocument).ticketStatus === 'valid')
          .map((d) => d.ref);

        const CHUNK_SIZE = 400;
        for (let i = 0; i < validRefs.length; i += CHUNK_SIZE) {
          const slice = validRefs.slice(i, i + CHUNK_SIZE);
          const writeBatch = db.batch();
          for (const ref of slice) {
            writeBatch.update(ref, {
              ticketStatus: 'cancelled',
              cancelledAt: nowIso,
            });
          }
          await writeBatch.commit();
        }

        const updatedBatch: QrBatchDocument = {
          ...(batchSnap.data() as QrBatchDocument),
          status: 'cancelled',
          updatedAt: nowIso,
        };
        await batchRef.set(updatedBatch, { merge: true });

        return { batch: updatedBatch, cancelledCount: validRefs.length };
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
      return { batch: null, cancelledCount: 0 };
    }

    let cancelledCount = 0;
    for (const [id, ticket] of store.tickets.entries()) {
      if (ticket.batchId === batchId && ticket.ticketStatus === 'valid') {
        store.tickets.set(id, {
          ...ticket,
          ticketStatus: 'cancelled',
          cancelledAt: nowIso,
        });
        cancelledCount += 1;
      }
    }

    const updatedBatch: QrBatchDocument = {
      ...batch,
      status: 'cancelled',
      updatedAt: nowIso,
    };
    store.qrBatches.set(batchId, updatedBatch);
    return { batch: updatedBatch, cancelledCount };
  });
}

/**
 * Permanently deletes a cancelled QR batch and all of its generated tickets
 * using chunked <= 400-doc Firestore batch deletes.
 */
export async function deleteQrBatch(batchId: string): Promise<{
  deleted: boolean;
  deletedTicketsCount: number;
}> {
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

        const CHUNK_SIZE = 400;
        for (let i = 0; i < ticketsSnap.docs.length; i += CHUNK_SIZE) {
          const slice = ticketsSnap.docs.slice(i, i + CHUNK_SIZE);
          const writeBatch = db.batch();
          for (const doc of slice) {
            writeBatch.delete(doc.ref);
          }
          await writeBatch.commit();
        }

        await batchRef.delete();
        return { deleted: true, deletedTicketsCount: ticketsSnap.docs.length };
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
      return { deleted: false, deletedTicketsCount: 0 };
    }
    if (batch.status !== 'cancelled') {
      throw new TicketingError(
        'Cancel the batch before deleting it.',
        400,
        'BATCH_MUST_BE_CANCELLED'
      );
    }

    let deletedTicketsCount = 0;
    for (const [id, ticket] of Array.from(store.tickets.entries())) {
      if (ticket.batchId === batchId) {
        store.tickets.delete(id);
        deletedTicketsCount += 1;
      }
    }
    store.qrBatches.delete(batchId);

    return { deleted: true, deletedTicketsCount };
  });
}
