import { connection, NextResponse } from 'next/server';
import {
  getBookingById,
  getTicketByBookingId,
  isAuthorizedForBooking,
  toPublicBookingSummary,
} from '@/lib/ticketing/repository';
import { generateQrCodeDataUrl } from '@/lib/pdfTicket';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ bookingId: string }> }
) {
  await connection();
  try {
    const { bookingId } = await params;
    const { searchParams } = new URL(request.url);
    const token = searchParams.get('token')?.trim();

    const booking = await getBookingById(bookingId);
    if (!booking) {
      return NextResponse.json(
        { error: 'Booking record not found.' },
        { status: 404 }
      );
    }

    if (!isAuthorizedForBooking(booking, { token })) {
      return NextResponse.json(
        { error: 'Unauthorized ticket access.' },
        { status: 403 }
      );
    }

    if (booking.paymentStatus !== 'completed') {
      return NextResponse.json(
        {
          error:
            'Our team will contact you and send your tickets through email once payment verification is complete.',
        },
        { status: 402 }
      );
    }

    const ticket = await getTicketByBookingId(booking.bookingId);
    if (!ticket) {
      return NextResponse.json(
        { error: 'Verified ticket record not found.' },
        { status: 404 }
      );
    }

    const qrDataUrl = await generateQrCodeDataUrl(ticket.qrCode);

    return NextResponse.json({
      booking: toPublicBookingSummary(booking),
      ticket,
      qrDataUrl,
    });
  } catch (err) {
    console.error('[GET /api/tickets/[bookingId] Error]:', err);
    return NextResponse.json(
      { error: 'Unable to retrieve ticket details.' },
      { status: 500 }
    );
  }
}
