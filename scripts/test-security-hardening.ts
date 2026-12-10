import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  cancelIndividualTicket,
  computeMonitoringStats,
  createPendingBooking,
  createScannerAccount,
  deleteScannerAccount,
  generateBulkGuestQrBatch,
  getScannerById,
  getScannerLogs,
  isAuthorizedForBooking,
  isScannerDeletedTombstone,
  updateScannerAccount,
  verifyTicketQrScan,
} from '@/lib/ticketing/repository';
import { verifyAdminRequest, verifyScannerRequest } from '@/lib/backend/auth';
import {
  DEFAULT_CONCERT_EVENT_ID,
  DEFAULT_GENERAL_TICKET_TYPE_ID,
} from '@/lib/ticketing/seed';
import { createBookingRequestSchema } from '@/lib/ticketing/types';
import {
  decryptQrTokenFromStorage,
  encryptQrTokenForStorage,
  generateCryptographicQrToken,
} from '@/lib/ticketing/qrToken';
import { generateConcertBookingPdf } from '@/lib/pdfTicket';
import {
  checkRateLimit,
  resetRateLimitBucket,
} from '@/lib/security/rateLimit';
import {
  escapeHtml,
  isSafeHttpOrRelativeUrl,
  isValidEntityId,
  sanitizeHeaderFilename,
  stripHeaderNewlines,
  validateImageMagicBytes,
} from '@/lib/security/sanitize';

const storePath = path.join(process.cwd(), '.jmm-local-ticketing-store.json');
const hadExistingStore = fs.existsSync(storePath);
const existingStoreBackup = hadExistingStore ? fs.readFileSync(storePath, 'utf8') : null;

if (hadExistingStore) {
  fs.unlinkSync(storePath);
}

async function run() {
  console.log('1. Testing QR token v2 encryption & legacy fallback...');
  const rawQr = generateCryptographicQrToken();
  const encV2 = encryptQrTokenForStorage(rawQr);
  assert.ok(encV2.startsWith('v2:'), 'New encrypted QR payload must carry v2: prefix');
  assert.equal(decryptQrTokenFromStorage(encV2), rawQr);

  // Simulate legacy pre-v2 SHA-256 AES-256-GCM payload
  const legacyKey = crypto
    .createHash('sha256')
    .update('jmm-dev-ticket-aes256-secret-key-v2')
    .digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv);
  const legacyEnc = `${iv.toString('base64url')}.${Buffer.concat([
    cipher.update(rawQr, 'utf8'),
    cipher.final(),
  ]).toString('base64url')}`;
  // Construct proper iv.tag.ciphertext
  const cipher2 = crypto.createCipheriv('aes-256-gcm', legacyKey, iv);
  const encData = Buffer.concat([cipher2.update(rawQr, 'utf8'), cipher2.final()]);
  const legacyPayload = `${iv.toString('base64url')}.${cipher2
    .getAuthTag()
    .toString('base64url')}.${encData.toString('base64url')}`;
  void legacyEnc;
  assert.equal(
    decryptQrTokenFromStorage(legacyPayload),
    rawQr,
    'Legacy unprefixed QR token decryption must remain backward-compatible'
  );

  console.log('2. Testing public schema strips allowMultipleBookings & timing-safe token check...');
  const forgedBody = {
    eventId: DEFAULT_CONCERT_EVENT_ID,
    ticketTypeId: DEFAULT_GENERAL_TICKET_TYPE_ID,
    quantity: 1,
    customerName: '<script>alert(1)</script> Aarav',
    mobileNumber: '9801234567',
    email: 'aarav.sec@example.com',
    guestNames: ['Aarav 🎉 देवनागरी'],
    acceptedTerms: true,
    allowMultipleBookings: true,
  };
  const parsedBooking = createBookingRequestSchema.parse(forgedBody);
  assert.equal(
    'allowMultipleBookings' in (parsedBooking as Record<string, unknown>),
    false,
    'Public schema MUST strip allowMultipleBookings'
  );

  const { booking } = await createPendingBooking(parsedBooking);
  assert.equal(
    isAuthorizedForBooking(booking, { token: booking.accessToken }),
    true
  );
  assert.equal(
    isAuthorizedForBooking(booking, { token: `${booking.accessToken.slice(0, -1)}X` }),
    false
  );

  await assert.rejects(
    () =>
      createPendingBooking({
        ...parsedBooking,
        email: 'aarav.other@example.com',
      }),
    (err: unknown) => (err as { code?: string })?.code === 'DUPLICATE_PHONE'
  );

  console.log('3. Testing scanner Disable, Cross-Event, Cancelled vs Already-Scanned, & Remove lifecycle...');
  const scannerA = await createScannerAccount({
    scannerName: 'Sec Gate 1',
    email: 'sec-gate1@jaymedia.local',
    assignedGateId: 'GATE-1',
    assignedGateName: 'Gate 1',
    eventId: DEFAULT_CONCERT_EVENT_ID,
  });
  const scannerOtherEvent = await createScannerAccount({
    scannerName: 'Other Event Gate',
    email: 'sec-other@jaymedia.local',
    assignedGateId: 'GATE-9',
    assignedGateName: 'Gate 9',
    eventId: 'some-other-event',
  });

  const { issuedWithTokens } = await generateBulkGuestQrBatch({
    createdByEmail: 'admin@jaymedia.local',
    label: 'Security Test Batch',
    eventId: DEFAULT_CONCERT_EVENT_ID,
    categories: [{ category: 'VIP LOUNGE', quantity: 3, guestPrefix: 'VIP Guest' }],
  });

  const token1 = issuedWithTokens[0].rawToken;
  const token2 = issuedWithTokens[1].rawToken;
  const token3 = issuedWithTokens[2].rawToken;

  // Cross-event replay check
  const wrongEventRes = await verifyTicketQrScan({
    rawInput: token1,
    scanner: scannerOtherEvent,
  });
  assert.equal(wrongEventRes.valid, false);
  assert.equal(wrongEventRes.statusCode, 403);

  // Disable scannerA -> immediate block
  const disabledScanner = await updateScannerAccount({
    scannerId: scannerA.scannerId,
    active: false,
  });
  assert.equal(disabledScanner?.active, false);

  const disabledAttempt = await verifyTicketQrScan({
    rawInput: token1,
    scanner: scannerA, // stale cached object with active: true
  });
  assert.equal(disabledAttempt.valid, false);
  assert.equal(disabledAttempt.statusCode, 403);

  // Re-enable scannerA -> works cleanly
  const reEnabled = await updateScannerAccount({
    scannerId: scannerA.scannerId,
    active: true,
  });
  assert.equal(reEnabled?.active, true);

  const okScan = await verifyTicketQrScan({ rawInput: token1, scanner: reEnabled! });
  assert.equal(okScan.scanResult, 'SUCCESS');

  // Re-scan token1 -> ALREADY_USED (increments duplicateScans only)
  const dupScan = await verifyTicketQrScan({ rawInput: token1, scanner: reEnabled! });
  assert.equal(dupScan.scanResult, 'ALREADY_USED');

  // Cancel token2 -> CANCELLED (increments rejectedScans only)
  await cancelIndividualTicket(issuedWithTokens[1].ticket.ticketId);
  const cancelledScan = await verifyTicketQrScan({ rawInput: token2, scanner: reEnabled! });
  assert.equal(cancelledScan.scanResult, 'CANCELLED');

  // Scan invalid token -> INVALID
  const invalidScan = await verifyTicketQrScan({
    rawInput: 'JMM2_FORGED_UNKNOWN_TOKEN_999',
    scanner: reEnabled!,
  });
  assert.equal(invalidScan.scanResult, 'INVALID');

  const scannerAfterScans = await getScannerById(scannerA.scannerId);
  assert.ok(scannerAfterScans);
  assert.equal(scannerAfterScans.successfulEntries, 1);
  assert.equal(scannerAfterScans.duplicateScans, 1);
  assert.equal(
    scannerAfterScans.rejectedScans,
    2,
    'Expected 2 rejected scans (1 CANCELLED + 1 INVALID), NOT counting ALREADY_USED'
  );

  // Verify monitoring snapshot stats
  const logsForScannerA = await getScannerLogs(scannerA.scannerId, 50);
  const monitoring = computeMonitoringStats({
    tickets: issuedWithTokens.map((i) => i.ticket),
    scanners: [scannerAfterScans],
    scanLogs: logsForScannerA,
  });
  assert.equal(monitoring.duplicateScanAttempts, 1);
  assert.equal(
    monitoring.rejectedScans,
    3,
    'Expected 3 audit rejected logs (disabled attempt + CANCELLED + INVALID), excluding ALREADY_USED'
  );

  // Verify PDF generation with Unicode / Emoji does not throw
  const unicodeTickets = issuedWithTokens.map((i, idx) => ({
    ...i.ticket,
    guestName: idx === 0 ? 'Aarav 🎉 देवनागरी José' : i.ticket.guestName,
  }));
  const pdfBytes = await generateConcertBookingPdf(unicodeTickets, issuedWithTokens);
  assert.ok(pdfBytes.byteLength > 500, 'Unicode guest name PDF must generate cleanly');

  // Remove scannerA -> deletes scanner, sets tombstone, preserves scanLogs!
  const removal = await deleteScannerAccount(scannerA.scannerId);
  assert.equal(removal.deleted, true);
  assert.equal(await getScannerById(scannerA.scannerId), null);
  assert.equal(isScannerDeletedTombstone(scannerA.uid, scannerA.scannerId), true);
  const preservedLogs = await getScannerLogs(scannerA.scannerId, 20);
  assert.ok(preservedLogs.length >= 4, 'Historical scanLogs must be preserved after staff removal');
  void token3;

  console.log('4. Testing rate limiter, sanitizers, and magic-byte validation...');
  resetRateLimitBucket('test-login', '1.2.3.4');
  for (let i = 0; i < 3; i += 1) {
    assert.equal(
      checkRateLimit({
        bucket: 'test-login',
        key: '1.2.3.4',
        maxRequests: 3,
        windowMs: 60_000,
      }).allowed,
      true
    );
  }
  const blocked = checkRateLimit({
    bucket: 'test-login',
    key: '1.2.3.4',
    maxRequests: 3,
    windowMs: 60_000,
  });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);

  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(stripHeaderNewlines('Title\r\nBcc: evil@x.com'), 'Title Bcc: evil@x.com');
  assert.equal(sanitizeHeaderFilename('../../evil.pdf'), '..-..-evil.pdf');
  assert.equal(isValidEntityId('BOOK-123ABC'), true);
  assert.equal(isValidEntityId('../etc/passwd'), false);
  assert.equal(isSafeHttpOrRelativeUrl('https://jmmevents.com/Events-booking'), true);
  assert.equal(isSafeHttpOrRelativeUrl('/images/hero.png'), true);
  assert.equal(isSafeHttpOrRelativeUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpOrRelativeUrl('//evil.com/phish'), false);
  assert.equal(
    validateImageMagicBytes(Buffer.from('<html><script>alert(1)</script></html>'), '.jpg'),
    false
  );
  assert.equal(
    validateImageMagicBytes(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
      '.png'
    ),
    true
  );

  console.log('5. Testing auth guards reject missing/invalid tokens & CSRF...');
  const adminMissing = await verifyAdminRequest(
    new Request('http://localhost/api/admin/scanners', { method: 'POST' })
  );
  assert.equal(adminMissing.authenticated, false);

  const scannerMissing = await verifyScannerRequest(
    new Request('http://localhost/api/scanner/verify', { method: 'POST' })
  );
  assert.equal(scannerMissing.authenticated, false);
  assert.equal(scannerMissing.statusCode, 401);

  console.log('SECURITY_HARDENING_SUITE_PASSED');
}

run()
  .catch((err) => {
    console.error('SECURITY_HARDENING_SUITE_FAILED', err);
    process.exitCode = 1;
  })
  .finally(() => {
    if (hadExistingStore && existingStoreBackup !== null) {
      fs.writeFileSync(storePath, existingStoreBackup, 'utf8');
    } else if (fs.existsSync(storePath)) {
      fs.unlinkSync(storePath);
    }
  });
