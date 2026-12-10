import assert from 'node:assert/strict';
import {
  cancelQrBatch,
  deleteQrBatch,
  generateBulkGuestQrBatch,
  getQrBatchTickets,
  listQrBatches,
  verifyTicketQrScan,
} from '@/lib/ticketing/repository';
import { resolveRawTokenForTicket } from '@/lib/pdfTicket';
import type { ScannerDocument } from '@/lib/ticketing/types';

async function run() {
  console.log('\n=== Testing Bulk Batch Cancel + Delete Workflow (1,600 Passes) ===\n');

  const generated = await generateBulkGuestQrBatch({
    label: 'Delete Flow Verification Batch',
    notes: 'Testing cancel-before-delete rule and full ticket cleanup',
    categories: [
      { category: 'VIP LOUNGE', quantity: 48, guestPrefix: 'VIP Lounge Guest' },
      { category: 'TABLE ACCESS', quantity: 240, guestPrefix: 'Table Access Guest' },
      { category: 'PREMIUM LOUNGE', quantity: 8, guestPrefix: 'Premium Lounge Guest' },
      { category: 'GENERAL', quantity: 1304, guestPrefix: 'General Guest' },
    ],
    createdByEmail: 'admin@jaymediamanagement.com',
  });

  const batchId = generated.batch.batchId;
  assert.equal(generated.batch.totalQuantity, 1600);
  assert.equal(generated.tickets.length, 1600);
  console.log(`[PASS] 1. Generated active batch ${batchId} with 1,600 passes`);

  // Attempt delete while still active -> must reject
  await assert.rejects(
    () => deleteQrBatch(batchId),
    /Cancel the batch before deleting it/
  );
  console.log('[PASS] 2. Active batch deletion rejected (Cancel required first)');

  // Cancel batch
  const cancelRes = await cancelQrBatch(batchId);
  assert.equal(cancelRes.batch?.status, 'cancelled');
  assert.equal(cancelRes.cancelledCount, 1600);
  console.log('[PASS] 3. Cancelled batch marked 1,600 passes as cancelled');

  // Verify scanner rejects cancelled pass from cancelled batch
  const mockScanner: ScannerDocument = {
    scannerId: 'SCN-TEST-1',
    uid: 'uid-test-1',
    email: 'gate1@jaymediamanagement.com',
    scannerName: 'Gate 1 Staff',
    assignedGateId: 'GATE-1',
    assignedGateName: 'Gate 1',
    eventId: generated.batch.eventId,
    active: true,
    totalScans: 0,
    successfulEntries: 0,
    rejectedScans: 0,
    lastScanAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const scanRes = await verifyTicketQrScan({
    rawInput: resolveRawTokenForTicket(generated.tickets[0]),
    scanner: mockScanner,
  });
  assert.equal(scanRes.valid, false);
  assert.equal(scanRes.scanResult, 'CANCELLED');
  console.log('[PASS] 4. Gate scanner rejected pass from cancelled batch');

  // Delete cancelled batch -> removes batch + all 1,600 tickets
  const delRes = await deleteQrBatch(batchId);
  assert.equal(delRes.deleted, true);
  assert.equal(delRes.deletedTicketsCount, 1600);
  assert.equal((await listQrBatches()).length, 0);
  assert.equal((await getQrBatchTickets(batchId)).length, 0);
  console.log('[PASS] 5. Deleted cancelled batch and removed all 1,600 passes cleanly\n');
}

run().catch((err) => {
  console.error('\n❌ BATCH DELETE TEST FAILED:', err);
  process.exit(1);
});
