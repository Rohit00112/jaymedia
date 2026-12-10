import { connection, NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { verifyAdminRequest } from '@/lib/backend/auth';
import { isValidEntityId } from '@/lib/security/sanitize';
import {
  getQrBatchById,
  getQrBatchTickets,
  TicketingError,
} from '@/lib/ticketing/repository';
import {
  generateCompactQrGridPdf,
  generateConcertBookingPdf,
  resolveRawTokenForTicket,
} from '@/lib/pdfTicket';
import { createZipArchive, type ZipEntryInput } from '@/lib/zipExport';

function sanitizeFileSegment(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'GENERAL';
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ batchId: string }> }
) {
  await connection();

  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const { batchId } = await params;
    if (!isValidEntityId(batchId)) {
      return NextResponse.json({ error: 'Invalid batchId.' }, { status: 400 });
    }
    const { searchParams } = new URL(request.url);
    const format = (searchParams.get('format') || 'ticket_pdf').trim().toLowerCase();
    const category = searchParams.get('category')?.trim() || undefined;

    const batch = await getQrBatchById(batchId);
    if (!batch) {
      return NextResponse.json({ error: 'QR batch not found.' }, { status: 404 });
    }

    const tickets = await getQrBatchTickets(batchId, category);
    if (tickets.length === 0) {
      return NextResponse.json(
        { error: 'No tickets found for this batch/category filter.' },
        { status: 404 }
      );
    }

    const categorySlug = category ? `-${sanitizeFileSegment(category)}` : '-ALL';

    if (format === 'csv') {
      const header = [
        'Ticket ID',
        'Batch ID',
        'Category',
        'Sequence',
        'Guest Label',
        'Status',
        'Checked In At',
        'Gate',
        'QR Payload Token',
      ].join(',');

      const rows = tickets.map((t) => {
        const rawToken = resolveRawTokenForTicket(t);
        return [
          escapeCsvCell(t.ticketId),
          escapeCsvCell(batchId),
          escapeCsvCell(t.ticketCategory),
          escapeCsvCell(t.guestNumber),
          escapeCsvCell(t.guestName),
          escapeCsvCell(t.ticketStatus),
          escapeCsvCell(t.checkedInAt || ''),
          escapeCsvCell(t.gateName || t.gateId || ''),
          escapeCsvCell(rawToken),
        ].join(',');
      });

      const csvContent = `${header}\n${rows.join('\n')}\n`;
      return new Response(csvContent, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="JAY-MEDIA-${batchId}${categorySlug}.csv"`,
          'Cache-Control': 'no-store, max-age=0',
        },
      });
    }

    if (format === 'zip') {
      const entries: ZipEntryInput[] = [];
      const manifestLines: string[] = [
        'Ticket ID,Category,Guest Label,Status,File Path,QR Payload Token',
      ];

      const CHUNK = 50;
      for (let i = 0; i < tickets.length; i += CHUNK) {
        const slice = tickets.slice(i, i + CHUNK);
        const generated = await Promise.all(
          slice.map(async (ticket) => {
            const rawToken = resolveRawTokenForTicket(ticket);
            const png = await QRCode.toBuffer(rawToken, {
              type: 'png',
              errorCorrectionLevel: 'H',
              margin: 2,
              width: 420,
              color: {
                dark: '#0F172A',
                light: '#FFFFFF',
              },
            });
            const folder = sanitizeFileSegment(ticket.ticketCategory);
            const filePath = `${folder}/${ticket.ticketId}.png`;
            return { ticket, rawToken, png, filePath };
          })
        );

        for (const item of generated) {
          entries.push({
            path: item.filePath,
            data: new Uint8Array(item.png),
          });
          manifestLines.push(
            [
              escapeCsvCell(item.ticket.ticketId),
              escapeCsvCell(item.ticket.ticketCategory),
              escapeCsvCell(item.ticket.guestName),
              escapeCsvCell(item.ticket.ticketStatus),
              escapeCsvCell(item.filePath),
              escapeCsvCell(item.rawToken),
            ].join(',')
          );
        }
      }

      entries.push({
        path: 'manifest.csv',
        data: new TextEncoder().encode(`${manifestLines.join('\n')}\n`),
      });

      const zipBytes = createZipArchive(entries);
      return new Response(Buffer.from(zipBytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="JAY-MEDIA-${batchId}${categorySlug}-QR-PNGs.zip"`,
          'Cache-Control': 'no-store, max-age=0',
        },
      });
    }

    if (format === 'grid_pdf') {
      const gridBytes = await generateCompactQrGridPdf(tickets);
      return new Response(Buffer.from(gridBytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="JAY-MEDIA-${batchId}${categorySlug}-PrintSheet.pdf"`,
          'Cache-Control': 'no-store, max-age=0',
        },
      });
    }

    // Default: Compact individual concert pass PDF (560 x 320 pt per pass)
    const pdfBytes = await generateConcertBookingPdf(tickets);
    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="JAY-MEDIA-${batchId}${categorySlug}-Tickets.pdf"`,
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[GET /api/admin/qr-batches/[batchId]/export] Error:', error);
    return NextResponse.json(
      { error: 'Failed to export QR batch.' },
      { status: 500 }
    );
  }
}
