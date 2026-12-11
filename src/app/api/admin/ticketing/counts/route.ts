import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import { getAdminBookingCounts } from '@/lib/ticketing/repository';

export async function GET(request: Request) {
  await connection();
  const auth = await verifyAdminRequest(request);
  if (!auth.authenticated) {
    return NextResponse.json(
      { error: auth.error || 'Unauthorized administrator access.' },
      { status: 401 }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId')?.trim() || undefined;
    const counts = await getAdminBookingCounts(eventId);
    return NextResponse.json(counts, {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      },
    });
  } catch (err) {
    console.error('[GET /api/admin/ticketing/counts Error]:', err);
    return NextResponse.json(
      { error: 'Unable to load booking counts.' },
      { status: 500 }
    );
  }
}
