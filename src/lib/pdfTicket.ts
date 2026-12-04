import fs from 'node:fs/promises';
import path from 'node:path';
import QRCode from 'qrcode';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { TicketDocument } from '@/lib/ticketing/types';
import { formatNepalMobileDisplay, formatNpr } from '@/lib/pricing';

/**
 * Ensures text passed to pdf-lib StandardFonts contains only WinAnsi-safe ASCII characters
 * so PDF generation never throws encoding errors on custom punctuation or accented glyphs.
 */
function toPdfSafeText(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '|')
    .replace(/[^\x20-\x7E]/g, '')
    .trim();
}

export async function generateQrCodeDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, {
    errorCorrectionLevel: 'H',
    margin: 1,
    width: 360,
    color: {
      dark: '#1E1B4B',
      light: '#FFFFFF',
    },
  });
}

export async function generateQrCodePngBuffer(
  payload: string
): Promise<Buffer> {
  return QRCode.toBuffer(payload, {
    type: 'png',
    errorCorrectionLevel: 'H',
    margin: 1,
    width: 420,
    color: {
      dark: '#1E1B4B',
      light: '#FFFFFF',
    },
  });
}

/**
 * Generates a high-resolution, print-ready branded JAY MEDIA PDF Concert Ticket.
 */
export async function generateConcertTicketPdf(
  ticket: TicketDocument
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`JAY MEDIA E-Ticket - ${toPdfSafeText(ticket.ticketId)}`);
  pdfDoc.setAuthor('JAY MEDIA Management Pvt. Ltd.');
  pdfDoc.setSubject(toPdfSafeText(ticket.eventName));

  // A4 Portrait (595.28 x 841.89 pt)
  const page = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const qrPngBuffer = await generateQrCodePngBuffer(ticket.qrCode);
  const qrImage = await pdfDoc.embedPng(qrPngBuffer);

  // Page Background Wash
  page.drawRectangle({
    x: 0,
    y: 0,
    width,
    height,
    color: rgb(0.976, 0.972, 0.996),
  });

  // Main Ticket Outer Card
  const cardX = 36;
  const cardW = width - 72;
  const cardTop = height - 36;
  const cardH = 740;
  const cardY = cardTop - cardH;

  page.drawRectangle({
    x: cardX,
    y: cardY,
    width: cardW,
    height: cardH,
    color: rgb(1, 1, 1),
    borderColor: rgb(0.83, 0.78, 0.96),
    borderWidth: 1.5,
  });

  // Deep Violet Concert Header Band
  const headerH = 132;
  const headerY = cardTop - headerH;
  page.drawRectangle({
    x: cardX,
    y: headerY,
    width: cardW,
    height: headerH,
    color: rgb(0.31, 0.14, 0.62),
  });

  // Gold Ceremonial Accent Stripe
  page.drawRectangle({
    x: cardX,
    y: headerY,
    width: cardW,
    height: 4,
    color: rgb(0.96, 0.75, 0.25),
  });

  // Optional Brand Logo Embed from public/images/official/main-logo.png
  let textStartX = cardX + 26;
  try {
    const logoPath = path.join(
      process.cwd(),
      'public',
      'images',
      'official',
      'main-logo.png'
    );
    const logoBytes = await fs.readFile(logoPath);
    const logoImg = await pdfDoc.embedPng(logoBytes);
    const maxLogoH = 42;
    const scale = maxLogoH / logoImg.height;
    const logoW = Math.min(110, logoImg.width * scale);
    page.drawRectangle({
      x: cardX + 24,
      y: cardTop - 68,
      width: logoW + 14,
      height: maxLogoH + 10,
      color: rgb(1, 1, 1),
    });
    page.drawImage(logoImg, {
      x: cardX + 31,
      y: cardTop - 63,
      width: logoW,
      height: maxLogoH,
    });
    textStartX = cardX + 24 + logoW + 28;
  } catch {
    // Fallback cleanly to typography branding if logo asset is unavailable
  }

  page.drawText('JAY MEDIA OFFICIAL CONCERT E-TICKET', {
    x: textStartX,
    y: cardTop - 36,
    size: 9.5,
    font: fontBold,
    color: rgb(0.98, 0.84, 0.42),
  });

  const safeEventName = toPdfSafeText(ticket.eventName);
  page.drawText(
    safeEventName.length > 46
      ? `${safeEventName.slice(0, 46)}...`
      : safeEventName,
    {
      x: textStartX,
      y: cardTop - 58,
      size: 15,
      font: fontBold,
      color: rgb(1, 1, 1),
    }
  );

  page.drawText(`Headlining Artist: ${toPdfSafeText(ticket.artistName)}`, {
    x: textStartX,
    y: cardTop - 80,
    size: 11,
    font: fontRegular,
    color: rgb(0.91, 0.88, 0.99),
  });

  page.drawText(
    `${toPdfSafeText(ticket.venue)}  |  ${toPdfSafeText(
      ticket.eventDateDisplay
    )}`,
    {
      x: cardX + 26,
      y: headerY + 16,
      size: 9.5,
      font: fontBold,
      color: rgb(0.95, 0.94, 1),
    }
  );

  // Category & Quantity Pill Box (Top Right)
  const pillW = 128;
  const pillX = cardX + cardW - pillW - 24;
  page.drawRectangle({
    x: pillX,
    y: headerY + 12,
    width: pillW,
    height: 26,
    color: rgb(0.45, 0.22, 0.82),
    borderColor: rgb(0.85, 0.78, 1),
    borderWidth: 1,
  });
  page.drawText(
    `${toPdfSafeText(ticket.ticketCategory).toUpperCase()} x ${ticket.quantity}`,
    {
      x: pillX + 16,
      y: headerY + 21,
      size: 10,
      font: fontMono,
      color: rgb(1, 1, 1),
    }
  );

  // Event & Attendee Details Section + Right QR Column
  const bodyTop = headerY - 28;
  const leftColX = cardX + 26;
  const midColX = cardX + 195;
  const qrBoxSize = 152;
  const qrBoxX = cardX + cardW - qrBoxSize - 26;
  const qrBoxY = bodyTop - qrBoxSize - 10;

  // Draw QR Frame
  page.drawRectangle({
    x: qrBoxX - 8,
    y: qrBoxY - 34,
    width: qrBoxSize + 16,
    height: qrBoxSize + 44,
    color: rgb(0.98, 0.97, 1),
    borderColor: rgb(0.82, 0.76, 0.96),
    borderWidth: 1,
  });

  page.drawImage(qrImage, {
    x: qrBoxX,
    y: qrBoxY,
    width: qrBoxSize,
    height: qrBoxSize,
  });

  page.drawText(toPdfSafeText(ticket.ticketId), {
    x: qrBoxX + 14,
    y: qrBoxY - 15,
    size: 9,
    font: fontMono,
    color: rgb(0.18, 0.1, 0.38),
  });

  page.drawText(`SIG: ${toPdfSafeText(ticket.qrSignature)}`, {
    x: qrBoxX + 18,
    y: qrBoxY - 27,
    size: 7.5,
    font: fontMono,
    color: rgb(0.45, 0.42, 0.56),
  });

  const drawField = (
    label: string,
    value: string,
    x: number,
    y: number,
    mono = false,
    highlight = false
  ) => {
    page.drawText(label.toUpperCase(), {
      x,
      y,
      size: 7.5,
      font: fontBold,
      color: rgb(0.47, 0.45, 0.58),
    });
    page.drawText(toPdfSafeText(value), {
      x,
      y: y - 14,
      size: 10.5,
      font: mono ? fontMono : fontBold,
      color: highlight ? rgb(0.36, 0.15, 0.72) : rgb(0.09, 0.1, 0.16),
    });
  };

  drawField('Attendee Full Name', ticket.customerName, leftColX, bodyTop);
  drawField(
    'Mobile Number',
    formatNepalMobileDisplay(ticket.mobileNumber),
    midColX,
    bodyTop,
    true
  );

  drawField('Customer Email', ticket.email, leftColX, bodyTop - 46);

  drawField(
    'Unique Booking ID',
    ticket.bookingId,
    leftColX,
    bodyTop - 92,
    true,
    true
  );
  drawField(
    'Unique Ticket ID',
    ticket.ticketId,
    midColX,
    bodyTop - 92,
    true,
    true
  );

  drawField(
    'Ticket Category & Qty',
    `${ticket.ticketCategory} Admission (${ticket.quantity} Pass${
      ticket.quantity > 1 ? 'es' : ''
    })`,
    leftColX,
    bodyTop - 138
  );
  drawField(
    'Verified Amount Paid',
    `${formatNpr(ticket.amountPaid, 'NPR')} (${formatNpr(
      ticket.amountPaid,
      'Rs.'
    )})`,
    midColX,
    bodyTop - 138,
    true,
    true
  );

  drawField('Show Time', ticket.eventTime, leftColX, bodyTop - 184);
  drawField(
    'Payment Reference',
    ticket.transactionId || 'VERIFIED-QR',
    midColX,
    bodyTop - 184,
    true
  );

  // Dashed Tear Line
  const dividerY = bodyTop - 228;
  for (let dashX = cardX + 16; dashX < cardX + cardW - 16; dashX += 10) {
    page.drawLine({
      start: { x: dashX, y: dividerY },
      end: { x: dashX + 5, y: dividerY },
      thickness: 1,
      color: rgb(0.78, 0.73, 0.92),
    });
  }

  // Verified Badge Box
  const verifyBoxY = dividerY - 64;
  page.drawRectangle({
    x: leftColX,
    y: verifyBoxY,
    width: cardW - 52,
    height: 44,
    color: rgb(0.93, 0.98, 0.95),
    borderColor: rgb(0.62, 0.88, 0.73),
    borderWidth: 1,
  });

  page.drawText('PAYMENT VERIFIED BY JAY MEDIA OFFICIAL BOX OFFICE', {
    x: leftColX + 14,
    y: verifyBoxY + 26,
    size: 9,
    font: fontBold,
    color: rgb(0.05, 0.42, 0.24),
  });

  page.drawText(
    `Issued: ${toPdfSafeText(
      new Date(ticket.generatedAt).toUTCString()
    )}  |  Status: VALID FOR ENTRY`,
    {
      x: leftColX + 14,
      y: verifyBoxY + 11,
      size: 8.5,
      font: fontRegular,
      color: rgb(0.16, 0.35, 0.25),
    }
  );

  // Entry Instructions & Terms
  const rulesTop = verifyBoxY - 26;
  page.drawText('IMPORTANT STADIUM ENTRY GUIDELINES (JAY MEDIA):', {
    x: leftColX,
    y: rulesTop,
    size: 9.5,
    font: fontBold,
    color: rgb(0.18, 0.1, 0.38),
  });

  const guidelines = [
    '1. Present this PDF e-ticket (digital on smartphone or printed) at the General Gate at Itahari Stadium.',
    '2. Carry a valid government-issued photo ID matching the attendee name on this booking.',
    '3. The QR code above is cryptographically signed and valid for one-time entry for the stated ticket quantity.',
    '4. Gates open at 3:30 PM NPT on Saturday, December 19, 2026. Arrive early for smooth QR scanning.',
    '5. Outside food, glass bottles, laser pointers, and prohibited items are strictly not permitted inside the stadium.',
    '6. Official Organizer: JAY MEDIA Management Pvt. Ltd., Central Mall, Biratnagar | Support: +977 9851143338',
  ];

  guidelines.forEach((line, idx) => {
    page.drawText(toPdfSafeText(line), {
      x: leftColX,
      y: rulesTop - 18 - idx * 15,
      size: 8.2,
      font: fontRegular,
      color: rgb(0.28, 0.3, 0.38),
    });
  });

  // Footer
  page.drawText(
    'Generated securely by JAY MEDIA Official Box Office (https://jmmevents.com/Events-booking)',
    {
      x: leftColX,
      y: cardY + 16,
      size: 8,
      font: fontRegular,
      color: rgb(0.52, 0.52, 0.62),
    }
  );

  return pdfDoc.save();
}
