import { NextResponse } from 'next/server';
import {
  getBookingById,
  getTicketsByBookingId,
  isAuthorizedForBooking,
} from '@/lib/ticketing/repository';
import { sendVerifiedBookingTicketsEmail } from '@/lib/email';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  extractClientIp,
} from '@/lib/security/rateLimit';
import { isValidEntityId } from '@/lib/security/sanitize';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ bookingId: string }> }
) {
  try {
    const clientIp = extractClientIp(request);
    const rate = checkRateLimit({
      bucket: 'ticket-email',
      key: clientIp,
      maxRequests: 6,
      windowMs: 10 * 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { sent: false, error: 'Too many ticket email requests. Please wait a few minutes.' },
        { status: 429, headers: buildRateLimitHeaders(rate) }
      );
    }

    const { bookingId } = await params;
    if (!isValidEntityId(bookingId)) {
      return NextResponse.json(
        { sent: false, error: 'Invalid booking reference.' },
        { status: 400 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const token =
      request.headers.get('x-booking-token')?.trim() ||
      (typeof body?.accessToken === 'string' ? body.accessToken.trim() : null);

    const booking = await getBookingById(bookingId);
    if (!booking) {
      return NextResponse.json(
        { error: 'Booking not found.' },
        { status: 404 }
      );
    }

    if (!isAuthorizedForBooking(booking, { token })) {
      return NextResponse.json(
        { error: 'Unauthorized email delivery request.' },
        { status: 403 }
      );
    }

    if (booking.paymentStatus !== 'completed') {
      return NextResponse.json(
        {
          error:
            'Ticket emails are dispatched once JAY MEDIA verifies your payment.',
        },
        { status: 402 }
      );
    }

    const tickets = await getTicketsByBookingId(booking.bookingId);
    if (tickets.length === 0) {
      return NextResponse.json(
        { error: 'Verified tickets not found.' },
        { status: 404 }
      );
    }

    const result = await sendVerifiedBookingTicketsEmail(tickets);
    return NextResponse.json(result, { status: result.sent ? 200 : 503 });
  } catch (err) {
    console.error('[POST /api/tickets/[bookingId]/email Error]:', err);
    return NextResponse.json(
      { sent: false, error: 'Unable to dispatch ticket email.' },
      { status: 500 }
    );
  }
}
