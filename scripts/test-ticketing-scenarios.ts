import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { getAdminAuth, getAdminFirestore } from '@/lib/firebase/admin';
import {
  TICKETING_COLLECTIONS,
  type ConcertEventDocument,
  type TicketTypeDocument,
} from '@/lib/ticketing/types';
import {
  approveManualBookingByAdmin,
  cancelIndividualTicket,
  createPendingBooking,
  createScannerAccount,
  getBookingById,
  getGateMonitoringSnapshot,
  getTicketsByBookingId,
  updateScannerAccount,
} from '@/lib/ticketing/repository';
import { hashQrToken } from '@/lib/ticketing/qrToken';
import { generateConcertBookingPdf } from '@/lib/pdfTicket';

const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3105';
const FIREBASE_API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '';

async function signInWithEmailPassword(email: string, password: string): Promise<string> {
  assert.ok(FIREBASE_API_KEY, 'NEXT_PUBLIC_FIREBASE_API_KEY must be set');
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FIREBASE_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  );
  const json = (await res.json()) as { idToken?: string; error?: { message?: string } };
  assert.ok(res.ok && json.idToken, `Firebase sign-in failed for ${email}: ${json.error?.message}`);
  return json.idToken;
}

async function run() {
  const runId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const testEventId = `evt-test-${runId}`;
  const testTicketTypeId = `tt-test-${runId}`;
  const adminDb = getAdminFirestore();
  const adminAuth = getAdminAuth();

  const createdUids: string[] = [];
  const createdBookingIds: string[] = [];
  const createdScannerIds: string[] = [];
  const createdLockIds: string[] = [];

  console.log(`\n=== Running 12 Mandatory Ticketing & Multi-Gate Scenarios (${runId}) ===`);
  console.log(`Target Next.js Server: ${BASE_URL}\n`);

  try {
    // Seed isolated test event & ticket type
    const nowIso = new Date().toISOString();
    const testEvent: ConcertEventDocument = {
      eventId: testEventId,
      organizer: 'JAY MEDIA',
      eventName: 'Atif Aslam Live in Nepal (Verification Test)',
      artistName: 'Atif Aslam',
      artistBio: 'Test Harness Event',
      tourSubtitle: 'Subah Aye Na Tour',
      description: 'Isolated verification test event.',
      venue: 'Itahari Stadium, Itahari, Nepal',
      venueCity: 'Itahari, Nepal',
      eventDate: '2026-12-25',
      eventDateDisplay: 'Dec 25, 2026',
      eventTime: '6:00 PM',
      doorsOpenTime: '4:00 PM',
      bannerImage: '/images/official/event-atif.jpg',
      status: 'published',
      termsAndConditions: ['Test term'],
      highlights: ['Live concert test'],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const testTicketType: TicketTypeDocument = {
      ticketTypeId: testTicketTypeId,
      eventId: testEventId,
      category: 'VIP',
      description: 'VIP Test Pass',
      perks: ['Individual QR Entry'],
      originalPrice: 5500,
      discountAmount: 1000,
      finalPrice: 4500,
      currency: 'NPR',
      availableQuantity: 100,
      soldQuantity: 0,
      maxPerOrder: 10,
      status: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await adminDb.collection(TICKETING_COLLECTIONS.EVENTS).doc(testEventId).set(testEvent);
    await adminDb
      .collection(TICKETING_COLLECTIONS.TICKET_TYPES)
      .doc(testTicketTypeId)
      .set(testTicketType);

    // Provision 4 gate scanner accounts (Gate 1..4) + sign them in
    const staffPassword = `GatePass#${runId}!`;
    const gateDefs = [
      { name: 'Scanner Staff A', email: `gate1-${runId}@jaymedia-test.local`, gateId: `GATE-1-${runId}`, gateName: 'Gate 1' },
      { name: 'Scanner Staff B', email: `gate2-${runId}@jaymedia-test.local`, gateId: `GATE-2-${runId}`, gateName: 'Gate 2' },
      { name: 'Scanner Staff C', email: `gate3-${runId}@jaymedia-test.local`, gateId: `GATE-3-${runId}`, gateName: 'Gate 3' },
      { name: 'Scanner Staff D', email: `gate4-${runId}@jaymedia-test.local`, gateId: `GATE-4-${runId}`, gateName: 'Gate 4' },
    ];

    const scanners: Array<{
      scannerId: string;
      uid: string;
      email: string;
      gateId: string;
      idToken: string;
    }> = [];

    for (const def of gateDefs) {
      const created = await createScannerAccount({
        scannerName: def.name,
        email: def.email,
        password: staffPassword,
        assignedGateId: def.gateId,
        assignedGateName: def.gateName,
        eventId: testEventId,
      });
      createdScannerIds.push(created.scannerId);
      createdUids.push(created.uid);
      const idToken = await signInWithEmailPassword(def.email, staffPassword);
      scanners.push({
        scannerId: created.scannerId,
        uid: created.uid,
        email: def.email,
        gateId: created.assignedGateId,
        idToken,
      });
    }

    // Also create a regular non-scanner user for Scenario 10
    const nonScannerEmail = `guest-${runId}@jaymedia-test.local`;
    const nonScannerUser = await adminAuth.createUser({
      email: nonScannerEmail,
      password: staffPassword,
      displayName: 'Regular Guest User',
    });
    createdUids.push(nonScannerUser.uid);
    const nonScannerIdToken = await signInWithEmailPassword(nonScannerEmail, staffPassword);

    // Verify /api/scanner/me works for authenticated scanner
    const meRes = await fetch(`${BASE_URL}/api/scanner/me`, {
      headers: { Authorization: `Bearer ${scanners[0].idToken}` },
    });
    assert.equal(meRes.status, 200, 'Scanner A /api/scanner/me must return 200');
    const meJson = await meRes.json();
    assert.equal(meJson.scanner.scannerId, scanners[0].scannerId);

    // =========================================================================
    // SCENARIO 1: Purchase 1 ticket and verify its unique QR code & PDF
    // =========================================================================
    const singleRes = await createPendingBooking({
      eventId: testEventId,
      ticketTypeId: testTicketTypeId,
      quantity: 1,
      customerName: 'Sita Gurung',
      mobileNumber: '9800000001',
      email: `sita-${runId}@example.com`,
      guestNames: ['Sita Gurung'],
      acceptedTerms: true,
      allowMultipleBookings: true,
    });
    createdBookingIds.push(singleRes.booking.bookingId);
    createdLockIds.push(
      `phone_${testEventId}_+9779800000001`,
      `email_${testEventId}_sita-${runId}@example.com`
    );

    const confirmedSingle = await approveManualBookingByAdmin({
      bookingId: singleRes.booking.bookingId,
      transactionReference: `FONEPAY-S1-${runId}`,
    });
    assert.equal(confirmedSingle.tickets.length, 1);
    assert.equal(confirmedSingle.issuedWithTokens.length, 1);
    const tSingle = confirmedSingle.tickets[0];
    const tokenSingle = confirmedSingle.issuedWithTokens[0].rawToken;
    assert.ok(tokenSingle.startsWith('JMM2_'), 'Token must start with JMM2_');
    assert.equal(hashQrToken(tokenSingle), tSingle.qrTokenHash, 'SHA-256 hash must match stored hash');
    assert.equal(tSingle.ticketStatus, 'valid');
    const singlePdfBytes = await generateConcertBookingPdf(
      confirmedSingle.tickets,
      confirmedSingle.issuedWithTokens
    );
    const singlePdfDoc = await PDFDocument.load(singlePdfBytes);
    assert.equal(singlePdfDoc.getPageCount(), 1, '1 ticket booking must produce 1-page PDF');
    console.log('[PASS] Scenario 1: Purchase 1 ticket -> 1 unique QR code + SHA-256 hash + 1-page PDF');

    // =========================================================================
    // SCENARIO 2: Purchase 5 tickets in 1 booking -> 5 separate QR codes & PDF pages
    // =========================================================================
    const multiGuests = [
      'Aarav Sharma',
      'Bikash Thapa',
      'Chandra Rai',
      'Deepa Karki',
      'Esha Tamang',
    ];
    const multiRes = await createPendingBooking({
      eventId: testEventId,
      ticketTypeId: testTicketTypeId,
      quantity: 5,
      customerName: 'Aarav Sharma',
      mobileNumber: '9810000002',
      email: `aarav-${runId}@example.com`,
      guestNames: multiGuests,
      acceptedTerms: true,
      allowMultipleBookings: true,
    });
    createdBookingIds.push(multiRes.booking.bookingId);
    createdLockIds.push(
      `phone_${testEventId}_+9779810000002`,
      `email_${testEventId}_aarav-${runId}@example.com`
    );

    const confirmedMulti = await approveManualBookingByAdmin({
      bookingId: multiRes.booking.bookingId,
      transactionReference: `FONEPAY-S2-${runId}`,
    });
    assert.equal(confirmedMulti.tickets.length, 5, 'Must create 5 individual tickets');
    assert.equal(confirmedMulti.booking.bookingId, multiRes.booking.bookingId);

    const uniqueIds = new Set(confirmedMulti.tickets.map((t) => t.ticketId));
    const uniqueTokens = new Set(confirmedMulti.issuedWithTokens.map((i) => i.rawToken));
    const uniqueHashes = new Set(confirmedMulti.tickets.map((t) => t.qrTokenHash));
    assert.equal(uniqueIds.size, 5, 'All 5 Ticket IDs must be unique');
    assert.equal(uniqueTokens.size, 5, 'All 5 QR tokens must be cryptographically unique');
    assert.equal(uniqueHashes.size, 5, 'All 5 QR hashes must be unique');
    for (let idx = 0; idx < 5; idx++) {
      assert.equal(confirmedMulti.tickets[idx].bookingId, multiRes.booking.bookingId);
      assert.equal(confirmedMulti.tickets[idx].guestName, multiGuests[idx]);
      assert.equal(confirmedMulti.tickets[idx].guestNumber, idx + 1);
      assert.equal(confirmedMulti.tickets[idx].totalGuestsInBooking, 5);
    }

    // Verify PDF download endpoint returns 5 pages
    const dlRes = await fetch(
      `${BASE_URL}/api/tickets/${multiRes.booking.bookingId}/download?token=${encodeURIComponent(
        multiRes.booking.accessToken
      )}`
    );
    assert.equal(dlRes.status, 200, 'PDF download endpoint must succeed');
    const dlBuf = new Uint8Array(await dlRes.arrayBuffer());
    const multiPdfDoc = await PDFDocument.load(dlBuf);
    assert.equal(multiPdfDoc.getPageCount(), 5, '5-ticket booking must generate 5 PDF pages');
    console.log('[PASS] Scenario 2: Purchase 5 tickets -> 5 unique Ticket IDs, 5 QR tokens, 5-page PDF');

    const multiTokens = confirmedMulti.issuedWithTokens.map((x) => x.rawToken);

    // =========================================================================
    // SCENARIO 3: Scan 1 ticket (#1) -> only that ticket becomes USED; others stay VALID
    // =========================================================================
    const s3Res = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${scanners[0].idToken}`,
      },
      body: JSON.stringify({ token: multiTokens[0] }),
    });
    assert.equal(s3Res.status, 200);
    const s3Json = await s3Res.json();
    assert.equal(s3Json.valid, true);
    assert.equal(s3Json.scanResult, 'SUCCESS');
    assert.equal(s3Json.ticket.ticketId, confirmedMulti.tickets[0].ticketId);
    assert.equal(s3Json.ticket.guestName, 'Aarav Sharma');

    const bookingAfterS3 = await getBookingById(multiRes.booking.bookingId);
    assert.equal(bookingAfterS3?.bookingStatus, 'confirmed', 'Booking must stay confirmed');

    const ticketsAfterS3 = await getTicketsByBookingId(multiRes.booking.bookingId);
    assert.equal(ticketsAfterS3[0].ticketStatus, 'used');
    assert.equal(ticketsAfterS3[1].ticketStatus, 'valid');
    assert.equal(ticketsAfterS3[2].ticketStatus, 'valid');
    assert.equal(ticketsAfterS3[3].ticketStatus, 'valid');
    assert.equal(ticketsAfterS3[4].ticketStatus, 'valid');
    console.log('[PASS] Scenario 3: Ticket #1 marked USED; Tickets #2-#5 & Booking remain valid/confirmed');

    // =========================================================================
    // SCENARIO 4: Scan another ticket (#2) from same booking -> stays valid and succeeds
    // =========================================================================
    const s4Res = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${scanners[1].idToken}`,
      },
      body: JSON.stringify({ token: multiTokens[1] }),
    });
    assert.equal(s4Res.status, 200);
    const s4Json = await s4Res.json();
    assert.equal(s4Json.valid, true);
    assert.equal(s4Json.scanResult, 'SUCCESS');
    assert.equal(s4Json.ticket.guestName, 'Bikash Thapa');
    console.log('[PASS] Scenario 4: Ticket #2 from same booking verified and checked in at Gate 2');

    // =========================================================================
    // SCENARIO 5: Scan same QR (#1) twice sequentially -> rejected ALREADY_USED
    // =========================================================================
    const s5Res = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${scanners[2].idToken}`,
      },
      body: JSON.stringify({ token: multiTokens[0] }),
    });
    assert.equal(s5Res.status, 409);
    const s5Json = await s5Res.json();
    assert.equal(s5Json.valid, false);
    assert.equal(s5Json.scanResult, 'ALREADY_USED');
    assert.equal(s5Json.previousCheckIn.gateId, scanners[0].gateId);
    console.log('[PASS] Scenario 5: Sequential duplicate scan rejected as ALREADY_USED with prior check-in info');

    // =========================================================================
    // SCENARIO 6: Simultaneous scan of same QR (#3) from 2 different scanners
    // =========================================================================
    const [s6A, s6B] = await Promise.all([
      fetch(`${BASE_URL}/api/scanner/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${scanners[0].idToken}`,
        },
        body: JSON.stringify({ token: multiTokens[2] }),
      }).then(async (r) => ({ status: r.status, body: await r.json() })),
      fetch(`${BASE_URL}/api/scanner/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${scanners[1].idToken}`,
        },
        body: JSON.stringify({ token: multiTokens[2] }),
      }).then(async (r) => ({ status: r.status, body: await r.json() })),
    ]);

    const s6Results = [s6A, s6B];
    const s6SuccessCount = s6Results.filter(
      (r) => r.status === 200 && r.body.scanResult === 'SUCCESS'
    ).length;
    const s6DuplicateCount = s6Results.filter(
      (r) => r.status === 409 && r.body.scanResult === 'ALREADY_USED'
    ).length;
    assert.equal(s6SuccessCount, 1, `Expected exactly 1 SUCCESS, got ${JSON.stringify(s6Results)}`);
    assert.equal(s6DuplicateCount, 1, `Expected exactly 1 ALREADY_USED, got ${JSON.stringify(s6Results)}`);
    console.log('[PASS] Scenario 6: Simultaneous 2-device scan of same QR -> strictly 1 SUCCESS, 1 ALREADY_USED');

    // =========================================================================
    // SCENARIO 7: Simultaneous scan of 2 different valid tickets (#4 and #5)
    // =========================================================================
    const [s7A, s7B] = await Promise.all([
      fetch(`${BASE_URL}/api/scanner/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${scanners[2].idToken}`,
        },
        body: JSON.stringify({ token: multiTokens[3] }),
      }).then(async (r) => ({ status: r.status, body: await r.json() })),
      fetch(`${BASE_URL}/api/scanner/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${scanners[3].idToken}`,
        },
        body: JSON.stringify({ token: multiTokens[4] }),
      }).then(async (r) => ({ status: r.status, body: await r.json() })),
    ]);
    assert.equal(s7A.status, 200);
    assert.equal(s7A.body.scanResult, 'SUCCESS');
    assert.equal(s7B.status, 200);
    assert.equal(s7B.body.scanResult, 'SUCCESS');
    console.log('[PASS] Scenario 7: Simultaneous scan of 2 different tickets -> both Gate 3 & Gate 4 succeed');

    // =========================================================================
    // SCENARIO 8: Cancel a ticket and scan it -> rejected as CANCELLED
    // =========================================================================
    const cancelTargetRes = await createPendingBooking({
      eventId: testEventId,
      ticketTypeId: testTicketTypeId,
      quantity: 2,
      customerName: 'Ramesh Bhandari',
      mobileNumber: '9820000003',
      email: `ramesh-${runId}@example.com`,
      guestNames: ['Ramesh Bhandari', 'Gita Bhandari'],
      acceptedTerms: true,
      allowMultipleBookings: true,
    });
    createdBookingIds.push(cancelTargetRes.booking.bookingId);
    createdLockIds.push(
      `phone_${testEventId}_+9779820000003`,
      `email_${testEventId}_ramesh-${runId}@example.com`
    );

    const confirmedCancelPair = await approveManualBookingByAdmin({
      bookingId: cancelTargetRes.booking.bookingId,
      transactionReference: `FONEPAY-S8-${runId}`,
    });

    await cancelIndividualTicket(confirmedCancelPair.tickets[0].ticketId);
    const s8Res = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${scanners[0].idToken}`,
      },
      body: JSON.stringify({ token: confirmedCancelPair.issuedWithTokens[0].rawToken }),
    });
    assert.equal(s8Res.status, 409);
    const s8Json = await s8Res.json();
    assert.equal(s8Json.valid, false);
    assert.equal(s8Json.scanResult, 'CANCELLED');

    // Confirm second ticket in that booking is still valid
    const s8SiblingRes = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${scanners[0].idToken}`,
      },
      body: JSON.stringify({ token: confirmedCancelPair.issuedWithTokens[1].rawToken }),
    });
    assert.equal(s8SiblingRes.status, 200);
    console.log('[PASS] Scenario 8: Cancelled ticket rejected as CANCELLED; sibling ticket remained valid');

    // =========================================================================
    // SCENARIO 9: Scan invalid or unknown QR token -> rejected INVALID + audit logged
    // =========================================================================
    const s9Res = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${scanners[1].idToken}`,
      },
      body: JSON.stringify({ token: `JMM2_FAKE-FORGED-TOKEN-${runId}` }),
    });
    assert.equal(s9Res.status, 404);
    const s9Json = await s9Res.json();
    assert.equal(s9Json.valid, false);
    assert.equal(s9Json.scanResult, 'INVALID');
    console.log('[PASS] Scenario 9: Unknown/forged QR token rejected as INVALID and audit logged');

    // =========================================================================
    // SCENARIO 10: Unauthorized / non-scanner / disabled scanner -> rejected
    // =========================================================================
    const s10NoAuth = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: tokenSingle }),
    });
    assert.equal(s10NoAuth.status, 401, 'Missing Authorization header must return 401');

    const s10NonScanner = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${nonScannerIdToken}`,
      },
      body: JSON.stringify({ token: tokenSingle }),
    });
    assert.equal(s10NonScanner.status, 403, 'Non-scanner Firebase user must return 403');

    await updateScannerAccount({ scannerId: scanners[3].scannerId, active: false });
    const s10Disabled = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${scanners[3].idToken}`,
      },
      body: JSON.stringify({ token: tokenSingle }),
    });
    assert.equal(s10Disabled.status, 403, 'Disabled scanner must return 403');
    await updateScannerAccount({ scannerId: scanners[3].scannerId, active: true });
    console.log('[PASS] Scenario 10: Unauthorized, non-scanner (403), and disabled scanner (403) blocked');

    // =========================================================================
    // SCENARIO 11: Simulate network failure during scanning -> ticket remains valid, retry succeeds
    // =========================================================================
    const controller = new AbortController();
    controller.abort();
    let aborted = false;
    try {
      await fetch(`${BASE_URL}/api/scanner/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${scanners[0].idToken}`,
        },
        body: JSON.stringify({ token: tokenSingle }),
        signal: controller.signal,
      });
    } catch {
      aborted = true;
    }
    assert.equal(aborted, true, 'Network failure / abort must reject without false confirmation');
    const singleTicketsBeforeRetry = await getTicketsByBookingId(singleRes.booking.bookingId);
    assert.equal(singleTicketsBeforeRetry[0].ticketStatus, 'valid', 'Ticket must remain valid after network drop');

    const retryRes = await fetch(`${BASE_URL}/api/scanner/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${scanners[0].idToken}`,
      },
      body: JSON.stringify({ token: tokenSingle }),
    });
    assert.equal(retryRes.status, 200);
    const retryJson = await retryRes.json();
    assert.equal(retryJson.scanResult, 'SUCCESS');
    console.log('[PASS] Scenario 11: Network failure left ticket VALID; subsequent retry succeeded cleanly');

    // =========================================================================
    // SCENARIO 12: Verify Admin Monitoring Stats & Audit Logs accuracy
    // =========================================================================
    // Check monitoring auth protection (401 without admin token)
    const monUnauth = await fetch(`${BASE_URL}/api/admin/ticketing/monitoring`);
    assert.equal(monUnauth.status, 401, 'Admin monitoring endpoint must reject unauthenticated requests');

    const snapshot = await getGateMonitoringSnapshot(testEventId);
    // Issued tickets: 1 (single) + 5 (multi) + 2 (cancel pair) = 8 tickets total
    // Checked in: 5 (multi) + 1 (sibling of cancel pair) + 1 (single after retry) = 7 checked in
    // Cancelled: 1 (cancel pair[0])
    // Remaining valid: 0
    assert.equal(snapshot.stats.totalTicketsIssued, 8, 'Issued count must be 8');
    assert.equal(snapshot.stats.totalGuestsCheckedIn, 7, 'Checked in count must be 7');
    assert.equal(snapshot.stats.totalCancelledTickets, 1, 'Cancelled count must be 1');
    assert.equal(snapshot.stats.remainingGuests, 0, 'Remaining valid count must be 0');
    assert.ok(snapshot.stats.duplicateScanAttempts >= 2, 'Already scanned (duplicate) attempts must be >= 2');
    assert.ok(snapshot.stats.rejectedScans >= 2, 'Rejected scans (cancelled + invalid only, excluding already scanned) must be >= 2');
    assert.ok(snapshot.stats.entriesByGate.length >= 4, 'Entries across Gates 1-4 must be tracked');
    assert.ok(snapshot.stats.entriesByScanner.length >= 4, 'Entries across Scanners A-D must be tracked');
    console.log('[PASS] Scenario 12: Admin real-time monitoring stats & scan audit logs verified');

    console.log('\n🎉 ALL 12 MANDATORY SCENARIOS PASSED 100%!\n');
  } finally {
    // Cleanup isolated test records so production Firestore & Auth remain pristine
    console.log('Cleaning up isolated test Firestore records & Firebase Auth users...');
    const cleanupByQuery = async (col: string, field: string, value: string) => {
      const snap = await adminDb.collection(col).where(field, '==', value).get();
      await Promise.all(snap.docs.map((d) => d.ref.delete()));
    };

    await Promise.all([
      cleanupByQuery(TICKETING_COLLECTIONS.BOOKINGS, 'eventId', testEventId),
      cleanupByQuery(TICKETING_COLLECTIONS.PAYMENTS, 'eventId', testEventId),
      cleanupByQuery(TICKETING_COLLECTIONS.TICKETS, 'eventId', testEventId),
      cleanupByQuery(TICKETING_COLLECTIONS.SCAN_LOGS, 'eventId', testEventId),
      cleanupByQuery(TICKETING_COLLECTIONS.TICKET_TYPES, 'eventId', testEventId),
      adminDb.collection(TICKETING_COLLECTIONS.EVENTS).doc(testEventId).delete().catch(() => {}),
      ...createdScannerIds.map((id) =>
        adminDb.collection(TICKETING_COLLECTIONS.SCANNERS).doc(id).delete().catch(() => {})
      ),
      ...createdLockIds.map((id) =>
        adminDb.collection(TICKETING_COLLECTIONS.BOOKING_LOCKS).doc(id).delete().catch(() => {})
      ),
      ...createdUids.map((uid) => adminAuth.deleteUser(uid).catch(() => {})),
    ]);
    console.log('Cleanup complete.');
  }
}

run().catch((err) => {
  console.error('\n❌ TEST SUITE FAILED:', err);
  process.exit(1);
});
