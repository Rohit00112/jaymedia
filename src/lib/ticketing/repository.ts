import crypto from 'node:crypto';
import {
  getTicketingFirestore,
  isTicketingAdminConfigured,
} from '@/lib/firebaseAdmin';
import {
  calculateTicketPricing,
  normalizeNepalMobileE164,
} from '@/lib/pricing';
import { EVENTS_DATA } from '@/config/events-data';
import {
  BOOKING_HOLD_MINUTES,
  TICKETING_COLLECTIONS,
  type BookingDocument,
  type BookingUniquenessLock,
  type ConcertEventDocument,
  type CreateBookingRequest,
  type ManualQrPaymentConfig,
  type PaymentDocument,
  type PublicBookingSummary,
  type PublicTicketAvailability,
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

interface MemoryTicketingStore {
  events: Map<string, ConcertEventDocument>;
  ticketTypes: Map<string, TicketTypeDocument>;
  bookings: Map<string, BookingDocument>;
  payments: Map<string, PaymentDocument>;
  tickets: Map<string, TicketDocument>;
  locks: Map<string, BookingUniquenessLock>;
  gatewayConfig: ManualQrPaymentConfig;
  lockChain: Promise<void>;
}

const globalTicketing = globalThis as typeof globalThis & {
  __jmmTicketingStoreV2?: MemoryTicketingStore;
  __jmmTicketingFirestoreSeededV2?: boolean;
};

function getMemoryStore(): MemoryTicketingStore {
  if (!globalTicketing.__jmmTicketingStoreV2) {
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

    globalTicketing.__jmmTicketingStoreV2 = {
      events,
      ticketTypes,
      bookings: new Map(),
      payments: new Map(),
      tickets: new Map(),
      locks: new Map(),
      gatewayConfig: { ...DEFAULT_MANUAL_QR_CONFIG },
      lockChain: Promise.resolve(),
    };
  }
  return globalTicketing.__jmmTicketingStoreV2;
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
    return await fn();
  } finally {
    release();
  }
}

function getSigningSecret(): string {
  return (
    process.env.FIREBASE_PRIVATE_KEY?.slice(0, 64) ||
    'jmm-concert-ticket-hmac-v2'
  );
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

export function generateAccessToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function createSignedTicketQrPayload(params: {
  ticketId: string;
  bookingId: string;
  eventId: string;
  category: string;
  quantity: number;
}): { qrCode: string; qrSignature: string } {
  const base = `${params.ticketId}|${params.bookingId}|${params.eventId}|${params.category}|${params.quantity}`;
  const qrSignature = crypto
    .createHmac('sha256', getSigningSecret())
    .update(base)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();

  const qrCode = JSON.stringify({
    iss: 'JAY_MEDIA',
    tid: params.ticketId,
    bid: params.bookingId,
    eid: params.eventId,
    cat: params.category,
    qty: params.quantity,
    sig: qrSignature,
  });

  return { qrCode, qrSignature };
}

export function toPublicBookingSummary(
  booking: BookingDocument
): PublicBookingSummary {
  const { accessToken: _token, idempotencyKey: _idem, ...rest } = booking;
  void _token;
  void _idem;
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
    maxPerOrder: 1,
    status:
      ticketType.availableQuantity <= 0 ? 'sold_out' : ticketType.status,
  };
}

const REMOVED_LEGACY_TERMS = new Set([
  'Strictly 1 General ticket is permitted per unique Nepal mobile number (+977) and per unique email address.',
  'Attendees must present their official JAY MEDIA e-ticket along with a valid government-issued photo ID matching the booking details at Itahari Stadium.',
]);

/**
 * The `events/{eventId}` document is shared with the existing portfolio site, which
 * already uses a `highlights` field. Booking highlights are stored under
 * `bookingHighlights` so the live portfolio page is never overwritten.
 */
function toFirestoreEventPayload(
  event: ConcertEventDocument
): Record<string, unknown> {
  const { highlights, ...rest } = event;
  return { ...rest, bookingHighlights: highlights };
}

async function ensureFirestoreTicketingSeeded(): Promise<void> {
  if (!isTicketingAdminConfigured()) return;
  if (globalTicketing.__jmmTicketingFirestoreSeededV2) return;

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
    if (tData.maxPerOrder !== 1) {
      await ticketRef.set({ maxPerOrder: 1 }, { merge: true });
    }
  }

  globalTicketing.__jmmTicketingFirestoreSeededV2 = true;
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

/**
 * Releases expired `pending` holds (where the customer did NOT click Continue on Step 4 yet),
 * restoring both `availableQuantity` and temporary `held_pending` phone/email locks.
 * Submitted (`bookingStatus === 'submitted'`) and confirmed bookings NEVER expire automatically.
 */
export async function releaseExpiredBookings(
  nowIso: string = new Date().toISOString()
): Promise<number> {
  if (isTicketingAdminConfigured()) {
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

  if (isTicketingAdminConfigured()) {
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
      maxPerOrder: 1,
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
  }

  const store = getMemoryStore();
  const event = store.events.get(eventId) || { ...SEEDED_CONCERT_EVENT };
  const ticketType =
    Array.from(store.ticketTypes.values()).find((t) => t.eventId === eventId) ||
    { ...SEEDED_GENERAL_TICKET_TYPE };

  return {
    event: { ...event },
    ticketType: { ...ticketType, maxPerOrder: 1 },
    publicTicket: toPublicTicketAvailability(ticketType),
    qrConfig: { ...store.gatewayConfig },
  };
}

/**
 * Atomically enforces:
 * 1. Strictly 1 ticket per booking (`quantity === 1`)
 * 2. 1 unique Nepal mobile number = 1 ticket only
 * 3. 1 unique email address = 1 ticket only
 * 4. Server-authoritative pricing (`Rs. 5,500 - Rs. 1,000 = Rs. 4,500`)
 */
export async function createPendingBooking(
  input: CreateBookingRequest
): Promise<{ booking: BookingDocument; reusedExisting: boolean }> {
  if (input.quantity !== 1) {
    throw new TicketingError(
      'Strictly 1 ticket is allowed per mobile number and email address.',
      400,
      'SINGLE_TICKET_ONLY'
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
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(
    now.getTime() + BOOKING_HOLD_MINUTES * 60 * 1000
  ).toISOString();

  const pLockId = buildPhoneLockId(input.eventId, normalizedPhone);
  const eLockId = buildEmailLockId(input.eventId, normalizedEmail);

  await releaseExpiredBookings(nowIso);

  if (isTicketingAdminConfigured()) {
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

      const pLock = pLockSnap.exists
        ? (pLockSnap.data() as BookingUniquenessLock)
        : null;
      const eLock = eLockSnap.exists
        ? (eLockSnap.data() as BookingUniquenessLock)
        : null;

      // 1. Check permanent submitted/confirmed locks first
      if (
        pLock &&
        (pLock.lockState === 'locked_submitted' ||
          pLock.lockState === 'locked_confirmed')
      ) {
        throw new TicketingError(
          'A ticket has already been booked with this mobile number. Only 1 ticket is allowed per mobile number and email address.',
          409,
          'DUPLICATE_PHONE',
          'mobileNumber'
        );
      }

      if (
        eLock &&
        (eLock.lockState === 'locked_submitted' ||
          eLock.lockState === 'locked_confirmed')
      ) {
        throw new TicketingError(
          'A ticket has already been booked with this email address. Only 1 ticket is allowed per mobile number and email address.',
          409,
          'DUPLICATE_EMAIL',
          'email'
        );
      }

      // 2. If both pending locks belong to the exact same active pending booking, reuse it cleanly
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
            const updated: BookingDocument = {
              ...existing,
              customerName: cleanName,
              expiresAt: expiresAtIso,
              updatedAt: nowIso,
            };
            tx.set(existingRef, updated);
            tx.update(pLockRef, { expiresAt: expiresAtIso, updatedAt: nowIso });
            tx.update(eLockRef, { expiresAt: expiresAtIso, updatedAt: nowIso });
            return { booking: updated, reusedExisting: true };
          }
        }
      }

      // 3. Otherwise, if either active pending lock is held by another session, reject
      if (
        pLock &&
        pLock.lockState === 'held_pending' &&
        pLock.expiresAt &&
        pLock.expiresAt > nowIso
      ) {
        throw new TicketingError(
          'This mobile number already has an active ticket reservation in progress. Only 1 ticket is allowed per mobile number.',
          409,
          'DUPLICATE_PHONE',
          'mobileNumber'
        );
      }

      if (
        eLock &&
        eLock.lockState === 'held_pending' &&
        eLock.expiresAt &&
        eLock.expiresAt > nowIso
      ) {
        throw new TicketingError(
          'This email address already has an active ticket reservation in progress. Only 1 ticket is allowed per email address.',
          409,
          'DUPLICATE_EMAIL',
          'email'
        );
      }

      if (ticketType.availableQuantity < 1) {
        throw new TicketingError(
          'Tickets for this category are currently sold out.',
          409,
          'INSUFFICIENT_TICKETS'
        );
      }

      const pricing = calculateTicketPricing(ticketType, 1);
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

      const nextAvailable = ticketType.availableQuantity - 1;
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
        ticketType: ticketType.category,
        quantity: 1,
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

      const phoneLockDoc: BookingUniquenessLock = {
        lockId: pLockId,
        lockType: 'phone',
        normalizedValue: normalizedPhone,
        eventId: event.eventId,
        bookingId,
        lockState: 'held_pending',
        expiresAt: expiresAtIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const emailLockDoc: BookingUniquenessLock = {
        lockId: eLockId,
        lockType: 'email',
        normalizedValue: normalizedEmail,
        eventId: event.eventId,
        bookingId,
        lockState: 'held_pending',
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
      tx.set(pLockRef, phoneLockDoc);
      tx.set(eLockRef, emailLockDoc);

      return { booking, reusedExisting: false };
    });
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

    if (
      pLock &&
      (pLock.lockState === 'locked_submitted' ||
        pLock.lockState === 'locked_confirmed')
    ) {
      throw new TicketingError(
        'A ticket has already been booked with this mobile number. Only 1 ticket is allowed per mobile number and email address.',
        409,
        'DUPLICATE_PHONE',
        'mobileNumber'
      );
    }

    if (
      eLock &&
      (eLock.lockState === 'locked_submitted' ||
        eLock.lockState === 'locked_confirmed')
    ) {
      throw new TicketingError(
        'A ticket has already been booked with this email address. Only 1 ticket is allowed per mobile number and email address.',
        409,
        'DUPLICATE_EMAIL',
        'email'
      );
    }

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
        existing.customerName = cleanName;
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
      pLock.lockState === 'held_pending' &&
      pLock.expiresAt &&
      pLock.expiresAt > nowIso
    ) {
      throw new TicketingError(
        'This mobile number already has an active ticket reservation in progress. Only 1 ticket is allowed per mobile number.',
        409,
        'DUPLICATE_PHONE',
        'mobileNumber'
      );
    }

    if (
      eLock &&
      eLock.lockState === 'held_pending' &&
      eLock.expiresAt &&
      eLock.expiresAt > nowIso
    ) {
      throw new TicketingError(
        'This email address already has an active ticket reservation in progress. Only 1 ticket is allowed per email address.',
        409,
        'DUPLICATE_EMAIL',
        'email'
      );
    }

    if (ticketType.availableQuantity < 1) {
      throw new TicketingError(
        'Tickets for this category are currently sold out.',
        409,
        'INSUFFICIENT_TICKETS'
      );
    }

    const pricing = calculateTicketPricing(ticketType, 1);
    let bookingId = generateBookingId();
    while (store.bookings.has(bookingId)) {
      bookingId = generateBookingId();
    }

    ticketType.availableQuantity -= 1;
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
      ticketType: ticketType.category,
      quantity: 1,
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

    return { booking: { ...booking }, reusedExisting: false };
  });
}

export async function getBookingById(
  bookingId: string
): Promise<BookingDocument | null> {
  const cleanId = bookingId.trim();
  if (!cleanId) return null;

  if (isTicketingAdminConfigured()) {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const snap = await db
      .collection(TICKETING_COLLECTIONS.BOOKINGS)
      .doc(cleanId)
      .get();
    return snap.exists ? (snap.data() as BookingDocument) : null;
  }

  const store = getMemoryStore();
  const found = store.bookings.get(cleanId);
  return found ? { ...found } : null;
}

export function isAuthorizedForBooking(
  booking: BookingDocument,
  credentials: { token?: string | null }
): boolean {
  return Boolean(
    credentials.token && credentials.token.trim() === booking.accessToken
  );
}

export async function expireOrCancelBooking(params: {
  bookingId: string;
  reason: 'expired' | 'cancelled';
}): Promise<BookingDocument | null> {
  const nowIso = new Date().toISOString();

  if (isTicketingAdminConfigured()) {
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
        booking.bookingStatus === 'submitted' ||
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
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const booking = store.bookings.get(params.bookingId);
    if (!booking) return null;
    if (
      booking.bookingStatus === 'submitted' ||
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

/**
 * Executed when the customer clicks "Continue" on Step 4 (Manual Fonepay QR Payment).
 * Permanently locks the 1-ticket uniqueness on both phone and email, records the manual QR
 * payment submission, and marks the booking as `submitted` (`verification_pending`) so our team
 * can contact the customer and send their official PDF ticket via email.
 */
export async function submitManualQrBooking(params: {
  bookingId: string;
  paymentRemarks?: string;
}): Promise<{ booking: BookingDocument; payment: PaymentDocument }> {
  const nowIso = new Date().toISOString();
  const paymentId = `PAY-QR-${params.bookingId}`;
  const cleanRemarks = params.paymentRemarks?.trim().slice(0, 160) || '';

  if (isTicketingAdminConfigured()) {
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

      // Idempotent return if already submitted or confirmed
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

      if (pLock && pLock.bookingId !== booking.bookingId) {
        throw new TicketingError(
          'A ticket has already been booked with this mobile number.',
          409,
          'DUPLICATE_PHONE',
          'mobileNumber'
        );
      }
      if (eLock && eLock.bookingId !== booking.bookingId) {
        throw new TicketingError(
          'A ticket has already been booked with this email address.',
          409,
          'DUPLICATE_EMAIL',
          'email'
        );
      }

      // If hold had just expired while scanning QR, re-claim 1 ticket if available
      if (booking.reservationReleased) {
        if (!ticketSnap.exists) {
          throw new TicketingError(
            'Ticket inventory record not found.',
            500,
            'TICKET_TYPE_MISSING'
          );
        }
        const ticketType = ticketSnap.data() as TicketTypeDocument;
        if (ticketType.availableQuantity < 1) {
          throw new TicketingError(
            'Your reservation window expired and all tickets are now sold out.',
            409,
            'SOLD_OUT'
          );
        }
        const nextAvail = ticketType.availableQuantity - 1;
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

      return { booking: updatedBooking, payment: paymentDoc };
    });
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

    const pLockId = buildPhoneLockId(booking.eventId, booking.mobileNumber);
    const eLockId = buildEmailLockId(booking.eventId, booking.email);
    const pLock = store.locks.get(pLockId);
    const eLock = store.locks.get(eLockId);

    if (pLock && pLock.bookingId !== booking.bookingId) {
      throw new TicketingError(
        'A ticket has already been booked with this mobile number.',
        409,
        'DUPLICATE_PHONE',
        'mobileNumber'
      );
    }
    if (eLock && eLock.bookingId !== booking.bookingId) {
      throw new TicketingError(
        'A ticket has already been booked with this email address.',
        409,
        'DUPLICATE_EMAIL',
        'email'
      );
    }

    if (booking.reservationReleased) {
      const ticketType = store.ticketTypes.get(booking.ticketTypeId);
      if (!ticketType || ticketType.availableQuantity < 1) {
        throw new TicketingError(
          'Your reservation window expired and all tickets are now sold out.',
          409,
          'SOLD_OUT'
        );
      }
      ticketType.availableQuantity -= 1;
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

    return {
      booking: { ...booking },
      payment: { ...paymentDoc },
    };
  });
}

export async function getTicketByBookingId(
  bookingId: string
): Promise<TicketDocument | null> {
  const cleanId = bookingId.trim();
  if (!cleanId) return null;

  if (isTicketingAdminConfigured()) {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const snap = await db
      .collection(TICKETING_COLLECTIONS.TICKETS)
      .where('bookingId', '==', cleanId)
      .limit(1)
      .get();
    return snap.empty ? null : (snap.docs[0].data() as TicketDocument);
  }

  const store = getMemoryStore();
  for (const ticket of store.tickets.values()) {
    if (ticket.bookingId === cleanId) {
      return { ...ticket };
    }
  }
  return null;
}

/**
 * Admin-only verification action: marks a manual QR booking as `confirmed` + `completed`,
 * increments `soldQuantity`, and generates the signed QR ticket ready for PDF email dispatch.
 */
export async function approveManualBookingByAdmin(params: {
  bookingId: string;
  transactionReference?: string;
}): Promise<{
  booking: BookingDocument;
  payment: PaymentDocument;
  ticket: TicketDocument;
  alreadyConfirmed: boolean;
}> {
  const nowIso = new Date().toISOString();
  const paymentId = `PAY-QR-${params.bookingId}`;

  if (isTicketingAdminConfigured()) {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const bookingRef = db
      .collection(TICKETING_COLLECTIONS.BOOKINGS)
      .doc(params.bookingId);
    const paymentRef = db
      .collection(TICKETING_COLLECTIONS.PAYMENTS)
      .doc(paymentId);

    return db.runTransaction(async (tx) => {
      const bookingSnap = await tx.get(bookingRef);
      if (!bookingSnap.exists) {
        throw new TicketingError('Booking not found.', 404, 'BOOKING_NOT_FOUND');
      }
      const booking = bookingSnap.data() as BookingDocument;

      if (booking.paymentStatus === 'completed' && booking.ticketId) {
        const existingTicketSnap = await tx.get(
          db.collection(TICKETING_COLLECTIONS.TICKETS).doc(booking.ticketId)
        );
        const existingPaySnap = await tx.get(paymentRef);
        if (existingTicketSnap.exists && existingPaySnap.exists) {
          return {
            booking,
            payment: existingPaySnap.data() as PaymentDocument,
            ticket: existingTicketSnap.data() as TicketDocument,
            alreadyConfirmed: true,
          };
        }
      }

      const ticketTypeRef = db
        .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
        .doc(booking.ticketTypeId);
      const [ticketTypeSnap, existingPaySnap] = await Promise.all([
        tx.get(ticketTypeRef),
        tx.get(paymentRef),
      ]);

      if (!ticketTypeSnap.exists) {
        throw new TicketingError(
          'Ticket inventory record missing.',
          500,
          'TICKET_TYPE_MISSING'
        );
      }

      const ticketType = ticketTypeSnap.data() as TicketTypeDocument;
      const ticketId = booking.ticketId || generateTicketId();
      const ticketRef = db
        .collection(TICKETING_COLLECTIONS.TICKETS)
        .doc(ticketId);
      const txRef =
        params.transactionReference?.trim() ||
        booking.paymentRemarks ||
        `FONEPAY-${booking.bookingId}`;

      const { qrCode, qrSignature } = createSignedTicketQrPayload({
        ticketId,
        bookingId: booking.bookingId,
        eventId: booking.eventId,
        category: booking.ticketType,
        quantity: 1,
      });

      const updatedBooking: BookingDocument = {
        ...booking,
        bookingStatus: 'confirmed',
        paymentStatus: 'completed',
        transactionId: txRef,
        ticketId,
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

      const newTicket: TicketDocument = {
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
        ticketCategory: booking.ticketType,
        quantity: 1,
        amountPaid: booking.totalAmount,
        currency: 'NPR',
        transactionId: txRef,
        qrCode,
        qrSignature,
        ticketStatus: 'valid',
        emailSentAt: null,
        generatedAt: nowIso,
      };

      tx.update(ticketTypeRef, {
        soldQuantity: ticketType.soldQuantity + 1,
        updatedAt: nowIso,
      });
      tx.set(bookingRef, updatedBooking);
      tx.set(paymentRef, updatedPayment);
      tx.set(ticketRef, newTicket);

      const pLockRef = db
        .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
        .doc(buildPhoneLockId(booking.eventId, booking.mobileNumber));
      const eLockRef = db
        .collection(TICKETING_COLLECTIONS.BOOKING_LOCKS)
        .doc(buildEmailLockId(booking.eventId, booking.email));
      tx.set(pLockRef, { lockState: 'locked_confirmed', updatedAt: nowIso }, { merge: true });
      tx.set(eLockRef, { lockState: 'locked_confirmed', updatedAt: nowIso }, { merge: true });

      return {
        booking: updatedBooking,
        payment: updatedPayment,
        ticket: newTicket,
        alreadyConfirmed: false,
      };
    });
  }

  return withMemoryLock(() => {
    const store = getMemoryStore();
    const booking = store.bookings.get(params.bookingId);
    if (!booking) {
      throw new TicketingError('Booking not found.', 404, 'BOOKING_NOT_FOUND');
    }

    if (booking.paymentStatus === 'completed' && booking.ticketId) {
      const existingTicket = store.tickets.get(booking.ticketId);
      const existingPay = store.payments.get(paymentId);
      if (existingTicket && existingPay) {
        return {
          booking: { ...booking },
          payment: { ...existingPay },
          ticket: { ...existingTicket },
          alreadyConfirmed: true,
        };
      }
    }

    const ticketType = store.ticketTypes.get(booking.ticketTypeId);
    if (ticketType) {
      ticketType.soldQuantity += 1;
      ticketType.updatedAt = nowIso;
    }

    let ticketId = booking.ticketId || generateTicketId();
    while (!booking.ticketId && store.tickets.has(ticketId)) {
      ticketId = generateTicketId();
    }

    const txRef =
      params.transactionReference?.trim() ||
      booking.paymentRemarks ||
      `FONEPAY-${booking.bookingId}`;

    const { qrCode, qrSignature } = createSignedTicketQrPayload({
      ticketId,
      bookingId: booking.bookingId,
      eventId: booking.eventId,
      category: booking.ticketType,
      quantity: 1,
    });

    booking.bookingStatus = 'confirmed';
    booking.paymentStatus = 'completed';
    booking.transactionId = txRef;
    booking.ticketId = ticketId;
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

    const newTicket: TicketDocument = {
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
      ticketCategory: booking.ticketType,
      quantity: 1,
      amountPaid: booking.totalAmount,
      currency: 'NPR',
      transactionId: txRef,
      qrCode,
      qrSignature,
      ticketStatus: 'valid',
      emailSentAt: null,
      generatedAt: nowIso,
    };
    store.tickets.set(ticketId, newTicket);

    const pLock = store.locks.get(
      buildPhoneLockId(booking.eventId, booking.mobileNumber)
    );
    if (pLock) pLock.lockState = 'locked_confirmed';
    const eLock = store.locks.get(
      buildEmailLockId(booking.eventId, booking.email)
    );
    if (eLock) eLock.lockState = 'locked_confirmed';

    return {
      booking: { ...booking },
      payment: { ...updatedPayment },
      ticket: { ...newTicket },
      alreadyConfirmed: false,
    };
  });
}

export async function markTicketEmailSent(ticketId: string): Promise<void> {
  const nowIso = new Date().toISOString();

  if (isTicketingAdminConfigured()) {
    const db = getTicketingFirestore();
    await db
      .collection(TICKETING_COLLECTIONS.TICKETS)
      .doc(ticketId)
      .set({ emailSentAt: nowIso }, { merge: true });
    return;
  }

  await withMemoryLock(() => {
    const store = getMemoryStore();
    const ticket = store.tickets.get(ticketId);
    if (ticket) {
      ticket.emailSentAt = nowIso;
    }
  });
}

export async function getAdminTicketingOverview(
  eventId: string = DEFAULT_CONCERT_EVENT_ID
): Promise<{
  event: ConcertEventDocument;
  ticketTypes: TicketTypeDocument[];
  bookings: PublicBookingSummary[];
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

  if (isTicketingAdminConfigured()) {
    await ensureFirestoreTicketingSeeded();
    const db = getTicketingFirestore();
    const [eventSnap, ticketTypesSnap, bookingsSnap, paymentsSnap, gwSnap] =
      await Promise.all([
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
    const submitted = bookings.filter(
      (b) => b.bookingStatus === 'submitted'
    );
    const pending = bookings.filter((b) => b.bookingStatus === 'pending');

    return {
      event,
      ticketTypes,
      bookings,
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

  if (isTicketingAdminConfigured()) {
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
        maxPerOrder: 1,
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
      maxPerOrder: 1,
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
