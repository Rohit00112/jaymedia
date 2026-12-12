import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import { isValidEntityId } from '@/lib/security/sanitize';
import { isQuotaFallbackActive, TicketingError } from '@/lib/ticketing/repository';
import {
  createTeamAccessMember,
  deleteTeamAccessMember,
  getTeamAccessDashboardOverview,
  regenerateTeamMemberQr,
  setTeamMemberQrStatus,
  toPublicTeamMember,
  updateTeamAccessMemberProfile,
} from '@/lib/ticketing/teamAccessRepository';
import {
  createTeamMemberRequestSchema,
  updateTeamMemberRequestSchema,
} from '@/lib/ticketing/types';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error ?? 'Unauthorized administrator access.' },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId')?.trim() || undefined;
    const overview = await getTeamAccessDashboardOverview(eventId);

    return NextResponse.json(
      {
        ...overview,
        storageMode: isQuotaFallbackActive() ? 'local_quota_fallback' : 'firestore',
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    console.error('[GET /api/admin/team-access] Error:', error);
    return NextResponse.json(
      { error: 'Failed to load team access profiles and statistics.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error ?? 'Unauthorized administrator access.' },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const body: unknown = await request.json().catch(() => null);
    const parsed = createTeamMemberRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid team member input.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const { member } = await createTeamAccessMember({
      ...parsed.data,
      createdByEmail: auth.email || 'admin@jaymediamanagement.com',
    });

    return NextResponse.json(
      {
        success: true,
        member: toPublicTeamMember(member),
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    console.error('[POST /api/admin/team-access] Error:', error);
    return NextResponse.json(
      { error: 'Failed to create team member profile and QR code.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error ?? 'Unauthorized administrator access.' },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const body: unknown = await request.json().catch(() => null);
    const parsed = updateTeamMemberRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const d = parsed.data;
    if (!isValidEntityId(d.memberId)) {
      return NextResponse.json(
        { error: 'Invalid team member ID.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (d.action === 'set_qr_status') {
      if (!d.qrStatus) {
        return NextResponse.json(
          { error: 'qrStatus ("active" or "inactive") is required.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      const updated = await setTeamMemberQrStatus(d.memberId, d.qrStatus);
      if (!updated) {
        return NextResponse.json(
          { error: 'Team member not found.' },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      return NextResponse.json(
        { success: true, member: toPublicTeamMember(updated) },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (d.action === 'regenerate_qr') {
      const regenerated = await regenerateTeamMemberQr(d.memberId);
      if (!regenerated) {
        return NextResponse.json(
          { error: 'Team member not found.' },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      return NextResponse.json(
        {
          success: true,
          regenerated: true,
          member: toPublicTeamMember(regenerated.member),
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    const updated = await updateTeamAccessMemberProfile({
      memberId: d.memberId,
      fullName: d.fullName,
      phone: d.phone,
      email: d.email,
      roleTitle: d.roleTitle,
      photoUrl: d.photoUrl,
      accessCategories: d.accessCategories,
    });

    if (!updated) {
      return NextResponse.json(
        { error: 'Team member not found.' },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { success: true, member: toPublicTeamMember(updated) },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    console.error('[PATCH /api/admin/team-access] Error:', error);
    return NextResponse.json(
      { error: 'Failed to update team member.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error ?? 'Unauthorized administrator access.' },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const { searchParams } = new URL(request.url);
    const queryMemberId = searchParams.get('memberId')?.trim() || '';
    const body = await request.json().catch(() => ({}));
    const bodyMemberId =
      typeof body?.memberId === 'string' ? body.memberId.trim() : '';
    const memberId = queryMemberId || bodyMemberId;

    if (!memberId || !isValidEntityId(memberId)) {
      return NextResponse.json(
        { error: 'A valid memberId is required.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const result = await deleteTeamAccessMember(memberId);
    if (!result.deleted) {
      return NextResponse.json(
        { error: 'Team member not found.' },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { success: true, deleted: true, memberId: result.memberId },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    console.error('[DELETE /api/admin/team-access] Error:', error);
    return NextResponse.json(
      { error: 'Failed to delete team member.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
