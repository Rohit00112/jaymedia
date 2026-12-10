import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import {
  TicketingError,
  approveManualBookingByAdmin,
  cancelIndividualTicket,
  expireOrCancelBooking,
  getAdminTicketingOverview,
  isQuotaFallbackActive,
  toPublicBookingSummary,
  toPublicTicketRecord,
  updateTicketGuestName,
} from '@/lib/ticketing/repository';
import { sendVerifiedBookingTicketsEmail } from '@/lib/email';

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
      ticketsByBooking: overview.ticketsByBooking,
      payments: overview.payments,
      metrics: overview.metrics,
      storageMode: isQuotaFallbackActive() ? 'local_quota_fallback' : 'firestore',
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
    const ticketId =
      typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
    const guestName =
      typeof body?.guestName === 'string' ? body.guestName.trim() : '';
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    const transactionReference =
      typeof body?.transactionReference === 'string'
        ? body.transactionReference.trim()
        : undefined;

    if (!action) {
      return NextResponse.json(
        { error: 'action is required.' },
        { status: 400 }
      );
    }

    if (action === 'cancel_ticket') {
      if (!ticketId) {
        return NextResponse.json(
          { error: 'ticketId is required for cancel_ticket.' },
          { status: 400 }
        );
      }
      const updatedTicket = await cancelIndividualTicket(ticketId);
      if (!updatedTicket) {
        return NextResponse.json(
          { error: 'Ticket not found.' },
          { status: 404 }
        );
      }
      return NextResponse.json({
        success: true,
        ticket: toPublicTicketRecord(updatedTicket),
      });
    }

    if (action === 'update_guest_name') {
      if (!ticketId || guestName.length < 2) {
        return NextResponse.json(
          { error: 'ticketId and a valid guestName are required.' },
          { status: 400 }
        );
      }
      const updatedTicket = await updateTicketGuestName(ticketId, guestName);
      if (!updatedTicket) {
        return NextResponse.json(
          { error: 'Ticket not found.' },
          { status: 404 }
        );
      }
      return NextResponse.json({
        success: true,
        ticket: toPublicTicketRecord(updatedTicket),
      });
    }

    if (!bookingId) {
      return NextResponse.json(
        { error: 'bookingId is required.' },
        { status: 400 }
      );
    }

    if (action === 'approve_and_send_ticket') {
      const confirmed = await approveManualBookingByAdmin({
        bookingId,
        transactionReference,
      });
      const emailResult = await sendVerifiedBookingTicketsEmail(
        confirmed.tickets,
        confirmed.issuedWithTokens
      );

      return NextResponse.json({
        success: true,
        booking: toPublicBookingSummary(confirmed.booking),
        ticket: confirmed.ticket ? toPublicTicketRecord(confirmed.ticket) : null,
        tickets: confirmed.tickets.map(toPublicTicketRecord),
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
