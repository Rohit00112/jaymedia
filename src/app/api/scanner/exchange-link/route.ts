import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  TicketingError,
  exchangeScannerLaunchCode,
} from '@/lib/ticketing/repository';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  extractClientIp,
} from '@/lib/security/rateLimit';

const exchangeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(10, { message: 'Invalid quick-login launch code.' })
    .max(160),
});

export async function POST(request: Request) {
  try {
    const clientIp = extractClientIp(request);
    const ipLimit = checkRateLimit({
      bucket: 'scanner-exchange-ip',
      key: clientIp,
      maxRequests: 15,
      windowMs: 15 * 60 * 1000,
    });
    if (!ipLimit.allowed) {
      return NextResponse.json(
        {
          error:
            'Too many quick-login attempts. Please wait a few minutes or sign in with your credentials.',
        },
        { status: 429, headers: buildRateLimitHeaders(ipLimit) }
      );
    }

    const body: unknown = await request.json().catch(() => null);
    const parsed = exchangeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid quick-login code.' },
        { status: 400 }
      );
    }

    const exchanged = await exchangeScannerLaunchCode(parsed.data.code);

    return NextResponse.json(
      {
        success: true,
        customToken: exchanged.customToken,
        scanner: exchanged.scanner,
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        },
      }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error('[POST /api/scanner/exchange-link] Error:', error);
    return NextResponse.json(
      { error: 'Unable to verify quick-login link.' },
      { status: 500 }
    );
  }
}
