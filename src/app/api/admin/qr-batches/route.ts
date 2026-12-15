import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import { isValidEntityId } from '@/lib/security/sanitize';
import {
  TicketingError,
  cancelIndividualTicket,
  cancelQrBatch,
  deleteQrBatch,
  generateBulkGuestQrBatch,
  getQrBatchById,
  getQrBatchTickets,
  isQuotaFallbackActive,
  listQrBatchesWithStats,
  toPublicTicketRecord,
} from '@/lib/ticketing/repository';
import { createQrBatchRequestSchema } from '@/lib/ticketing/types';

export async function GET(request: Request) {
  await connection();

  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId') || undefined;
    const batchId = searchParams.get('batchId')?.trim();
    const includeTickets = searchParams.get('includeTickets') === '1';

    if (batchId && includeTickets) {
      if (!isValidEntityId(batchId)) {
        return NextResponse.json({ error: 'Invalid batchId.' }, { status: 400 });
      }
      const batch = await getQrBatchById(batchId);
      if (!batch) {
        return NextResponse.json({ error: 'QR batch not found.' }, { status: 404 });
      }
      const category = searchParams.get('category')?.trim() || undefined;
      const tickets = await getQrBatchTickets(batchId, category);
      return NextResponse.json({
        batch,
        tickets: tickets.map(toPublicTicketRecord),
        storageMode: isQuotaFallbackActive() ? 'local_quota_fallback' : 'firestore',
      });
    }

    const batches = await listQrBatchesWithStats(eventId);

    return NextResponse.json({
      batches,
      storageMode: isQuotaFallbackActive() ? 'local_quota_fallback' : 'firestore',
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[GET /api/admin/qr-batches] Error:', error);
    return NextResponse.json(
      { error: 'Unable to load generated QR batches.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const body: unknown = await request.json().catch(() => null);
    const parsed = createQrBatchRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid QR batch payload.' },
        { status: 400 }
      );
    }

    const result = await generateBulkGuestQrBatch({
      ...parsed.data,
      createdByEmail: auth.email || 'admin@jaymediamanagement.com',
    });

    return NextResponse.json(
      {
        success: true,
        batch: result.batch,
        generatedCount: result.tickets.length,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[POST /api/admin/qr-batches] Error:', error);
    return NextResponse.json(
      { error: 'Failed to generate bulk QR batch.' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const batchId =
      typeof body?.batchId === 'string' ? body.batchId.trim() : '';
    const ticketId =
      typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
    const action = typeof body?.action === 'string' ? body.action.trim() : '';

    if (!batchId || !isValidEntityId(batchId)) {
      return NextResponse.json(
        { error: 'A valid batchId is required.' },
        { status: 400 }
      );
    }

    if (action === 'cancel_ticket') {
      if (!ticketId || !isValidEntityId(ticketId)) {
        return NextResponse.json(
          { error: 'A valid ticketId is required for cancel_ticket.' },
          { status: 400 }
        );
      }
      const batchTickets = await getQrBatchTickets(batchId);
      const belongs = batchTickets.some((t) => t.ticketId === ticketId);
      if (!belongs) {
        return NextResponse.json(
          { error: 'Ticket does not belong to this batch.' },
          { status: 404 }
        );
      }
      const updated = await cancelIndividualTicket(ticketId);
      if (!updated) {
        return NextResponse.json({ error: 'Ticket not found.' }, { status: 404 });
      }
      return NextResponse.json({
        success: true,
        ticket: toPublicTicketRecord(updated),
      });
    }

    if (action !== 'cancel_batch') {
      return NextResponse.json(
        { error: 'Supported actions are "cancel_batch" and "cancel_ticket".' },
        { status: 400 }
      );
    }

    const res = await cancelQrBatch(batchId);
    if (!res.batch) {
      return NextResponse.json({ error: 'QR batch not found.' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      batch: res.batch,
      cancelledCount: res.cancelledCount,
      clearedScannedCount: res.clearedScannedCount,
      removedScanLogsCount: res.removedScanLogsCount,
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[PATCH /api/admin/qr-batches] Error:', error);
    return NextResponse.json(
      { error: 'Failed to update QR batch.' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: auth.error ?? 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const queryBatchId = searchParams.get('batchId')?.trim() || '';
    const body = await request.json().catch(() => ({}));
    const bodyBatchId =
      typeof body?.batchId === 'string' ? body.batchId.trim() : '';
    const batchId = queryBatchId || bodyBatchId;

    if (!batchId || !isValidEntityId(batchId)) {
      return NextResponse.json(
        { error: 'A valid batchId is required.' },
        { status: 400 }
      );
    }

    const res = await deleteQrBatch(batchId);
    if (!res.deleted) {
      return NextResponse.json({ error: 'QR batch not found.' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      batchId,
      deletedTicketsCount: res.deletedTicketsCount,
      removedScanLogsCount: res.removedScanLogsCount,
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[DELETE /api/admin/qr-batches] Error:', error);
    return NextResponse.json(
      { error: 'Failed to delete QR batch.' },
      { status: 500 }
    );
  }
}
