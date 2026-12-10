import { connection, NextResponse } from 'next/server';
import {
  getBookingById,
  getTicketsByBookingId,
  isAuthorizedForBooking,
  toPublicBookingSummary,
  toPublicTicketRecord,
} from '@/lib/ticketing/repository';
import { decryptQrTokenFromStorage } from '@/lib/ticketing/qrToken';
import { generateQrCodeDataUrl } from '@/lib/pdfTicket';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  extractClientIp,
} from '@/lib/security/rateLimit';
import { isValidEntityId } from '@/lib/security/sanitize';

const TICKET_NO_STORE_HEADERS = {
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
      bucket: 'ticket-preview',
      key: clientIp,
      maxRequests: 30,
      windowMs: 5 * 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Too many ticket preview requests.' },
        {
          status: 429,
          headers: { ...TICKET_NO_STORE_HEADERS, ...buildRateLimitHeaders(rate) },
        }
      );
    }

    const { bookingId } = await params;
    if (!isValidEntityId(bookingId)) {
      return NextResponse.json(
        { error: 'Invalid booking reference.' },
        { status: 400, headers: TICKET_NO_STORE_HEADERS }
      );
    }

    const { searchParams } = new URL(request.url);
    const token =
      request.headers.get('x-booking-token')?.trim() ||
      searchParams.get('token')?.trim();

    const booking = await getBookingById(bookingId);
    if (!booking) {
      return NextResponse.json(
        { error: 'Booking record not found.' },
        { status: 404, headers: TICKET_NO_STORE_HEADERS }
      );
    }

    if (!isAuthorizedForBooking(booking, { token })) {
      return NextResponse.json(
        { error: 'Unauthorized ticket access.' },
        { status: 403, headers: TICKET_NO_STORE_HEADERS }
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

    const tickets = await getTicketsByBookingId(booking.bookingId);
    if (tickets.length === 0) {
      return NextResponse.json(
        { error: 'Verified ticket records not found.' },
        { status: 404 }
      );
    }

    const ticketPreviews = await Promise.all(
      tickets.map(async (t) => {
        let rawToken = t.qrCode || t.ticketId;
        if (t.qrTokenEncrypted) {
          try {
            rawToken = decryptQrTokenFromStorage(t.qrTokenEncrypted);
          } catch {
            // fallback
          }
        }
        return {
          ...toPublicTicketRecord(t),
          qrDataUrl: await generateQrCodeDataUrl(rawToken),
        };
      })
    );

    return NextResponse.json({
      booking: toPublicBookingSummary(booking),
      ticket: ticketPreviews[0],
      tickets: ticketPreviews,
      qrDataUrl: ticketPreviews[0].qrDataUrl,
    });
  } catch (err) {
    console.error('[GET /api/tickets/[bookingId] Error]:', err);
    return NextResponse.json(
      { error: 'Unable to retrieve ticket details.' },
      { status: 500 }
    );
  }
}
