import { connection, NextResponse } from 'next/server';
import {
  createBookingRequestSchema,
  type BookingDocument,
} from '@/lib/ticketing/types';
import {
  TicketingError,
  createPendingBooking,
  getBookingById,
  getConcertBookingPageData,
  getTicketByBookingId,
  isAuthorizedForBooking,
  releaseExpiredBookings,
  toPublicBookingSummary,
} from '@/lib/ticketing/repository';
import { calculateTicketPricing } from '@/lib/pricing';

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
      const { ticketType, publicTicket } =
        await getConcertBookingPageData(eventId);
      const pricing = calculateTicketPricing(ticketType, 1);
      return NextResponse.json({
        pricing,
        availableQuantity: publicTicket.availableQuantity,
      });
    }

    const bookingId = searchParams.get('bookingId')?.trim();
    const token = searchParams.get('token')?.trim();

    if (!bookingId) {
      return NextResponse.json(
        { error: 'Missing bookingId parameter.' },
        { status: 400 }
      );
    }

    await releaseExpiredBookings();
    const booking: BookingDocument | null = await getBookingById(bookingId);

    if (!booking) {
      return NextResponse.json(
        { error: 'Booking record not found.' },
        { status: 404 }
      );
    }

    if (!isAuthorizedForBooking(booking, { token })) {
      return NextResponse.json(
        { error: 'Unauthorized access to booking details.' },
        { status: 403 }
      );
    }

    const ticket =
      booking.paymentStatus === 'completed'
        ? await getTicketByBookingId(booking.bookingId)
        : null;

    return NextResponse.json({
      booking: toPublicBookingSummary(booking),
      ticket,
    });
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
    const body = await request.json();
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
      { status: reusedExisting ? 200 : 201 }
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
