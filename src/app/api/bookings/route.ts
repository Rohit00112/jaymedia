import { connection, NextResponse } from 'next/server';
import {
  MAX_TICKETS_PER_BOOKING,
  createBookingRequestSchema,
  type BookingDocument,
} from '@/lib/ticketing/types';
import {
  TicketingError,
  createPendingBooking,
  getBookingById,
  getConcertBookingPageData,
  getTicketsByBookingId,
  isAuthorizedForBooking,
  releaseExpiredBookings,
  toPublicBookingSummary,
  toPublicTicketRecord,
} from '@/lib/ticketing/repository';
import { calculateTicketPricing } from '@/lib/pricing';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  extractClientIp,
} from '@/lib/security/rateLimit';
import { isValidEntityId } from '@/lib/security/sanitize';

const PRIVATE_NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  'Referrer-Policy': 'no-referrer',
};

export async function GET(request: Request) {
  await connection();
  try {
    const { searchParams } = new URL(request.url);
    const mode = searchParams.get('mode')?.trim();
    const eventId = searchParams.get('eventId')?.trim() || undefined;

    if (mode === 'availability') {
      const { publicTicket, event } = await getConcertBookingPageData(eventId);
      return NextResponse.json({
        eventStatus: event.status,
        ticket: publicTicket,
      });
    }

    if (mode === 'pricing') {
      const quantity = Math.max(
        1,
        Math.min(
          MAX_TICKETS_PER_BOOKING,
          Number(searchParams.get('quantity') || '1') || 1
        )
      );
      const { ticketType, publicTicket } =
        await getConcertBookingPageData(eventId);
      const pricing = calculateTicketPricing(ticketType, quantity);
      return NextResponse.json({
        pricing,
        availableQuantity: publicTicket.availableQuantity,
      });
    }

    const bookingId = searchParams.get('bookingId')?.trim();
    const token =
      request.headers.get('x-booking-token')?.trim() ||
      searchParams.get('token')?.trim();

    if (!bookingId || !isValidEntityId(bookingId)) {
      return NextResponse.json(
        { error: 'Valid bookingId parameter is required.' },
        { status: 400 }
      );
    }

    const clientIp = extractClientIp(request);
    const lookupLimit = checkRateLimit({
      bucket: 'booking-lookup',
      key: clientIp,
      maxRequests: 35,
      windowMs: 5 * 60 * 1000,
    });
    if (!lookupLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many booking lookup requests. Please wait a moment.' },
        {
          status: 429,
          headers: { ...PRIVATE_NO_STORE_HEADERS, ...buildRateLimitHeaders(lookupLimit) },
        }
      );
    }

    await releaseExpiredBookings();
    const booking: BookingDocument | null = await getBookingById(bookingId);

    if (!booking) {
      return NextResponse.json(
        { error: 'Booking record not found.' },
        { status: 404, headers: PRIVATE_NO_STORE_HEADERS }
      );
    }

    if (!isAuthorizedForBooking(booking, { token })) {
      return NextResponse.json(
        { error: 'Unauthorized access to booking details.' },
        { status: 403, headers: PRIVATE_NO_STORE_HEADERS }
      );
    }

    const tickets =
      booking.paymentStatus === 'completed'
        ? (await getTicketsByBookingId(booking.bookingId)).map(
            toPublicTicketRecord
          )
        : [];

    return NextResponse.json(
      {
        booking: toPublicBookingSummary(booking),
        ticket: tickets[0] || null,
        tickets,
      },
      { headers: PRIVATE_NO_STORE_HEADERS }
    );
  } catch (err) {
    console.error('[GET /api/bookings Error]:', err);
    return NextResponse.json(
      { error: 'Unable to load booking information right now.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const clientIp = extractClientIp(request);
    const createLimit = checkRateLimit({
      bucket: 'booking-create',
      key: clientIp,
      maxRequests: 10,
      windowMs: 10 * 60 * 1000,
    });
    if (!createLimit.allowed) {
      return NextResponse.json(
        {
          error:
            'Too many ticket reservation attempts from your network. Please wait a few minutes and try again.',
        },
        {
          status: 429,
          headers: { ...PRIVATE_NO_STORE_HEADERS, ...buildRateLimitHeaders(createLimit) },
        }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = createBookingRequestSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            'Please check your booking details and try again.',
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const { booking, reusedExisting } = await createPendingBooking(parsed.data);

    return NextResponse.json(
      {
        success: true,
        reusedExisting,
        booking: toPublicBookingSummary(booking),
        accessToken: booking.accessToken,
      },
      {
        status: reusedExisting ? 200 : 201,
        headers: PRIVATE_NO_STORE_HEADERS,
      }
    );
  } catch (err) {
    if (err instanceof TicketingError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          ...(err.field ? { field: err.field } : {}),
        },
        { status: err.statusCode }
      );
    }
    console.error('[POST /api/bookings Error]:', err);
    return NextResponse.json(
      { error: 'Unable to create ticket reservation. Please try again.' },
      { status: 500 }
    );
  }
}
