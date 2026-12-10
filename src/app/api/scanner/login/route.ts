import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  TicketingError,
  getScannerByIdentifier,
  mintScannerLoginToken,
} from '@/lib/ticketing/repository';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  extractClientIp,
} from '@/lib/security/rateLimit';

const scannerLoginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(2, { message: 'Enter your Scanner ID (e.g. SCN-...) or Email.' })
    .max(160),
  password: z.string().min(1, { message: 'Password is required.' }).max(128),
});

export async function POST(request: Request) {
  try {
    const clientIp = extractClientIp(request);
    const ipLimit = checkRateLimit({
      bucket: 'scanner-login-ip',
      key: clientIp,
      maxRequests: 20,
      windowMs: 15 * 60 * 1000,
    });
    if (!ipLimit.allowed) {
      return NextResponse.json(
        {
          error:
            'Too many sign-in attempts from this network. Please wait a few minutes before trying again.',
        },
        { status: 429, headers: buildRateLimitHeaders(ipLimit) }
      );
    }

    const body: unknown = await request.json().catch(() => null);
    const parsed = scannerLoginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid login input.' },
        { status: 400 }
      );
    }

    const identifierLimit = checkRateLimit({
      bucket: 'scanner-login-id',
      key: `${clientIp}:${parsed.data.identifier.toLowerCase()}`,
      maxRequests: 8,
      windowMs: 15 * 60 * 1000,
    });
    if (!identifierLimit.allowed) {
      return NextResponse.json(
        {
          error:
            'Too many failed password attempts for this scanner account. Please wait or ask Admin to reset your password.',
        },
        { status: 429, headers: buildRateLimitHeaders(identifierLimit) }
      );
    }

    const scanner = await getScannerByIdentifier(parsed.data.identifier);
    if (!scanner) {
      return NextResponse.json(
        { error: 'Invalid Scanner ID / Email or password.' },
        { status: 401 }
      );
    }

    const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: 'Authentication service configuration error.' },
        { status: 500 }
      );
    }

    const verifyRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: scanner.email,
          password: parsed.data.password,
          returnSecureToken: true,
        }),
      }
    );

    if (!verifyRes.ok) {
      return NextResponse.json(
        { error: 'Invalid Scanner ID / Email or password.' },
        { status: 401 }
      );
    }

    // Only reveal disabled state AFTER password verification succeeds to block account enumeration
    if (!scanner.active) {
      return NextResponse.json(
        {
          error: `Scanner ${scanner.scannerId} (${scanner.scannerName}) has been disabled by an administrator.`,
        },
        { status: 403 }
      );
    }

    const minted = await mintScannerLoginToken(scanner.scannerId);
    if (!minted) {
      return NextResponse.json(
        { error: 'Unable to establish scanner session.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        customToken: minted.customToken,
        scanner: minted.scanner,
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
    console.error('[POST /api/scanner/login] Error:', error);
    return NextResponse.json(
      { error: 'Scanner login failed. Please try again.' },
      { status: 500 }
    );
  }
}
