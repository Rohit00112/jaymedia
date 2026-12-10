import { NextResponse } from 'next/server';
import {
  expireOrCancelBooking,
  getBookingById,
  isAuthorizedForBooking,
  toPublicBookingSummary,
} from '@/lib/ticketing/repository';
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
      bucket: 'booking-expire',
      key: clientIp,
      maxRequests: 20,
      windowMs: 5 * 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Too many booking release requests. Please wait a moment.' },
        { status: 429, headers: buildRateLimitHeaders(rate) }
      );
    }

    const { bookingId } = await params;
    if (!isValidEntityId(bookingId)) {
      return NextResponse.json({ error: 'Invalid booking reference.' }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const token =
      request.headers.get('x-booking-token')?.trim() ||
      (typeof body?.accessToken === 'string' ? body.accessToken.trim() : null);
    const reason = body?.reason === 'cancelled' ? 'cancelled' : 'expired';

    const existing = await getBookingById(bookingId);
    if (!existing) {
      return NextResponse.json(
        { error: 'Booking not found.' },
        { status: 404 }
      );
    }

    if (!isAuthorizedForBooking(existing, { token })) {
      return NextResponse.json(
        { error: 'Unauthorized booking release request.' },
        { status: 403 }
      );
    }

    const updated = await expireOrCancelBooking({
      bookingId: existing.bookingId,
      reason,
    });

    return NextResponse.json({
      success: true,
      booking: updated ? toPublicBookingSummary(updated) : null,
    });
  } catch (err) {
    console.error('[POST /api/bookings/[bookingId]/expire Error]:', err);
    return NextResponse.json(
      { error: 'Unable to release booking hold.' },
      { status: 500 }
    );
  }
}
