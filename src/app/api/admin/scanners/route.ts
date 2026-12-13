import { connection, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyAdminRequest } from '@/lib/backend/auth';
import { isValidEntityId } from '@/lib/security/sanitize';
import {
  TicketingError,
  createScannerAccount,
  deleteScannerAccount,
  isQuotaFallbackActive,
  listScanners,
  mintScannerLaunchCode,
  updateScannerAccount,
} from '@/lib/ticketing/repository';
import { createScannerRequestSchema } from '@/lib/ticketing/types';

const patchScannerSchema = z.object({
  scannerId: z.string().trim().min(1),
  action: z.enum(['update', 'mint_login_token']).optional(),
  active: z.boolean().optional(),
  assignedGateId: z.string().trim().min(2).max(40).optional(),
  assignedGateName: z.string().trim().min(2).max(100).optional(),
  allowedAccessCategories: z
    .array(z.string().trim().min(2).max(80))
    .max(30)
    .optional(),
  scannerName: z.string().trim().min(2).max(100).optional(),
  eventId: z.string().trim().min(1).max(120).optional(),
  password: z.string().min(6).max(128).optional(),
});

export async function GET(request: Request) {
  await connection();

  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId')?.trim() || undefined;
    const scanners = await listScanners(eventId);
    return NextResponse.json({
      scanners,
      storageMode: isQuotaFallbackActive() ? 'local_quota_fallback' : 'firestore',
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[GET /api/admin/scanners] Error:', error);
    return NextResponse.json({ error: 'Failed to load scanners.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const body: unknown = await request.json().catch(() => null);
    const parsed = createScannerRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid scanner request.' },
        { status: 400 }
      );
    }

    const scanner = await createScannerAccount(parsed.data);
    return NextResponse.json({ success: true, scanner }, { status: 201 });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[POST /api/admin/scanners] Error:', error);
    return NextResponse.json({ error: 'Failed to create scanner account.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const body: unknown = await request.json().catch(() => null);
    const parsed = patchScannerSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid scanner update payload.' },
        { status: 400 }
      );
    }

    if (parsed.data.action === 'mint_login_token') {
      const minted = await mintScannerLaunchCode(parsed.data.scannerId);
      if (!minted) {
        return NextResponse.json({ error: 'Scanner not found.' }, { status: 404 });
      }
      return NextResponse.json(
        {
          success: true,
          launchCode: minted.launchCode,
          expiresInSeconds: minted.expiresInSeconds,
          scanner: minted.scanner,
        },
        { headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }

    const scanner = await updateScannerAccount(parsed.data);
    if (!scanner) {
      return NextResponse.json({ error: 'Scanner not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true, scanner });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[PATCH /api/admin/scanners] Error:', error);
    return NextResponse.json({ error: 'Failed to update scanner account.' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const queryScannerId = searchParams.get('scannerId')?.trim() || '';
    const body = await request.json().catch(() => ({}));
    const bodyScannerId =
      typeof body?.scannerId === 'string' ? body.scannerId.trim() : '';
    const scannerId = queryScannerId || bodyScannerId;

    if (!scannerId || !isValidEntityId(scannerId, /^SCN-[A-Za-z0-9_-]{4,32}$/i)) {
      return NextResponse.json(
        { error: 'A valid scannerId is required.' },
        { status: 400 }
      );
    }

    const result = await deleteScannerAccount(scannerId);
    if (!result.deleted) {
      return NextResponse.json({ error: 'Scanner not found.' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      deleted: true,
      scannerId: result.scannerId,
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[DELETE /api/admin/scanners] Error:', error);
    return NextResponse.json({ error: 'Failed to remove scanner account.' }, { status: 500 });
  }
}
