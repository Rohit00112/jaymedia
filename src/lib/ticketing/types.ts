import { z } from 'zod';

export const TICKETING_COLLECTIONS = {
  EVENTS: 'events',
  TICKET_TYPES: 'ticketTypes',
  BOOKINGS: 'bookings',
  PAYMENTS: 'payments',
  TICKETS: 'tickets',
  BOOKING_LOCKS: 'bookingLocks',
  SCANNERS: 'scanners',
  SCAN_LOGS: 'scanLogs',
  QR_BATCHES: 'qrBatches',
  GATEWAY_SETTINGS: 'ticketingGatewaySettings',
  SCANNER_LAUNCH_LINKS: 'scannerLaunchLinks',
  MONITORING_STATS: 'monitoringStats',
  TEAM_ACCESS_MEMBERS: 'teamAccessMembers',
  TEAM_ACCESS_SCAN_LOGS: 'teamAccessScanLogs',
} as const;

export const BOOKING_HOLD_MINUTES = 15;
export const MAX_TICKETS_PER_BOOKING = 10;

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

export type ScanResultType =
  | 'SUCCESS'
  | 'ALREADY_USED'
  | 'CANCELLED'
  | 'WRONG_EVENT'
  | 'INVALID'
  | 'ERROR';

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
 * Represents a single booking order which can hold 1..N individual guest tickets.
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
  guestNames: string[];
  ticketType: string;
  quantity: number;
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
  /** Primary/first ticket ID (preserved for backward compatibility) */
  ticketId?: string;
  /** All individual guest Ticket IDs generated for this booking */
  ticketIds?: string[];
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
 * Strictly represents ONE individual guest admission pass with its own unique cryptographic QR token.
 */
export interface TicketDocument {
  ticketId: string;
  bookingId: string;
  batchId?: string;
  eventId: string;
  eventName: string;
  artistName: string;
  venue: string;
  eventDateDisplay: string;
  eventTime: string;
  customerName: string;
  mobileNumber: string;
  email: string;
  guestNumber: number;
  /** Per-category sequence number (1..N within a category) so stub numbers match guest labels */
  categorySequence?: number;
  totalGuestsInBooking: number;
  guestName: string;
  ticketCategory: string;
  /** Optional VVIP table assignment (e.g. N-1..N-20, I-1..I-20) */
  tableNumber?: string;
  /** Optional real guest name entered by admin (VVIP / Premium Lounge passes) */
  customGuestName?: string;
  unitPrice: number;
  amountPaid: number;
  currency: 'NPR';
  transactionId: string;
  /** SHA-256 hex digest of the unique cryptographic QR token */
  qrTokenHash: string;
  /** AES-256-GCM encrypted QR token for authorized server PDF rendering */
  qrTokenEncrypted: string;
  qrVersion: number;
  /** Legacy fields kept optional for backward compatibility with older records */
  qrCode?: string;
  qrSignature?: string;
  ticketStatus: TicketStatus;
  checkedInAt: string | null;
  checkedInBy: string | null;
  checkedInByName: string | null;
  gateId: string | null;
  gateName: string | null;
  cancelledAt: string | null;
  emailSentAt: string | null;
  generatedAt: string;
}

/**
 * Public/Admin-safe Ticket view (never exposes qrTokenEncrypted or raw secret token)
 */
export type PublicTicketRecord = Omit<
  TicketDocument,
  'qrTokenEncrypted' | 'qrTokenHash'
>;

/**
 * Issued ticket paired with its raw token in-memory during immediate PDF/email generation
 */
export interface IssuedTicketWithToken {
  ticket: TicketDocument;
  rawToken: string;
}

/**
 * 6. Firestore `scanners/{scannerId}` Document
 */
export interface ScannerDocument {
  scannerId: string;
  uid: string;
  email: string;
  scannerName: string;
  assignedGateId: string;
  assignedGateName: string;
  /** Authorized Team ID access categories accepted at this scanning location */
  allowedAccessCategories?: string[];
  eventId: string;
  active: boolean;
  totalScans: number;
  successfulEntries: number;
  rejectedScans: number;
  duplicateScans?: number;
  teamEntriesCount?: number;
  teamExitsCount?: number;
  teamDeniedCount?: number;
  lastScanAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * 7. Firestore `scanLogs/{scanId}` Document
 */
export interface PreviousCheckInDetails {
  checkedInAt: string;
  checkedInBy: string;
  checkedInByName: string | null;
  gateId: string;
  gateName: string | null;
}

export interface ScanLogDocument {
  scanId: string;
  ticketId: string | null;
  bookingId: string | null;
  guestName: string | null;
  ticketCategory: string | null;
  eventId: string;
  scannerId: string;
  scannerName: string;
  gateId: string;
  gateName: string;
  scanResult: ScanResultType;
  rejectionReason: string | null;
  previousCheckIn: PreviousCheckInDetails | null;
  timestamp: string;
}

/**
 * Uniqueness Lock Document (`bookingLocks/{lockId}`)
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

export interface GateTimelineBucket {
  label: string;
  isoStart: string;
  accepted: number;
  duplicate: number;
  rejected: number;
}

export interface GateMonitoringStats {
  totalTicketsIssued: number;
  totalGuestsCheckedIn: number;
  remainingGuests: number;
  totalCancelledTickets: number;
  totalScanAttempts: number;
  rejectedScans: number;
  duplicateScanAttempts: number;
  checkInRatePercent?: number;
  recentEntries5m?: number;
  recentEntries15m?: number;
  entriesPerMinute?: number;
  timelineBuckets?: GateTimelineBucket[];
  entriesByGate: Array<{
    gateId: string;
    gateName: string;
    successfulEntries: number;
    rejectedScans: number;
    duplicateAttempts: number;
  }>;
  entriesByScanner: Array<{
    scannerId: string;
    scannerName: string;
    assignedGateId: string;
    assignedGateName: string;
    successfulEntries: number;
    rejectedScans: number;
    duplicateAttempts?: number;
    active: boolean;
    removed?: boolean;
    lastScanAt?: string | null;
  }>;
  entriesByCategory: Array<{
    category: string;
    issued: number;
    checkedIn: number;
    remaining: number;
    cancelled: number;
  }>;
}

/**
 * Compact Firestore `monitoringStats/{eventId}` summary document.
 * Updated atomically alongside ticket issuance, cancellation, and gate verification
 * so live dashboards listen to 1 document instead of scanning entire collections.
 */
export interface MonitoringStatsDocument {
  eventId: string;
  totalTicketsIssued: number;
  totalGuestsCheckedIn: number;
  remainingGuests: number;
  totalCancelledTickets: number;
  totalScanAttempts: number;
  rejectedScans: number;
  duplicateScanAttempts: number;
  byCategory: Record<
    string,
    {
      issued: number;
      checkedIn: number;
      remaining: number;
      cancelled: number;
    }
  >;
  byGate: Record<
    string,
    {
      gateId: string;
      gateName: string;
      successfulEntries: number;
      rejectedScans: number;
      duplicateAttempts: number;
    }
  >;
  byScanner: Record<
    string,
    {
      scannerId: string;
      scannerName: string;
      assignedGateId: string;
      assignedGateName: string;
      successfulEntries: number;
      rejectedScans: number;
      duplicateAttempts: number;
      lastScanAt: string | null;
    }
  >;
  lastScanAt: string | null;
  version: number;
  reconciledAt: string;
  updatedAt: string;
}

export const createBookingRequestSchema = z.object({
  eventId: z.string().min(1),
  ticketTypeId: z.string().min(1),
  quantity: z.coerce
    .number()
    .int()
    .min(1, { message: 'Please select at least 1 ticket.' })
    .max(MAX_TICKETS_PER_BOOKING, {
      message: `Maximum ${MAX_TICKETS_PER_BOOKING} tickets allowed per booking.`,
    }),
  customerName: z
    .string()
    .trim()
    .min(2, { message: 'Full name must be at least 2 characters.' })
    .max(100, { message: 'Full name cannot exceed 100 characters.' }),
  mobileNumber: z.string().trim().min(10, {
    message: 'Please enter a valid 10-digit mobile number.',
  }),
  email: z
    .string()
    .trim()
    .email({ message: 'Please enter a valid email address for ticket delivery.' })
    .max(160),
  guestNames: z
    .array(z.string().trim().max(100))
    .max(MAX_TICKETS_PER_BOOKING)
    .optional(),
  acceptedTerms: z.literal(true, {
    error: 'You must accept the event Terms and Conditions to continue.',
  }),
  idempotencyKey: z.string().max(120).optional(),
});

export type CreateBookingRequest = z.infer<typeof createBookingRequestSchema>;

/**
 * Internal-only extension used strictly by server test harnesses when overriding the 1-booking-per-phone/email lock.
 * Never exposed on the public POST /api/bookings Zod schema.
 */
export type InternalCreateBookingInput = CreateBookingRequest & {
  allowMultipleBookings?: boolean;
};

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
  maxPerOrder: z.coerce.number().int().min(1).max(20).optional(),
  ticketStatus: z.enum(['active', 'sold_out', 'inactive']).optional(),
  qrImage: z.string().min(1).max(500).optional(),
});

export const createScannerRequestSchema = z.object({
  scannerName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160),
  password: z.string().min(6).max(128).optional(),
  assignedGateId: z.string().trim().min(2).max(40),
  assignedGateName: z.string().trim().min(2).max(100),
  allowedAccessCategories: z
    .array(z.string().trim().min(2).max(80))
    .max(30)
    .optional(),
  eventId: z.string().trim().min(1).optional(),
});

export const verifyScanRequestSchema = z.object({
  token: z.string().trim().min(8, {
    message: 'Invalid or empty QR token.',
  }),
  direction: z.enum(['IN', 'OUT']).optional(),
});

/**
 * 8. Firestore `qrBatches/{batchId}` Document
 * Represents an admin-generated bulk guest QR issuance batch across one or more categories.
 */
export interface QrBatchCategorySummary {
  category: string;
  quantity: number;
  guestPrefix: string;
  codePrefix: string;
  tableNumber?: string;
  namedCount?: number;
}

/** Official VVIP table numbers: N-1..N-20 and I-1..I-20 */
export const VVIP_TABLE_NUMBERS: readonly string[] = [
  ...Array.from({ length: 20 }, (_, i) => `N-${i + 1}`),
  ...Array.from({ length: 20 }, (_, i) => `I-${i + 1}`),
];

export function isVvipTableNumber(value: string): boolean {
  return VVIP_TABLE_NUMBERS.includes(value.trim().toUpperCase());
}

export interface QrBatchScanStats {
  scannedCount: number;
  validCount: number;
  cancelledCount: number;
  byCategory: Record<
    string,
    {
      scannedCount: number;
      validCount: number;
      cancelledCount: number;
    }
  >;
}

export type TicketDesignType = 'mobile_pass' | 'lanyard_badge';

export const ticketDesignSchema = z.enum(['mobile_pass', 'lanyard_badge']);

export interface QrBatchDocument {
  batchId: string;
  eventId: string;
  eventName: string;
  label: string;
  notes?: string;
  ticketDesign?: TicketDesignType;
  categories: QrBatchCategorySummary[];
  totalQuantity: number;
  createdByEmail: string;
  status: 'active' | 'cancelled';
  createdAt: string;
  updatedAt: string;
  scanStats?: QrBatchScanStats;
}

export const qrBatchCategoryInputSchema = z.object({
  category: z.string().trim().min(2, { message: 'Category name is required.' }).max(80),
  quantity: z.coerce
    .number()
    .int()
    .min(1, { message: 'Category quantity must be at least 1.' })
    .max(5000, { message: 'Single category cannot exceed 5,000 passes.' }),
  guestPrefix: z.string().trim().max(60).optional(),
  tableNumber: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => v === '' || isVvipTableNumber(v), {
      message: 'Table number must be N-1 to N-20 or I-1 to I-20.',
    })
    .optional(),
  guestNames: z
    .array(z.string().trim().max(80, { message: 'Guest name is too long (max 80).' }))
    .max(5000)
    .optional(),
}).refine(
  (row) => (row.guestNames?.filter((n) => n.length > 0).length ?? 0) <= row.quantity,
  { message: 'More guest names than pass quantity in a category row.' }
);

export const createQrBatchRequestSchema = z
  .object({
    eventId: z.string().trim().min(1).optional(),
    label: z.string().trim().min(2, { message: 'Batch label is required.' }).max(120),
    notes: z.string().trim().max(400).optional(),
    ticketDesign: ticketDesignSchema.optional(),
    categories: z
      .array(qrBatchCategoryInputSchema)
      .min(1, { message: 'Add at least one ticket category.' })
      .max(60),
  })
  .refine(
    (data) => {
      const seen = new Set<string>();
      for (const item of data.categories) {
        const key = `${item.category.trim().toLowerCase()}|${(item.tableNumber || '').toUpperCase()}`;
        if (seen.has(key)) return false;
        seen.add(key);
      }
      return true;
    },
    {
      message:
        'Duplicate category (or same VVIP table) in one batch is not allowed. Combine quantities into a single row or use distinct names/tables.',
    }
  )
  .refine(
    (data) => {
      const total = data.categories.reduce((sum, c) => sum + c.quantity, 0);
      return total >= 1 && total <= 5000;
    },
    { message: 'Total tickets across categories in one batch must be between 1 and 5,000.' }
  );

export type CreateQrBatchRequest = z.infer<typeof createQrBatchRequestSchema>;

// ============================================================================
// 9. TEAM IDENTIFICATION & CATEGORY-BASED ACCESS MANAGEMENT
// ============================================================================

export const DEFAULT_TEAM_ACCESS_CATEGORIES = [
  'Full Access',
  'VIP Access',
  'Stage Access',
  'Backstage Access',
  'Table Lounge Access',
  'General Team Access',
] as const;

export const TEAM_SCANNER_LOCATION_PRESETS: ReadonlyArray<{
  id: string;
  name: string;
  defaultCategories: string[];
}> = [
  {
    id: 'VIP-ENTRANCE',
    name: 'VIP Entrance',
    defaultCategories: ['VIP Access'],
  },
  {
    id: 'STAGE-ENTRANCE',
    name: 'Stage Entrance',
    defaultCategories: ['Stage Access'],
  },
  {
    id: 'BACKSTAGE-ENTRANCE',
    name: 'Backstage Entrance',
    defaultCategories: ['Backstage Access', 'Stage Access'],
  },
  {
    id: 'TABLE-LOUNGE-ENTRANCE',
    name: 'Table Lounge Entrance',
    defaultCategories: ['Table Lounge Access'],
  },
  {
    id: 'GENERAL-TEAM-ENTRANCE',
    name: 'General Team Entrance',
    defaultCategories: [
      'Full Access',
      'General Team Access',
      'VIP Access',
      'Stage Access',
      'Backstage Access',
      'Table Lounge Access',
    ],
  },
] as const;

export type TeamQrStatus = 'active' | 'inactive';
export type TeamScanDirection = 'IN' | 'OUT';
export type TeamPresenceState = 'INSIDE' | 'OUTSIDE';
export type TeamScanOutcome =
  | 'ACCESS_GRANTED'
  | 'ACCESS_DENIED'
  | 'INACTIVE_QR'
  | 'INVALID_QR';
export type TeamScanStatusColor = 'GREEN' | 'RED' | 'YELLOW';

export interface TeamAccessMemberDocument {
  memberId: string;
  eventId: string;
  fullName: string;
  phone: string;
  email?: string;
  roleTitle?: string;
  photoUrl: string;
  accessCategories: string[];
  active: boolean;
  qrStatus: TeamQrStatus;
  qrVersion: number;
  qrTokenHash: string;
  qrTokenEncrypted: string;
  totalEntries: number;
  totalExits: number;
  totalDeniedScans: number;
  currentPresence: TeamPresenceState;
  lastScannedAt: string | null;
  lastScannedLocation: string | null;
  lastScanDirection: TeamScanDirection | null;
  createdByEmail: string;
  createdAt: string;
  updatedAt: string;
}

export type PublicTeamMemberRecord = Omit<
  TeamAccessMemberDocument,
  'qrTokenHash' | 'qrTokenEncrypted'
>;

export interface TeamAccessScanLogDocument {
  scanId: string;
  eventId: string;
  memberId: string | null;
  memberName: string | null;
  memberPhone: string | null;
  memberPhotoUrl: string | null;
  memberRole: string | null;
  memberCategories: string[];
  direction: TeamScanDirection;
  scannerId: string;
  scannerName: string;
  locationId: string;
  locationName: string;
  requiredCategories: string[];
  matchedCategories: string[];
  scanOutcome: TeamScanOutcome;
  statusColor: TeamScanStatusColor;
  message: string;
  entryCountAfter: number | null;
  exitCountAfter: number | null;
  timestamp: string;
}

export interface TeamAccessDashboardStats {
  totalMembers: number;
  activeQrCodes: number;
  inactiveQrCodes: number;
  currentlyInside: number;
  totalScans: number;
  totalSuccessfulEntries: number;
  totalExits: number;
  totalDeniedScans: number;
  totalInvalidOrInactiveScans: number;
  entriesByCategory: Array<{
    category: string;
    memberCount: number;
    entries: number;
    exits: number;
    denied: number;
  }>;
  entriesByLocation: Array<{
    locationId: string;
    locationName: string;
    entries: number;
    exits: number;
    denied: number;
    invalid: number;
  }>;
  availableCategories: string[];
}

export interface VerifyTeamMemberScanResponse {
  scanType: 'team_member';
  valid: boolean;
  statusCode: number;
  scanOutcome: TeamScanOutcome;
  statusColor: TeamScanStatusColor;
  direction: TeamScanDirection;
  message: string;
  rejectionReason: string | null;
  scanId: string;
  timestamp: string;
  scannedLocation: {
    locationId: string;
    locationName: string;
    requiredCategories: string[];
  };
  matchedCategories: string[];
  member?: PublicTeamMemberRecord;
  logEntry: TeamAccessScanLogDocument;
}

export const createTeamMemberRequestSchema = z.object({
  eventId: z.string().trim().min(1).max(120).optional(),
  fullName: z
    .string()
    .trim()
    .min(2, { message: 'Team member full name is required (min 2 characters).' })
    .max(100),
  phone: z
    .string()
    .trim()
    .min(7, { message: 'Contact number must be at least 7 characters.' })
    .max(24),
  email: z
    .string()
    .trim()
    .email({ message: 'Please enter a valid email address.' })
    .max(160)
    .optional()
    .or(z.literal('')),
  roleTitle: z.string().trim().max(100).optional(),
  photoUrl: z.string().trim().max(500).optional(),
  accessCategories: z
    .array(z.string().trim().min(2).max(80))
    .min(1, { message: 'Assign at least one access category.' })
    .max(20),
});

export const updateTeamMemberRequestSchema = z.object({
  memberId: z.string().trim().min(3).max(64),
  action: z
    .enum(['update_profile', 'set_qr_status', 'regenerate_qr'])
    .default('update_profile'),
  fullName: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().min(7).max(24).optional(),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  roleTitle: z.string().trim().max(100).optional(),
  photoUrl: z.string().trim().max(500).optional(),
  accessCategories: z
    .array(z.string().trim().min(2).max(80))
    .min(1)
    .max(20)
    .optional(),
  qrStatus: z.enum(['active', 'inactive']).optional(),
});
