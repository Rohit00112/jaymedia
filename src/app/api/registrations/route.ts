import { connection, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/backend/auth';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  extractClientIp,
} from '@/lib/security/rateLimit';
import { isSafeHttpOrRelativeUrl } from '@/lib/security/sanitize';
import {
  REGISTRATION_STATUSES,
  registrationSchema,
  type RegistrationStatus,
} from '@/lib/validations/registration';
import {
  deleteRegistrationRepo,
  getEventRepo,
  getRegistrationRepo,
  listRegistrationsRepo,
  upsertRegistrationRepo,
} from '@/lib/backend/repository';

export async function GET(request: Request) {
  await connection();
  try {
    const { searchParams } = new URL(request.url);
    const codeParam = searchParams.get('code')?.trim().toUpperCase();
    const phoneLast4 = searchParams.get('phoneLast4')?.trim();
    const eventSlug = searchParams.get('eventSlug')?.trim();
    const status = searchParams.get('status')?.trim();

    if (codeParam) {
      const clientIp = extractClientIp(request);
      const lookupLimit = checkRateLimit({
        bucket: 'registration-lookup',
        key: clientIp,
        maxRequests: 25,
        windowMs: 5 * 60 * 1000,
      });
      if (!lookupLimit.allowed) {
        return NextResponse.json(
          { error: 'Too many status lookup attempts. Please wait a moment.' },
          { status: 429, headers: buildRateLimitHeaders(lookupLimit) }
        );
      }

      const found = await getRegistrationRepo(codeParam);
      if (!found) {
        return NextResponse.json(
          {
            error: `No registration found for code "${codeParam}". Please verify your code or contact our Biratnagar desk.`,
          },
          { status: 404 }
        );
      }

      const auth = await verifyAdminRequest(request);
      if (auth.authenticated) {
        return NextResponse.json({ record: found });
      }

      const digits = found.phone.replace(/\D/g, '');
      const hasValidPhoneCheck =
        Boolean(phoneLast4) &&
        /^\d{4}$/.test(phoneLast4!) &&
        digits.endsWith(phoneLast4!);

      // Return strictly non-PII status summary publicly (full record reserved for admin)
      return NextResponse.json(
        {
          record: {
            userCode: found.userCode,
            eventSlug: found.eventSlug,
            eventTitle: found.eventTitle,
            auditionMode: found.auditionMode,
            auditionHub: found.auditionHub,
            status: found.status,
            submittedAt: found.submittedAt,
            ...(hasValidPhoneCheck ? { name: found.name } : {}),
          },
        },
        { headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }

    // Listing all contestant registrations contains PII — administrator access strictly required
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: 'Unauthorized. Administrator access required.' },
        { status: 401 }
      );
    }

    const records = await listRegistrationsRepo({ eventSlug, status });
    return NextResponse.json(
      { records },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err) {
    console.error('[API Registrations GET Error]:', err);
    return NextResponse.json({ records: [] });
  }
}

export async function POST(request: Request) {
  try {
    const clientIp = extractClientIp(request);
    const submitLimit = checkRateLimit({
      bucket: 'registration-create',
      key: clientIp,
      maxRequests: 8,
      windowMs: 15 * 60 * 1000,
    });
    if (!submitLimit.allowed) {
      return NextResponse.json(
        {
          error:
            'Too many registration submissions from your network. Please wait a few minutes.',
        },
        { status: 429, headers: buildRateLimitHeaders(submitLimit) }
      );
    }

    const body = await request.json();
    const parsed = registrationSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Validation failed. Please review all required fields.',
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const rawVideoUrl = d.auditionVideoUrl?.trim() || '';
    if (rawVideoUrl && !isSafeHttpOrRelativeUrl(rawVideoUrl)) {
      return NextResponse.json(
        { error: 'Audition video URL must be a valid https:// or http:// link.' },
        { status: 400 }
      );
    }
    const eventMeta = await getEventRepo(d.eventSlug);
    const prefix = eventMeta?.codePrefix || 'NKI';
    const eventTitle = eventMeta?.title || 'Nepal Kids Idol';

    let userCode = `${prefix}-${Math.floor(100000 + Math.random() * 900000)}`;
    while (await getRegistrationRepo(userCode)) {
      userCode = `${prefix}-${Math.floor(100000 + Math.random() * 900000)}`;
    }

    const record = await upsertRegistrationRepo({
      userCode,
      eventSlug: d.eventSlug,
      eventTitle,
      name: d.name.trim(),
      phone: d.phone.trim(),
      age: d.age,
      gender: d.gender,
      address: d.address.trim(),
      school: d.school.trim(),
      hobbies: d.hobbies?.trim() || '',
      auditionMode: d.auditionMode,
      auditionVideoUrl: d.auditionVideoUrl?.trim() || '',
      photoFilename: d.photoFilename?.trim() || '',
      parentName: d.parentName.trim(),
      parentEmail: d.parentEmail?.trim() || '',
      parentPhone: d.parentPhone?.trim() || d.phone.trim(),
      paymentTransactionId: d.paymentTransactionId?.trim() || '',
      paymentReceiptFilename: d.paymentReceiptFilename?.trim() || '',
      status: 'Pending QR Verification',
      auditionHub:
        d.auditionMode === 'Online Video Audition'
          ? 'Online Global Desk — Jay Media Digital Portal'
          : 'Central Mall, Main Road, Biratnagar',
      adminNotes: '',
      submittedAt: new Date().toISOString(),
    });

    return NextResponse.json(
      {
        success: true,
        userCode,
        record,
      },
      { status: 201 }
    );
  } catch {
    return NextResponse.json(
      { error: 'Unable to process registration request.' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: 'Unauthorized. Administrator access required.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const userCode = String(body.userCode || '')
      .trim()
      .toUpperCase();
    const existing = userCode ? await getRegistrationRepo(userCode) : undefined;

    if (!existing) {
      return NextResponse.json(
        { error: `Registration "${userCode}" not found.` },
        { status: 404 }
      );
    }

    const nextStatus = body.status as RegistrationStatus | undefined;
    if (
      nextStatus !== undefined &&
      !REGISTRATION_STATUSES.includes(nextStatus)
    ) {
      return NextResponse.json(
        { error: 'Invalid registration status.' },
        { status: 400 }
      );
    }

    const updated = await upsertRegistrationRepo({
      ...existing,
      ...(nextStatus !== undefined && { status: nextStatus }),
      ...(body.adminNotes !== undefined && {
        adminNotes: String(body.adminNotes).trim(),
      }),
      ...(body.auditionHub !== undefined && {
        auditionHub: String(body.auditionHub).trim(),
      }),
    });

    return NextResponse.json({
      success: true,
      record: updated,
    });
  } catch {
    return NextResponse.json(
      { error: 'Unable to update registration.' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const auth = await verifyAdminRequest(request);
  if (!auth.authenticated) {
    return NextResponse.json(
      { error: 'Unauthorized. Administrator access required.' },
      { status: 401 }
    );
  }

  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code')?.trim().toUpperCase();
  if (!code) {
    return NextResponse.json(
      { error: 'Registration userCode is required.' },
      { status: 400 }
    );
  }
  await deleteRegistrationRepo(code);
  return NextResponse.json({ success: true, userCode: code });
}
