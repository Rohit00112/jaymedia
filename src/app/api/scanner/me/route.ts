import { connection, NextResponse } from 'next/server';
import { verifyScannerRequest } from '@/lib/backend/auth';
import { getScannerLogs, TicketingError } from '@/lib/ticketing/repository';

export async function GET(request: Request) {
  await connection();

  try {
    const auth = await verifyScannerRequest(request);
    if (!auth.authenticated || !auth.scanner) {
      return NextResponse.json(
        { error: auth.error ?? 'Unauthorized scanner account.' },
        { status: auth.statusCode ?? 401 }
      );
    }

    const recentLogs = await getScannerLogs(auth.scanner.scannerId, 30);

    return NextResponse.json({
      scanner: auth.scanner,
      recentLogs,
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[GET /api/scanner/me] Error:', error);
    return NextResponse.json({ error: 'Failed to load scanner profile.' }, { status: 500 });
  }
}
