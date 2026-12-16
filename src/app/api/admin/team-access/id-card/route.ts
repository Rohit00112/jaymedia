import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import { generateQrCodeDataUrl } from '@/lib/pdfTicket';
import { isValidEntityId, sanitizeHeaderFilename } from '@/lib/security/sanitize';
import {
  generateTeamMemberIdCardsPdf,
  type TeamIdCardLayout,
} from '@/lib/teamIdCardPdf';
import { TicketingError } from '@/lib/ticketing/repository';
import {
  getTeamAccessMemberById,
  listTeamAccessMembers,
  resolveRawTokenForTeamMember,
  toPublicTeamMember,
} from '@/lib/ticketing/teamAccessRepository';
import type { TeamAccessMemberDocument } from '@/lib/ticketing/types';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  'Referrer-Policy': 'no-referrer',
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

    const url = new URL(request.url);
    const { searchParams } = url;
    const format = (searchParams.get('format') || 'pdf').trim().toLowerCase();
    const singleMemberId = searchParams.get('memberId')?.trim() || '';
    const multipleMemberIds = searchParams.get('memberIds')?.trim() || '';
    const exportAll = searchParams.get('all') === '1';
    const activeOnly = searchParams.get('activeOnly') === '1';
    const eventId = searchParams.get('eventId')?.trim() || undefined;
    const layoutParam = (searchParams.get('layout') || 'auto').trim().toLowerCase();
    const layout: TeamIdCardLayout =
      layoutParam === 'single' || layoutParam === 'a4_4up' ? layoutParam : 'auto';

    // Digital ID Card Modal Preview (returns QR Data URL without exposing raw encrypted token)
    if (format === 'preview') {
      if (!singleMemberId || !isValidEntityId(singleMemberId)) {
        return NextResponse.json(
          { error: 'Valid memberId is required for ID card preview.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      const member = await getTeamAccessMemberById(singleMemberId);
      if (!member) {
        return NextResponse.json(
          { error: 'Team member not found.' },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      const rawToken = resolveRawTokenForTeamMember(member);
      const qrDataUrl = await generateQrCodeDataUrl(rawToken);
      return NextResponse.json(
        {
          member: toPublicTeamMember(member),
          qrDataUrl,
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    let membersToRender: TeamAccessMemberDocument[] = [];

    if (singleMemberId) {
      if (!isValidEntityId(singleMemberId)) {
        return NextResponse.json(
          { error: 'Invalid memberId.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      const found = await getTeamAccessMemberById(singleMemberId);
      if (!found) {
        return NextResponse.json(
          { error: 'Team member not found.' },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      membersToRender = [found];
    } else if (multipleMemberIds) {
      const ids = multipleMemberIds
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && isValidEntityId(s))
        .slice(0, 500);
      if (ids.length === 0) {
        return NextResponse.json(
          { error: 'Provide at least one valid memberId.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      const all = await listTeamAccessMembers(eventId);
      const byId = new Map(all.map((m) => [m.memberId.toUpperCase(), m]));
      membersToRender = ids
        .map((id) => byId.get(id.toUpperCase()))
        .filter((m): m is TeamAccessMemberDocument => Boolean(m));
    } else if (exportAll) {
      const all = await listTeamAccessMembers(eventId);
      membersToRender = activeOnly
        ? all.filter((m) => m.active && m.qrStatus === 'active')
        : all;
    }

    if (membersToRender.length === 0) {
      return NextResponse.json(
        { error: 'No matching team members found to generate ID cards.' },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const filename =
      membersToRender.length === 1
        ? `JAYMEDIA-ID-CARD-${sanitizeHeaderFilename(
            membersToRender[0].memberId,
            'MEMBER'
          )}.pdf`
        : `JAYMEDIA-TEAM-ID-CARDS-${membersToRender.length}-A4.pdf`;

    // Lightweight JSON payload for client-side PDF rendering (avoids Worker CPU timeouts on bulk exports)
    if (format === 'payload') {
      const entries = membersToRender.map((member) => {
        const rawToken = resolveRawTokenForTeamMember(member);
        const { qrTokenEncrypted: _omitEncrypted, ...sanitizedMember } = member;
        void _omitEncrypted;
        return {
          member: sanitizedMember,
          rawToken,
        };
      });

      return NextResponse.json(
        {
          layout,
          filename,
          count: entries.length,
          entries,
        },
        {
          status: 200,
          headers: NO_STORE_HEADERS,
        }
      );
    }

    const pdfBytes = await generateTeamMemberIdCardsPdf(membersToRender, {
      assetBaseUrl: url.origin,
      layout,
    });

    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        ...NO_STORE_HEADERS,
      },
    });
  } catch (error) {
    if (error instanceof TicketingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    console.error('[GET /api/admin/team-access/id-card] Error:', error);
    return NextResponse.json(
      { error: 'Failed to generate Team QR ID card PDF.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
