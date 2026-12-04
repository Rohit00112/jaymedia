import { NextResponse } from 'next/server';
import {
  expireOrCancelBooking,
  getBookingById,
  isAuthorizedForBooking,
  toPublicBookingSummary,
} from '@/lib/ticketing/repository';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ bookingId: string }> }
) {
  try {
    const { bookingId } = await params;
    const body = await request.json().catch(() => ({}));
    const token =
      typeof body?.accessToken === 'string' ? body.accessToken.trim() : null;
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
