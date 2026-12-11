import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import { isValidEntityId } from '@/lib/security/sanitize';
import {
  cancelIndividualTicket,
  getGateMonitoringSnapshot,
  isQuotaFallbackActive,
  lookupEventTickets,
  reconcileGateMonitoringStats,
  TicketingError,
  toPublicTicketRecord,
} from '@/lib/ticketing/repository';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

export async function GET(request: Request) {
  await connection();

  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error ?? 'Unauthorized' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId')?.trim() || undefined;
    const ticketLookup = searchParams.get('ticketLookup')?.trim();

    if (ticketLookup) {
      const lookup = await lookupEventTickets({
        eventId,
        query: ticketLookup,
      });
      return NextResponse.json(
        {
          ...lookup,
          storageMode: isQuotaFallbackActive()
            ? 'local_quota_fallback'
            : 'firestore',
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    const snapshot = await getGateMonitoringSnapshot(eventId);
    return NextResponse.json(
      {
        ...snapshot,
        storageMode: isQuotaFallbackActive()
          ? 'local_quota_fallback'
          : 'firestore',
        lastUpdatedAt: new Date().toISOString(),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error('[GET /api/admin/ticketing/monitoring] Error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch gate monitoring metrics.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error ?? 'Unauthorized' },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const action = typeof body?.action === 'string' ? body.action.trim() : '';

    if (action === 'reconcile') {
      const eventId =
        typeof body?.eventId === 'string' && body.eventId.trim()
          ? body.eventId.trim()
          : undefined;
      const rebuilt = await reconcileGateMonitoringStats(eventId);
      return NextResponse.json(
        {
          success: true,
          stats: rebuilt.stats,
          recentLogs: rebuilt.recentLogs,
          scanners: rebuilt.scanners,
          scannedTickets: rebuilt.scannedTickets,
          reconciledAt: rebuilt.statsDoc.reconciledAt,
          storageMode: isQuotaFallbackActive()
            ? 'local_quota_fallback'
            : 'firestore',
          lastUpdatedAt: new Date().toISOString(),
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (action === 'cancel_ticket') {
      const ticketId =
        typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
      if (!ticketId || !isValidEntityId(ticketId)) {
        return NextResponse.json(
          { error: 'A valid ticketId is required.' },
          { status: 400 }
        );
      }
      const cancelled = await cancelIndividualTicket(ticketId);
      if (!cancelled) {
        return NextResponse.json(
          { error: 'Ticket not found.' },
          { status: 404 }
        );
      }
      return NextResponse.json(
        {
          success: true,
          ticket: toPublicTicketRecord(cancelled),
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { error: 'Unsupported action. Use "reconcile" or "cancel_ticket".' },
      { status: 400 }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode }
      );
    }
    console.error('[POST /api/admin/ticketing/monitoring] Error:', error);
    return NextResponse.json(
      { error: 'Failed to process monitoring action.' },
      { status: 500 }
    );
  }
}
