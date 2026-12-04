import { NextResponse } from 'next/server';
import {
  getBookingById,
  getTicketByBookingId,
  isAuthorizedForBooking,
} from '@/lib/ticketing/repository';
import { sendVerifiedTicketEmail } from '@/lib/email';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ bookingId: string }> }
) {
  try {
    const { bookingId } = await params;
    const body = await request.json().catch(() => ({}));
    const token =
      typeof body?.accessToken === 'string' ? body.accessToken.trim() : null;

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

    const ticket = await getTicketByBookingId(booking.bookingId);
    if (!ticket) {
      return NextResponse.json(
        { error: 'Verified ticket not found.' },
        { status: 404 }
      );
    }

    const result = await sendVerifiedTicketEmail(ticket);
    return NextResponse.json(result, { status: result.sent ? 200 : 503 });
  } catch (err) {
    console.error('[POST /api/tickets/[bookingId]/email Error]:', err);
    return NextResponse.json(
      { sent: false, error: 'Unable to dispatch ticket email.' },
      { status: 500 }
    );
  }
}
