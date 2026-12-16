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

const MAX_PDF_EXPORT_COUNT = 500;
const MAX_ZIP_EXPORT_COUNT = 400;

function sanitizeFileSegment(input: string): string {
  return (
    input
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'GENERAL'
  );
}

/**
 * Escapes CSV cells and neutralizes spreadsheet formula injection (leading =, +, -, @, tab, CR).
 */
function escapeCsvCell(value: string | number): string {
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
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
      return NextResponse.json(
        { error: auth.error ?? 'Unauthorized' },
        { status: 401 }
      );
    }

    const { batchId } = await params;
    if (!isValidEntityId(batchId)) {
      return NextResponse.json({ error: 'Invalid batchId.' }, { status: 400 });
    }
    const url = new URL(request.url);
    const { searchParams } = url;
    const format = (searchParams.get('format') || 'ticket_pdf')
      .trim()
      .toLowerCase();
    const targetFormat = (
      searchParams.get('target') ||
      searchParams.get('targetFormat') ||
      format
    )
      .trim()
      .toLowerCase();
    const category = searchParams.get('category')?.trim() || undefined;
    const statusFilter = (searchParams.get('status') || 'all')
      .trim()
      .toLowerCase();
    const ticketIdFilter = searchParams.get('ticketId')?.trim() || undefined;
    const includeTokens = searchParams.get('includeTokens') === '1';

    const rawOffset = Number.parseInt(searchParams.get('offset') || '0', 10);
    const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;
    const rawLimit = Number.parseInt(searchParams.get('limit') || '0', 10);
    const requestedLimit =
      Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 0;

    if (ticketIdFilter && !isValidEntityId(ticketIdFilter)) {
      return NextResponse.json({ error: 'Invalid ticketId.' }, { status: 400 });
    }

    const batch = await getQrBatchById(batchId);
    if (!batch) {
      return NextResponse.json(
        { error: 'QR batch not found.' },
        { status: 404 }
      );
    }

    let tickets = await getQrBatchTickets(batchId, category);
    if (ticketIdFilter) {
      tickets = tickets.filter((t) => t.ticketId === ticketIdFilter);
    } else if (statusFilter === 'valid') {
      tickets = tickets.filter((t) => t.ticketStatus === 'valid');
    } else if (statusFilter === 'used') {
      tickets = tickets.filter((t) => t.ticketStatus === 'used');
    } else if (statusFilter === 'cancelled') {
      tickets = tickets.filter((t) => t.ticketStatus === 'cancelled');
    }

    if (tickets.length === 0) {
      return NextResponse.json(
        { error: 'No tickets match this batch/category/status filter.' },
        { status: 404 }
      );
    }

    const effectiveFormat = format === 'payload' ? targetFormat : format;
    const totalMatching = tickets.length;
    const maxForFormat =
      effectiveFormat === 'zip'
        ? MAX_ZIP_EXPORT_COUNT
        : effectiveFormat === 'csv'
        ? totalMatching
        : MAX_PDF_EXPORT_COUNT;

    const effectiveLimit =
      requestedLimit > 0
        ? Math.min(requestedLimit, maxForFormat)
        : effectiveFormat === 'csv'
        ? totalMatching
        : Math.min(totalMatching - offset, maxForFormat);

    if (offset >= totalMatching) {
      return NextResponse.json(
        { error: 'Export offset exceeds matching ticket count.' },
        { status: 400 }
      );
    }

    const sliceTickets = tickets.slice(offset, offset + effectiveLimit);
    const isChunked = offset > 0 || sliceTickets.length < totalMatching;
    const rangeSuffix = isChunked
      ? `-PART_${offset + 1}_to_${offset + sliceTickets.length}`
      : '';
    const categorySlug = ticketIdFilter
      ? `-${sanitizeFileSegment(ticketIdFilter)}`
      : category
      ? `-${sanitizeFileSegment(category)}`
      : '-ALL';
    const statusSlug = statusFilter === 'valid' ? '-VALID' : '';

    const commonHeaders = {
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Referrer-Policy': 'no-referrer',
      'X-Export-Total': String(totalMatching),
      'X-Export-Offset': String(offset),
      'X-Export-Count': String(sliceTickets.length),
    };

    const designParam = (searchParams.get('design') || '').trim().toLowerCase();
    const explicitDesign =
      effectiveFormat === 'lanyard_badge' || designParam === 'lanyard_badge'
        ? 'lanyard_badge'
        : effectiveFormat === 'mobile_pass' || designParam === 'mobile_pass'
        ? 'mobile_pass'
        : null;
    const resolvedDesign =
      explicitDesign ??
      (batch.ticketDesign === 'lanyard_badge' ? 'lanyard_badge' : 'mobile_pass');
    const designFileTag =
      resolvedDesign === 'lanyard_badge' ? 'LanyardBadges' : 'MobilePasses';

    // Lightweight JSON payload for client-side PDF/ZIP rendering (stays well under Cloudflare Workers CPU limits)
    if (format === 'payload') {
      const entries = sliceTickets.map((ticket) => {
        const rawToken = resolveRawTokenForTicket(ticket);
        const { qrTokenEncrypted: _omitEncrypted, ...sanitizedTicket } = ticket;
        void _omitEncrypted;
        return {
          ticket: sanitizedTicket,
          rawToken,
        };
      });

      const filename =
        effectiveFormat === 'zip'
          ? `JAY-MEDIA-${batchId}${categorySlug}${statusSlug}${rangeSuffix}-QR-PNGs.zip`
          : effectiveFormat === 'grid_pdf'
          ? `JAY-MEDIA-${batchId}${categorySlug}${statusSlug}${rangeSuffix}-PrintSheet.pdf`
          : `JAY-MEDIA-${batchId}${categorySlug}${statusSlug}${rangeSuffix}-${designFileTag}.pdf`;

      return NextResponse.json(
        {
          batchId,
          targetFormat: effectiveFormat,
          design: resolvedDesign,
          filename,
          totalMatching,
          offset,
          count: entries.length,
          entries,
        },
        {
          status: 200,
          headers: commonHeaders,
        }
      );
    }

    if (format === 'csv') {
      const headerCols = [
        'Ticket ID',
        'Batch ID',
        'Category',
        'Table Number',
        'Category Sequence',
        'Guest Label',
        'Custom Guest Name',
        'Status',
        'Checked In At',
        'Gate',
        'Checked In By',
        ...(includeTokens ? ['QR Payload Token'] : []),
      ];

      const rows = sliceTickets.map((t) => {
        const base = [
          escapeCsvCell(t.ticketId),
          escapeCsvCell(batchId),
          escapeCsvCell(t.ticketCategory),
          escapeCsvCell(t.tableNumber || ''),
          escapeCsvCell(t.categorySequence ?? t.guestNumber),
          escapeCsvCell(t.guestName),
          escapeCsvCell(t.customGuestName || ''),
          escapeCsvCell(t.ticketStatus),
          escapeCsvCell(t.checkedInAt || ''),
          escapeCsvCell(t.gateName || t.gateId || ''),
          escapeCsvCell(t.checkedInByName || t.checkedInBy || ''),
        ];
        if (includeTokens) {
          base.push(escapeCsvCell(resolveRawTokenForTicket(t)));
        }
        return base.join(',');
      });

      const csvContent = `${headerCols.join(',')}\n${rows.join('\n')}\n`;
      const modeTag = includeTokens ? '-VENDOR-TOKENS' : '-AUDIT';
      return new Response(csvContent, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="JAY-MEDIA-${batchId}${categorySlug}${statusSlug}${modeTag}.csv"`,
          ...commonHeaders,
        },
      });
    }

    if (format === 'zip') {
      const entries: ZipEntryInput[] = [];
      const manifestLines: string[] = [
        'Ticket ID,Category,Category Sequence,Guest Label,Status,File Path,QR Payload Token',
      ];

      const CHUNK = 40;
      for (let i = 0; i < sliceTickets.length; i += CHUNK) {
        const slice = sliceTickets.slice(i, i + CHUNK);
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
              escapeCsvCell(
                item.ticket.categorySequence ?? item.ticket.guestNumber
              ),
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
          'Content-Disposition': `attachment; filename="JAY-MEDIA-${batchId}${categorySlug}${statusSlug}${rangeSuffix}-QR-PNGs.zip"`,
          ...commonHeaders,
        },
      });
    }

    if (format === 'grid_pdf') {
      const gridBytes = await generateCompactQrGridPdf(
        sliceTickets,
        undefined,
        { assetBaseUrl: url.origin }
      );
      return new Response(Buffer.from(gridBytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="JAY-MEDIA-${batchId}${categorySlug}${statusSlug}${rangeSuffix}-PrintSheet.pdf"`,
          ...commonHeaders,
        },
      });
    }

    // Individual concert pass PDF in Mobile / Wallet Pass (Option 3) or A6 Lanyard Badge (Option 4)
    const pdfBytes = await generateConcertBookingPdf(sliceTickets, undefined, {
      assetBaseUrl: url.origin,
      design: resolvedDesign,
    });
    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="JAY-MEDIA-${batchId}${categorySlug}${statusSlug}${rangeSuffix}-${designFileTag}.pdf"`,
        ...commonHeaders,
      },
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode }
      );
    }
    console.error('[GET /api/admin/qr-batches/[batchId]/export] Error:', error);
    return NextResponse.json(
      { error: 'Failed to export QR batch.' },
      { status: 500 }
    );
  }
}
