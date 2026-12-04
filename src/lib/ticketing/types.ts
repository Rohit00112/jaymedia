import { z } from 'zod';

export const TICKETING_COLLECTIONS = {
  EVENTS: 'events',
  TICKET_TYPES: 'ticketTypes',
  BOOKINGS: 'bookings',
  PAYMENTS: 'payments',
  TICKETS: 'tickets',
  BOOKING_LOCKS: 'bookingLocks',
  GATEWAY_SETTINGS: 'ticketingGatewaySettings',
} as const;

export const BOOKING_HOLD_MINUTES = 15;
export const MAX_TICKETS_PER_BOOKING = 1;

export type EventStatus = 'published' | 'draft' | 'sold_out' | 'completed';
export type TicketTypeStatus = 'active' | 'sold_out' | 'inactive';
export type BookingStatus =
  | 'pending'
  | 'submitted'
  | 'confirmed'
  | 'expired'
  | 'cancelled'
  | 'failed';
export type BookingPaymentStatus =
  | 'pending'
  | 'verification_pending'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'expired';
export type ManualPaymentStatus =
  | 'Pending QR Scan'
  | 'Submitted for Verification'
  | 'Completed'
  | 'Rejected'
  | 'Expired';
export type TicketStatus = 'valid' | 'used' | 'cancelled';

/**
 * 1. Firestore `events/{eventId}` Document
 */
export interface ConcertEventDocument {
  eventId: string;
  organizer: string;
  eventName: string;
  artistName: string;
  artistBio: string;
  tourSubtitle: string;
  description: string;
  venue: string;
  venueCity: string;
  eventDate: string;
  eventDateDisplay: string;
  eventTime: string;
  doorsOpenTime: string;
  bannerImage: string;
  stageImage?: string;
  status: EventStatus;
  termsAndConditions: string[];
  highlights: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * 2. Firestore `ticketTypes/{ticketTypeId}` Document
 */
export interface TicketTypeDocument {
  ticketTypeId: string;
  eventId: string;
  category: string;
  description: string;
  perks: string[];
  originalPrice: number;
  discountAmount: number;
  finalPrice: number;
  currency: 'NPR';
  availableQuantity: number;
  soldQuantity: number;
  maxPerOrder: number;
  status: TicketTypeStatus;
  createdAt: string;
  updatedAt: string;
}

/**
 * Public-safe Ticket Category summary for Step 2 (strictly omits price fields)
 */
export interface PublicTicketAvailability {
  ticketTypeId: string;
  eventId: string;
  category: string;
  description: string;
  perks: string[];
  availableQuantity: number;
  maxPerOrder: number;
  status: TicketTypeStatus;
}

/**
 * 3. Firestore `bookings/{bookingId}` Document
 */
export interface BookingDocument {
  bookingId: string;
  accessToken: string;
  idempotencyKey?: string;
  eventId: string;
  eventName: string;
  artistName: string;
  venue: string;
  eventDateDisplay: string;
  eventTime: string;
  ticketTypeId: string;
  customerName: string;
  mobileNumber: string;
  email: string;
  ticketType: string;
  quantity: 1;
  unitOriginalPrice: number;
  unitDiscountAmount: number;
  unitFinalPrice: number;
  originalAmount: number;
  discountAmount: number;
  totalAmount: number;
  currency: 'NPR';
  bookingStatus: BookingStatus;
  paymentStatus: BookingPaymentStatus;
  paymentRemarks?: string;
  transactionId?: string;
  ticketId?: string;
  reservationReleased: boolean;
  submittedAt?: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export type PublicBookingSummary = Omit<
  BookingDocument,
  'accessToken' | 'idempotencyKey'
>;

/**
 * 4. Firestore `payments/{paymentId}` Document
 */
export interface PaymentDocument {
  paymentId: string;
  bookingId: string;
  eventId: string;
  paymentMethod: 'manual_qr';
  pidx: string | null;
  transactionId: string | null;
  qrTerminalId: string;
  paymentRemarks?: string;
  amount: number;
  paymentStatus: ManualPaymentStatus;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * 5. Firestore `tickets/{ticketId}` Document
 */
export interface TicketDocument {
  ticketId: string;
  bookingId: string;
  eventId: string;
  eventName: string;
  artistName: string;
  venue: string;
  eventDateDisplay: string;
  eventTime: string;
  customerName: string;
  mobileNumber: string;
  email: string;
  ticketCategory: string;
  quantity: 1;
  amountPaid: number;
  currency: 'NPR';
  transactionId: string;
  qrCode: string;
  qrSignature: string;
  ticketStatus: TicketStatus;
  emailSentAt: string | null;
  generatedAt: string;
}

/**
 * Uniqueness Lock Document (`bookingLocks/{lockId}`)
 * Guarantees 1 ticket per mobile number and 1 ticket per email address.
 */
export interface BookingUniquenessLock {
  lockId: string;
  lockType: 'phone' | 'email';
  normalizedValue: string;
  eventId: string;
  bookingId: string;
  lockState: 'held_pending' | 'locked_submitted' | 'locked_confirmed';
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ManualQrPaymentConfig {
  provider: 'fonepay_manual_qr';
  qrImage: string;
  merchantName: string;
  terminalId: string;
  branch: string;
  bankName: string;
  bookingHoldMinutes: number;
  salesOpen: boolean;
  supportEmail: string;
  supportPhone: string;
  updatedAt: string;
}

export const createBookingRequestSchema = z.object({
  eventId: z.string().min(1),
  ticketTypeId: z.string().min(1),
  quantity: z.coerce
    .number()
    .int()
    .refine((val) => val === 1, {
      message:
        'Only 1 ticket is allowed per mobile number and email address.',
    }),
  customerName: z
    .string()
    .trim()
    .min(2, { message: 'Full name must be at least 2 characters.' })
    .max(100, { message: 'Full name cannot exceed 100 characters.' }),
  mobileNumber: z.string().trim().min(10, {
    message: 'Please enter a valid 10-digit Nepal mobile number.',
  }),
  email: z
    .string()
    .trim()
    .email({ message: 'Please enter a valid email address for ticket delivery.' })
    .max(160),
  acceptedTerms: z.literal(true, {
    error: 'You must accept the event Terms and Conditions to continue.',
  }),
  idempotencyKey: z.string().max(120).optional(),
});

export type CreateBookingRequest = z.infer<typeof createBookingRequestSchema>;

export const adminUpdateTicketingSchema = z.object({
  eventId: z.string().min(1),
  eventName: z.string().min(3).max(180).optional(),
  artistName: z.string().min(2).max(120).optional(),
  venue: z.string().min(3).max(180).optional(),
  eventDate: z.string().min(4).max(40).optional(),
  eventDateDisplay: z.string().min(4).max(100).optional(),
  eventTime: z.string().min(2).max(100).optional(),
  description: z.string().min(10).max(4000).optional(),
  bannerImage: z.string().min(1).max(500).optional(),
  status: z.enum(['published', 'draft', 'sold_out', 'completed']).optional(),
  termsAndConditions: z.array(z.string().min(3)).optional(),
  ticketTypeId: z.string().min(1).optional(),
  originalPrice: z.coerce.number().int().min(100).max(500000).optional(),
  discountAmount: z.coerce.number().int().min(0).max(500000).optional(),
  availableQuantity: z.coerce.number().int().min(0).max(100000).optional(),
  ticketStatus: z.enum(['active', 'sold_out', 'inactive']).optional(),
  qrImage: z.string().min(1).max(500).optional(),
});
