import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import { formatNepalTime, TicketingError } from '@/lib/ticketing/repository';
import { queryTeamAccessScanLogs } from '@/lib/ticketing/teamAccessRepository';
import type { TeamScanDirection, TeamScanOutcome } from '@/lib/ticketing/types';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

function escapeFormulaSafeCsvCell(value: string | number | null | undefined): string {
  let str = String(value ?? '');
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error ?? 'Unauthorized administrator access.' },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId')?.trim() || undefined;
    const memberId = searchParams.get('memberId')?.trim() || undefined;
    const search = searchParams.get('search')?.trim() || undefined;
    const category = searchParams.get('category')?.trim() || undefined;
    const locationId = searchParams.get('locationId')?.trim() || undefined;
    const rawDirection = (searchParams.get('direction') || 'ALL').trim().toUpperCase();
    const direction: TeamScanDirection | 'ALL' =
      rawDirection === 'IN' || rawDirection === 'OUT' ? rawDirection : 'ALL';
    const rawOutcome = (searchParams.get('outcome') || 'ALL').trim().toUpperCase();
    const outcome: TeamScanOutcome | 'ALL' =
      rawOutcome === 'ACCESS_GRANTED' ||
      rawOutcome === 'ACCESS_DENIED' ||
      rawOutcome === 'INACTIVE_QR' ||
      rawOutcome === 'INVALID_QR'
        ? rawOutcome
        : 'ALL';
    const dateFrom = searchParams.get('dateFrom')?.trim() || undefined;
    const dateTo = searchParams.get('dateTo')?.trim() || undefined;
    const format = (searchParams.get('format') || 'json').trim().toLowerCase();
    const limitParam = Number(searchParams.get('limit') || '0');

    const logs = await queryTeamAccessScanLogs({
      eventId,
      memberId,
      search,
      category,
      locationId,
      direction,
      outcome,
      dateFrom,
      dateTo,
      limit: format === 'csv' ? 10000 : limitParam > 0 ? Math.min(limitParam, 1000) : 500,
    });

    if (format === 'csv') {
      const headers = [
        'Scan ID',
        'Date & Time (Nepal)',
        'Timestamp (ISO)',
        'Member ID',
        'Full Name',
        'Contact Number',
        'Role / Designation',
        'Mode (IN / OUT)',
        'Scanning Location',
        'Scanner Terminal',
        'Assigned Categories',
        'Matched Categories',
        'Required Location Categories',
        'Verification Outcome',
        'Status Color',
        'Total Entries After Scan',
        'Total Exits After Scan',
        'Message',
      ].join(',');

      const rows = logs.map((l) =>
        [
          escapeFormulaSafeCsvCell(l.scanId),
          escapeFormulaSafeCsvCell(formatNepalTime(l.timestamp)),
          escapeFormulaSafeCsvCell(l.timestamp),
          escapeFormulaSafeCsvCell(l.memberId || 'UNKNOWN'),
          escapeFormulaSafeCsvCell(l.memberName || 'Unrecognized QR'),
          escapeFormulaSafeCsvCell(l.memberPhone || ''),
          escapeFormulaSafeCsvCell(l.memberRole || ''),
          escapeFormulaSafeCsvCell(l.direction),
          escapeFormulaSafeCsvCell(l.locationName),
          escapeFormulaSafeCsvCell(`${l.scannerName} (${l.scannerId})`),
          escapeFormulaSafeCsvCell((l.memberCategories || []).join('; ')),
          escapeFormulaSafeCsvCell((l.matchedCategories || []).join('; ')),
          escapeFormulaSafeCsvCell((l.requiredCategories || []).join('; ')),
          escapeFormulaSafeCsvCell(l.scanOutcome),
          escapeFormulaSafeCsvCell(l.statusColor),
          escapeFormulaSafeCsvCell(l.entryCountAfter ?? ''),
          escapeFormulaSafeCsvCell(l.exitCountAfter ?? ''),
          escapeFormulaSafeCsvCell(l.message),
        ].join(',')
      );

      // Include UTF-8 BOM (\uFEFF) so Microsoft Excel opens columns and characters cleanly
      const csvBody = `\uFEFF${headers}\n${rows.join('\n')}\n`;
      const dateTag = new Date().toISOString().slice(0, 10);

      return new Response(csvBody, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="JAYMEDIA-Team-Access-Report-${dateTag}.csv"`,
          ...NO_STORE_HEADERS,
        },
      });
    }

    return NextResponse.json(
      {
        logs,
        count: logs.length,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    console.error('[GET /api/admin/team-access/logs] Error:', error);
    return NextResponse.json(
      { error: 'Failed to load team scanning history.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
