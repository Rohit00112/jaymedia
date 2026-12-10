import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import {
  getGateMonitoringSnapshot,
  isQuotaFallbackActive,
  TicketingError,
} from '@/lib/ticketing/repository';

export async function GET(request: Request) {
  await connection();

  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId') || undefined;

    const snapshot = await getGateMonitoringSnapshot(eventId);
    return NextResponse.json(
      {
        ...snapshot,
        storageMode: isQuotaFallbackActive() ? 'local_quota_fallback' : 'firestore',
        lastUpdatedAt: new Date().toISOString(),
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        },
      }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[GET /api/admin/ticketing/monitoring] Error:', error);
    return NextResponse.json({ error: 'Failed to fetch gate monitoring metrics.' }, { status: 500 });
  }
}
