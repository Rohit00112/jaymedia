import { connection, NextResponse } from 'next/server';
import { verifyScannerRequest } from '@/lib/backend/auth';
import { getScannerLogs, TicketingError } from '@/lib/ticketing/repository';
import {
  listTeamAccessScanLogs,
  resolveScannerRequiredCategories,
} from '@/lib/ticketing/teamAccessRepository';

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

    const [recentLogs, allTeamLogs] = await Promise.all([
      getScannerLogs(auth.scanner.scannerId, 30),
      listTeamAccessScanLogs(auth.scanner.eventId),
    ]);

    const recentTeamLogs = allTeamLogs
      .filter((l) => l.scannerId === auth.scanner!.scannerId)
      .slice(0, 30);

    return NextResponse.json({
      scanner: auth.scanner,
      requiredTeamCategories: resolveScannerRequiredCategories(auth.scanner),
      recentLogs,
      recentTeamLogs,
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[GET /api/scanner/me] Error:', error);
    return NextResponse.json({ error: 'Failed to load scanner profile.' }, { status: 500 });
  }
}
