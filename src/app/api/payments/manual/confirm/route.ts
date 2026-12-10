import { NextResponse } from 'next/server';
import {
  TicketingError,
  getBookingById,
  isAuthorizedForBooking,
  submitManualQrBooking,
  toPublicBookingSummary,
} from '@/lib/ticketing/repository';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  extractClientIp,
} from '@/lib/security/rateLimit';
import { isValidEntityId } from '@/lib/security/sanitize';

/**
 * POST /api/payments/manual/confirm
 * Called when the user scans the official JAY MEDIA Fonepay QR and clicks "Continue".
 * Permanently locks the 1-ticket limit on phone & email and marks the booking as submitted
 * so the JAY MEDIA team can verify payment, contact the customer, and email the ticket.
 */
export async function POST(request: Request) {
  try {
    const clientIp = extractClientIp(request);
    const rate = checkRateLimit({
      bucket: 'manual-confirm',
      key: clientIp,
      maxRequests: 12,
      windowMs: 10 * 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Too many confirmation attempts. Please wait a few minutes.' },
        { status: 429, headers: buildRateLimitHeaders(rate) }
      );
    }

    const body = await request.json().catch(() => ({}));
    const bookingId =
      typeof body?.bookingId === 'string' ? body.bookingId.trim() : '';
    const accessToken =
      request.headers.get('x-booking-token')?.trim() ||
      (typeof body?.accessToken === 'string' ? body.accessToken.trim() : '');
    const paymentRemarks =
      typeof body?.paymentRemarks === 'string'
        ? body.paymentRemarks.trim().slice(0, 120)
        : undefined;

    if (!bookingId || !isValidEntityId(bookingId) || !accessToken) {
      return NextResponse.json(
        { error: 'Valid booking reference and authorization token are required.' },
        { status: 400 }
      );
    }

    const existing = await getBookingById(bookingId);
    if (!existing) {
      return NextResponse.json(
        { error: 'Booking record not found.' },
        { status: 404 }
      );
    }

    if (!isAuthorizedForBooking(existing, { token: accessToken })) {
      return NextResponse.json(
        { error: 'Unauthorized booking confirmation request.' },
        { status: 403 }
      );
    }

    const { booking, payment } = await submitManualQrBooking({
      bookingId: existing.bookingId,
      paymentRemarks,
    });

    return NextResponse.json({
      success: true,
      message:
        'Our team will contact you and send your tickets through email.',
      booking: toPublicBookingSummary(booking),
      paymentStatus: payment.paymentStatus,
    });
  } catch (err) {
    if (err instanceof TicketingError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    console.error('[POST /api/payments/manual/confirm Error]:', err);
    return NextResponse.json(
      { error: 'Unable to submit your booking right now. Please try again.' },
      { status: 500 }
    );
  }
}
