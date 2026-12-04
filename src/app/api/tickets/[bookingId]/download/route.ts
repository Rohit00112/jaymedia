import { connection, NextResponse } from 'next/server';
import {
  getBookingById,
  getTicketByBookingId,
  isAuthorizedForBooking,
} from '@/lib/ticketing/repository';
import { generateConcertTicketPdf } from '@/lib/pdfTicket';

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
        { error: 'Booking not found.' },
        { status: 404 }
      );
    }

    if (!isAuthorizedForBooking(booking, { token })) {
      return NextResponse.json(
        { error: 'Unauthorized PDF ticket download request.' },
        { status: 403 }
      );
    }

    if (booking.paymentStatus !== 'completed') {
      return NextResponse.json(
        {
          error:
            'Tickets are dispatched by email after JAY MEDIA payment verification.',
        },
        { status: 402 }
      );
    }

    const ticket = await getTicketByBookingId(booking.bookingId);
    if (!ticket) {
      return NextResponse.json(
        { error: 'Ticket record not found.' },
        { status: 404 }
      );
    }

    const pdfBytes = await generateConcertTicketPdf(ticket);

    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="JAY-MEDIA-${ticket.ticketId}.pdf"`,
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (err) {
    console.error('[GET /api/tickets/[bookingId]/download Error]:', err);
    return NextResponse.json(
      { error: 'Failed to generate downloadable PDF ticket.' },
      { status: 500 }
    );
  }
}
