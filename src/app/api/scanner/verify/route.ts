import { NextResponse } from 'next/server';
import { verifyScannerRequest } from '@/lib/backend/auth';
import {
  extractQrTokenFromScanInput,
  isTeamMemberQrToken,
} from '@/lib/ticketing/qrToken';
import { TicketingError, verifyTicketQrScan } from '@/lib/ticketing/repository';
import { verifyTeamMemberQrScan } from '@/lib/ticketing/teamAccessRepository';
import { verifyScanRequestSchema } from '@/lib/ticketing/types';
import {
  buildRateLimitHeaders,
  checkRateLimit,
} from '@/lib/security/rateLimit';

export async function POST(request: Request) {
  try {
    const auth = await verifyScannerRequest(request);
    if (!auth.authenticated || !auth.scanner) {
      return NextResponse.json(
        {
          valid: false,
          statusCode: auth.statusCode ?? 401,
          scanResult: 'ERROR',
          message: auth.error ?? 'Unauthorized scanner account.',
          rejectionReason: auth.error ?? 'Unauthorized scanner account.',
        },
        {
          status: auth.statusCode ?? 401,
          headers: { 'Cache-Control': 'no-store, max-age=0' },
        }
      );
    }

    // Per-scanner throughput guard (allows 3 scans/sec per gate scanner while stopping automated probing)
    const scanLimit = checkRateLimit({
      bucket: 'scanner-verify',
      key: auth.scanner.scannerId,
      maxRequests: 180,
      windowMs: 60 * 1000,
    });
    if (!scanLimit.allowed) {
      return NextResponse.json(
        {
          valid: false,
          statusCode: 429,
          scanResult: 'ERROR',
          message: 'Scan rate limit exceeded. Pause briefly and retry.',
          rejectionReason: 'Too many verification requests per minute.',
        },
        {
          status: 429,
          headers: {
            ...buildRateLimitHeaders(scanLimit),
            'Cache-Control': 'no-store, max-age=0',
          },
        }
      );
    }

    const body: unknown = await request.json().catch(() => null);
    const parsed = verifyScanRequestSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message ?? 'Invalid QR scan payload.';
      return NextResponse.json(
        {
          valid: false,
          statusCode: 400,
          scanResult: 'INVALID',
          message: msg,
          rejectionReason: msg,
        },
        {
          status: 400,
          headers: { 'Cache-Control': 'no-store, max-age=0' },
        }
      );
    }

    const extractedToken = extractQrTokenFromScanInput(parsed.data.token);

    // Unified Scanner Routing:
    // - `JMMTEAM_...` tokens route to Multi-Entry/Exit Team Member Category Verification
    // - All other tokens route to Atomic Single-Entry Guest Concert Ticket Verification
    if (isTeamMemberQrToken(extractedToken)) {
      const teamRes = await verifyTeamMemberQrScan({
        rawInput: parsed.data.token,
        scanner: auth.scanner,
        // Exit (OUT) scanning is disabled: every Team ID scan is recorded as an entry.
        direction: 'IN',
      });

      return NextResponse.json(teamRes, {
        status: teamRes.statusCode ?? 200,
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      });
    }

    const res = await verifyTicketQrScan({
      rawInput: parsed.data.token,
      scanner: auth.scanner,
    });

    return NextResponse.json(res, {
      status: res.statusCode ?? 200,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        {
          valid: false,
          statusCode: error.statusCode,
          scanResult: 'ERROR',
          message: error.message,
          rejectionReason: error.message,
        },
        { status: error.statusCode }
      );
    }
    console.error('[POST /api/scanner/verify] Error:', error);
    return NextResponse.json(
      {
        valid: false,
        statusCode: 500,
        scanResult: 'ERROR',
        message: 'Verification service error.',
        rejectionReason: 'Verification service error.',
      },
      { status: 500 }
    );
  }
}
