import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import { adminUpdateTicketingSchema } from '@/lib/ticketing/types';
import {
  getAdminTicketingOverview,
  updateAdminTicketingConfig,
} from '@/lib/ticketing/repository';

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
    const overview = await getAdminTicketingOverview(eventId);
    return NextResponse.json({
      event: overview.event,
      ticketTypes: overview.ticketTypes,
      gatewayConfig: overview.gatewayConfig,
      metrics: overview.metrics,
    });
  } catch (err) {
    console.error('[GET /api/admin/ticketing/events Error]:', err);
    return NextResponse.json(
      { error: 'Unable to fetch ticketing configuration.' },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  const auth = await verifyAdminRequest(request);
  if (!auth.authenticated) {
    return NextResponse.json(
      { error: auth.error || 'Unauthorized administrator access.' },
      { status: 401 }
    );
  }

  try {
    const body = await request.json();
    const parsed = adminUpdateTicketingSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Invalid ticketing update payload.',
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const updated = await updateAdminTicketingConfig({
      eventId: d.eventId,
      eventUpdates: {
        ...(d.eventName !== undefined ? { eventName: d.eventName } : {}),
        ...(d.artistName !== undefined ? { artistName: d.artistName } : {}),
        ...(d.venue !== undefined ? { venue: d.venue } : {}),
        ...(d.eventDate !== undefined ? { eventDate: d.eventDate } : {}),
        ...(d.eventDateDisplay !== undefined
          ? { eventDateDisplay: d.eventDateDisplay }
          : {}),
        ...(d.eventTime !== undefined ? { eventTime: d.eventTime } : {}),
        ...(d.description !== undefined ? { description: d.description } : {}),
        ...(d.bannerImage !== undefined ? { bannerImage: d.bannerImage } : {}),
        ...(d.status !== undefined ? { status: d.status } : {}),
        ...(d.termsAndConditions !== undefined
          ? { termsAndConditions: d.termsAndConditions }
          : {}),
      },
      ticketTypeId: d.ticketTypeId,
      originalPrice: d.originalPrice,
      discountAmount: d.discountAmount,
      availableQuantity: d.availableQuantity,
      ticketStatus: d.ticketStatus,
      gatewayUpdates:
        d.qrImage !== undefined ? { qrImage: d.qrImage } : undefined,
    });

    return NextResponse.json({
      success: true,
      ...updated,
    });
  } catch (err) {
    console.error('[PUT /api/admin/ticketing/events Error]:', err);
    return NextResponse.json(
      { error: 'Unable to update ticketing configuration.' },
      { status: 500 }
    );
  }
}
