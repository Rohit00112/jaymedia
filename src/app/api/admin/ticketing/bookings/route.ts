import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import {
  TicketingError,
  approveManualBookingByAdmin,
  expireOrCancelBooking,
  getAdminTicketingOverview,
  toPublicBookingSummary,
} from '@/lib/ticketing/repository';
import { sendVerifiedTicketEmail } from '@/lib/email';

export async function GET(request: Request) {
  await connection();
  const auth = await verifyAdminRequest(request);
  if (!auth.authenticated) {
    return NextResponse.json(
      { error: auth.error || 'Unauthorized administrator access.' },
      { status: 401 }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId')?.trim() || undefined;
    const overview = await getAdminTicketingOverview(eventId);
    return NextResponse.json({
      bookings: overview.bookings,
      payments: overview.payments,
      metrics: overview.metrics,
    });
  } catch (err) {
    console.error('[GET /api/admin/ticketing/bookings Error]:', err);
    return NextResponse.json(
      { error: 'Unable to load bookings and revenue data.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const auth = await verifyAdminRequest(request);
  if (!auth.authenticated) {
    return NextResponse.json(
      { error: auth.error || 'Unauthorized administrator access.' },
      { status: 401 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const bookingId =
      typeof body?.bookingId === 'string' ? body.bookingId.trim() : '';
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    const transactionReference =
      typeof body?.transactionReference === 'string'
        ? body.transactionReference.trim()
        : undefined;

    if (!bookingId || !action) {
      return NextResponse.json(
        { error: 'bookingId and action are required.' },
        { status: 400 }
      );
    }

    if (action === 'approve_and_send_ticket') {
      const confirmed = await approveManualBookingByAdmin({
        bookingId,
        transactionReference,
      });
      const emailResult = await sendVerifiedTicketEmail(confirmed.ticket);

      return NextResponse.json({
        success: true,
        booking: toPublicBookingSummary(confirmed.booking),
        ticket: confirmed.ticket,
        emailResult,
      });
    }

    if (action === 'cancel') {
      const cancelled = await expireOrCancelBooking({
        bookingId,
        reason: 'cancelled',
      });
      return NextResponse.json({
        success: true,
        booking: cancelled ? toPublicBookingSummary(cancelled) : null,
      });
    }

    return NextResponse.json(
      { error: 'Unsupported action. Use approve_and_send_ticket or cancel.' },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof TicketingError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    console.error('[POST /api/admin/ticketing/bookings Error]:', err);
    return NextResponse.json(
      { error: 'Unable to process booking action.' },
      { status: 500 }
    );
  }
}
