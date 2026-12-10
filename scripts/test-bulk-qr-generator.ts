import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { PDFDocument } from 'pdf-lib';
import { getAdminAuth, getAdminFirestore } from '@/lib/firebase/admin';
import {
  TICKETING_COLLECTIONS,
  type ConcertEventDocument,
  type TicketTypeDocument,
} from '@/lib/ticketing/types';
import {
  cancelQrBatch,
  createScannerAccount,
  deleteQrBatch,
  generateBulkGuestQrBatch,
  getGateMonitoringSnapshot,
  getQrBatchTickets,
  listQrBatches,
  verifyTicketQrScan,
} from '@/lib/ticketing/repository';
import {
  generateCompactQrGridPdf,
  generateConcertBookingPdf,
  resolveRawTokenForTicket,
} from '@/lib/pdfTicket';
import { createZipArchive } from '@/lib/zipExport';

async function run() {
  const runId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const testEventId = `evt-bulk-test-${runId}`;
  const testTicketTypeId = `tt-bulk-test-${runId}`;
  const adminDb = getAdminFirestore();
  const adminAuth = getAdminAuth();

  let createdBatchId = '';
  let scannerUid = '';
  let scannerId = '';

  console.log(`\n=== Testing 1,600-QR Bulk Generator & Gate Verification (${runId}) ===\n`);

  try {
    const nowIso = new Date().toISOString();
    const testEvent: ConcertEventDocument = {
      eventId: testEventId,
      organizer: 'JAY MEDIA',
      eventName: 'Atif Aslam Live in Nepal (1600 QR Test)',
      artistName: 'Atif Aslam',
      artistBio: 'Bulk QR test event',
      tourSubtitle: 'Subah Aye Na Tour',
      description: 'Isolated bulk QR test.',
      venue: 'Itahari Stadium, Itahari, Nepal',
      venueCity: 'Itahari, Nepal',
      eventDate: '2026-12-25',
      eventDateDisplay: 'Dec 25, 2026',
      eventTime: '6:00 PM',
      doorsOpenTime: '4:00 PM',
      bannerImage: '/images/official/event-atif.jpg',
      status: 'published',
      termsAndConditions: ['Test term'],
      highlights: ['Bulk pass test'],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const testTicketType: TicketTypeDocument = {
      ticketTypeId: testTicketTypeId,
      eventId: testEventId,
      category: 'General',
      description: 'Test general',
      perks: ['Entry'],
      originalPrice: 5500,
      discountAmount: 1000,
      finalPrice: 4500,
      currency: 'NPR',
      availableQuantity: 2000,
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

    const scanner = await createScannerAccount({
      scannerName: 'Bulk Test Gate 1',
      email: `bulk-gate-${runId}@jaymedia-test.local`,
      password: `BulkPass#${runId}!`,
      assignedGateId: `GATE-1-${runId}`,
      assignedGateName: 'Gate 1',
      eventId: testEventId,
    });
    scannerUid = scanner.uid;
    scannerId = scanner.scannerId;

    // 1. Generate exact 1,600 passes (48 + 240 + 8 + 1304 = 1600)
    const generated = await generateBulkGuestQrBatch({
      eventId: testEventId,
      label: '1600 Concert Preset Batch',
      notes: 'VIP Lounge + Table Access + Premium Lounge + General',
      categories: [
        { category: 'VIP LOUNGE', quantity: 48, guestPrefix: 'VIP Lounge Guest' },
        { category: 'TABLE ACCESS', quantity: 240, guestPrefix: 'Table Access Guest' },
        { category: 'PREMIUM LOUNGE', quantity: 8, guestPrefix: 'Premium Lounge Guest' },
        { category: 'GENERAL', quantity: 1304, guestPrefix: 'General Guest' },
      ],
      createdByEmail: 'admin@jaymediamanagement.com',
    });
    createdBatchId = generated.batch.batchId;

    assert.equal(generated.batch.totalQuantity, 1600, 'Batch total must be 1600');
    assert.equal(generated.tickets.length, 1600, 'Must create 1600 ticket docs');

    const idSet = new Set(generated.tickets.map((t) => t.ticketId));
    const hashSet = new Set(generated.tickets.map((t) => t.qrTokenHash));
    const tokenSet = new Set(generated.issuedWithTokens.map((x) => x.rawToken));
    assert.equal(idSet.size, 1600, 'All 1600 Ticket IDs must be unique');
    assert.equal(hashSet.size, 1600, 'All 1600 SHA-256 QR hashes must be unique');
    assert.equal(tokenSet.size, 1600, 'All 1600 QR tokens must be unique');
    console.log('[PASS] 1. Generated 1,600 unique Firestore tickets (48 + 240 + 8 + 1,304)');

    // 2. Verify category counts persisted in Firestore
    const listedBatches = await listQrBatches(testEventId);
    assert.equal(listedBatches.length, 1);
    assert.equal((await getQrBatchTickets(createdBatchId, 'VIP LOUNGE')).length, 48);
    assert.equal((await getQrBatchTickets(createdBatchId, 'TABLE ACCESS')).length, 240);
    assert.equal((await getQrBatchTickets(createdBatchId, 'PREMIUM LOUNGE')).length, 8);
    assert.equal((await getQrBatchTickets(createdBatchId, 'GENERAL')).length, 1304);
    console.log('[PASS] 2. Firestore category queries match 48 / 240 / 8 / 1,304');

    // 3. Test Grid PDF (12 per A4 page -> 48 VIP passes = 4 pages), Full PDF (8 Premium = 8 pages), & ZIP export
    const vipTickets = await getQrBatchTickets(createdBatchId, 'VIP LOUNGE');
    const vipGridPdf = await generateCompactQrGridPdf(vipTickets);
    const vipGridDoc = await PDFDocument.load(vipGridPdf);
    assert.equal(vipGridDoc.getPageCount(), 4, '48 VIP passes at 12/page must yield 4 pages');

    const premTickets = await getQrBatchTickets(createdBatchId, 'PREMIUM LOUNGE');
    const premFullPdf = await generateConcertBookingPdf(premTickets);
    const premFullDoc = await PDFDocument.load(premFullPdf);
    assert.equal(premFullDoc.getPageCount(), 8, '8 Premium Lounge passes must yield 8 pages');
    const firstPassSize = premFullDoc.getPage(0).getSize();
    assert.equal(firstPassSize.width, 560, 'Compact ticket width must be 560 pt (non-A4)');
    assert.equal(firstPassSize.height, 320, 'Compact ticket height must be 320 pt (non-A4)');

    const pngSamples = await Promise.all(
      premTickets.map(async (t) => ({
        path: `PREMIUM_LOUNGE/${t.ticketId}.png`,
        data: new Uint8Array(await QRCode.toBuffer(resolveRawTokenForTicket(t))),
      }))
    );
    const zipBytes = createZipArchive(pngSamples);
    assert.equal(zipBytes[0], 0x50); // 'P'
    assert.equal(zipBytes[1], 0x4b); // 'K'
    console.log('[PASS] 3. Exported Grid PDF (4 pages/48 VIP), Full PDF (8 pages/8 Premium), and PK ZIP');

    // 4. Scan 1 ticket from VIP LOUNGE and 1 from TABLE ACCESS -> verify atomic check-in & duplicate block
    const vipToken0 = resolveRawTokenForTicket(vipTickets[0]);
    const tableTickets = await getQrBatchTickets(createdBatchId, 'TABLE ACCESS');
    const tableToken0 = resolveRawTokenForTicket(tableTickets[0]);

    const scanVip = await verifyTicketQrScan({ rawInput: vipToken0, scanner });
    assert.equal(scanVip.valid, true);
    assert.equal(scanVip.scanResult, 'SUCCESS');
    assert.equal(scanVip.ticket?.ticketCategory, 'VIP LOUNGE');

    const scanVipDup = await verifyTicketQrScan({ rawInput: vipToken0, scanner });
    assert.equal(scanVipDup.valid, false);
    assert.equal(scanVipDup.scanResult, 'ALREADY_USED');

    const scanTable = await verifyTicketQrScan({ rawInput: tableToken0, scanner });
    assert.equal(scanTable.valid, true);
    assert.equal(scanTable.scanResult, 'SUCCESS');
    assert.equal(scanTable.ticket?.ticketCategory, 'TABLE ACCESS');

    const monitoring = await getGateMonitoringSnapshot(testEventId);
    assert.equal(monitoring.stats.totalTicketsIssued, 1600);
    assert.equal(monitoring.stats.totalGuestsCheckedIn, 2);
    assert.equal(monitoring.stats.remainingGuests, 1598);
    assert.equal(monitoring.stats.duplicateScanAttempts, 1);
    assert.equal(monitoring.stats.entriesByCategory.length, 4);
    console.log('[PASS] 4. Atomic Gate Scanner & Real-Time Monitoring reflect all 4 categories');

    // 5. Ensure active batch cannot be deleted before cancellation
    await assert.rejects(
      () => deleteQrBatch(createdBatchId),
      /Cancel the batch before deleting it/
    );

    // 6. Cancel remaining valid passes in batch -> verify remaining 1,598 get cancelled and 2 used stay used
    const cancelRes = await cancelQrBatch(createdBatchId);
    assert.equal(cancelRes.cancelledCount, 1598);
    const vipToken1 = resolveRawTokenForTicket(vipTickets[1]);
    const scanCancelled = await verifyTicketQrScan({ rawInput: vipToken1, scanner });
    assert.equal(scanCancelled.valid, false);
    assert.equal(scanCancelled.scanResult, 'CANCELLED');
    console.log('[PASS] 5. Batch cancellation marks 1,598 unused passes CANCELLED & blocks entry');

    // 7. Delete cancelled batch -> removes qrBatches doc & all 1,600 ticket docs
    const delRes = await deleteQrBatch(createdBatchId);
    assert.equal(delRes.deleted, true);
    assert.equal(delRes.deletedTicketsCount, 1600);
    assert.equal((await listQrBatches(testEventId)).length, 0);
    assert.equal((await getQrBatchTickets(createdBatchId)).length, 0);
    console.log('[PASS] 6. Cancelled batch permanently deleted along with all 1,600 ticket docs');

    console.log('\n🎉 ALL 1,600-QR BULK GENERATOR CHECKS PASSED!\n');
  } finally {
    console.log('Cleaning up isolated bulk test Firestore docs & scanner user...');
    const deleteByQuery = async (col: string, field: string, value: string) => {
      const snap = await adminDb.collection(col).where(field, '==', value).get();
      const CHUNK = 400;
      for (let i = 0; i < snap.docs.length; i += CHUNK) {
        const batch = adminDb.batch();
        for (const doc of snap.docs.slice(i, i + CHUNK)) {
          batch.delete(doc.ref);
        }
        await batch.commit();
      }
    };

    await Promise.all([
      deleteByQuery(TICKETING_COLLECTIONS.TICKETS, 'eventId', testEventId),
      deleteByQuery(TICKETING_COLLECTIONS.SCAN_LOGS, 'eventId', testEventId),
      deleteByQuery(TICKETING_COLLECTIONS.QR_BATCHES, 'eventId', testEventId),
      deleteByQuery(TICKETING_COLLECTIONS.TICKET_TYPES, 'eventId', testEventId),
      adminDb.collection(TICKETING_COLLECTIONS.EVENTS).doc(testEventId).delete().catch(() => {}),
      scannerId
        ? adminDb.collection(TICKETING_COLLECTIONS.SCANNERS).doc(scannerId).delete().catch(() => {})
        : Promise.resolve(),
      scannerUid ? adminAuth.deleteUser(scannerUid).catch(() => {}) : Promise.resolve(),
    ]);
    console.log('Cleanup complete.');
  }
}

run().catch((err) => {
  console.error('\n❌ BULK QR TEST FAILED:', err);
  process.exit(1);
});
