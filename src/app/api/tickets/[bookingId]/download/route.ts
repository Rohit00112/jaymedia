import { connection, NextResponse } from 'next/server';
import {
  getBookingById,
  getTicketsByBookingId,
  isAuthorizedForBooking,
} from '@/lib/ticketing/repository';
import { generateConcertBookingPdf } from '@/lib/pdfTicket';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  extractClientIp,
} from '@/lib/security/rateLimit';
import { isValidEntityId, sanitizeHeaderFilename } from '@/lib/security/sanitize';

const DOWNLOAD_SECURITY_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  'Referrer-Policy': 'no-referrer',
};

export async function GET(
  request: Request,
  { params }: { params: Promise<{ bookingId: string }> }
) {
  await connection();
  try {
    const clientIp = extractClientIp(request);
    const rate = checkRateLimit({
      bucket: 'ticket-download',
      key: clientIp,
      maxRequests: 20,
      windowMs: 5 * 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Too many ticket download requests.' },
        {
          status: 429,
          headers: { ...DOWNLOAD_SECURITY_HEADERS, ...buildRateLimitHeaders(rate) },
        }
      );
    }

    const { bookingId } = await params;
    if (!isValidEntityId(bookingId)) {
      return NextResponse.json(
        { error: 'Invalid booking reference.' },
        { status: 400, headers: DOWNLOAD_SECURITY_HEADERS }
      );
    }

    const { searchParams } = new URL(request.url);
    const token =
      request.headers.get('x-booking-token')?.trim() ||
      searchParams.get('token')?.trim();

    const booking = await getBookingById(bookingId);
    if (!booking) {
      return NextResponse.json(
        { error: 'Booking not found.' },
        { status: 404, headers: DOWNLOAD_SECURITY_HEADERS }
      );
    }

    if (!isAuthorizedForBooking(booking, { token })) {
      return NextResponse.json(
        { error: 'Unauthorized PDF ticket download request.' },
        { status: 403, headers: DOWNLOAD_SECURITY_HEADERS }
      );
    }

    if (booking.paymentStatus !== 'completed') {
      return NextResponse.json(
        {
          error:
            'Tickets are dispatched by email after JAY MEDIA payment verification.',
        },
        { status: 402, headers: DOWNLOAD_SECURITY_HEADERS }
      );
    }

    const tickets = await getTicketsByBookingId(booking.bookingId);
    if (tickets.length === 0) {
      return NextResponse.json(
        { error: 'Ticket records not found.' },
        { status: 404, headers: DOWNLOAD_SECURITY_HEADERS }
      );
    }

    const designParam = searchParams.get('design')?.trim().toLowerCase();
    const design =
      designParam === 'lanyard_badge' ? 'lanyard_badge' : 'mobile_pass';
    const pdfBytes = await generateConcertBookingPdf(tickets, undefined, {
      assetBaseUrl: new URL(request.url).origin,
      design,
    });
    const safeBookingId = sanitizeHeaderFilename(booking.bookingId, 'BOOKING');
    const fileTag = design === 'lanyard_badge' ? 'LanyardPasses' : 'MobileTickets';

    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="JAY-MEDIA-${safeBookingId}-${fileTag}.pdf"`,
        ...DOWNLOAD_SECURITY_HEADERS,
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
