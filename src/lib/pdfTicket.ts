import fs from 'node:fs/promises';
import path from 'node:path';
import QRCode from 'qrcode';
import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  type RGB,
} from 'pdf-lib';
import type { IssuedTicketWithToken, TicketDocument } from '@/lib/ticketing/types';
import {
  decryptQrTokenFromStorage,
  verifyDecryptedQrTokenIntegrity,
} from '@/lib/ticketing/qrToken';
import { TicketingError } from '@/lib/ticketing/repository';

const globalBrandCache = globalThis as typeof globalThis & {
  __jmmBrandAssetBytes?: {
    jayLogo?: Uint8Array | null;
    astraLogo?: Uint8Array | null;
  };
};

function toPdfSafeText(input: string): string {
  return String(input ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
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
    margin: 2,
    width: 360,
    color: {
      dark: '#0F172A',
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
    margin: 2,
    width: 420,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });
}

/**
 * Resolves the raw QR payload token for a ticket and fails closed if a v2 encrypted
 * token cannot be decrypted or does not match its stored SHA-256 `qrTokenHash`.
 */
export function resolveRawTokenForTicket(
  ticket: TicketDocument,
  overrideToken?: string
): string {
  if (overrideToken && overrideToken.trim()) {
    const cleanOverride = overrideToken.trim();
    if (!verifyDecryptedQrTokenIntegrity(cleanOverride, ticket.qrTokenHash)) {
      throw new TicketingError(
        `QR token integrity mismatch for ticket ${ticket.ticketId}.`,
        500,
        'QR_TOKEN_INTEGRITY_MISMATCH'
      );
    }
    return cleanOverride;
  }

  if (ticket.qrTokenEncrypted) {
    let decrypted: string;
    try {
      decrypted = decryptQrTokenFromStorage(ticket.qrTokenEncrypted);
    } catch {
      throw new TicketingError(
        `Unable to decrypt QR token for ticket ${ticket.ticketId}. Verify TICKET_TOKEN_SECRET / FIREBASE_PRIVATE_KEY configuration before exporting passes.`,
        500,
        'QR_TOKEN_DECRYPT_FAILED'
      );
    }

    if (!verifyDecryptedQrTokenIntegrity(decrypted, ticket.qrTokenHash)) {
      throw new TicketingError(
        `Decrypted QR token failed SHA-256 integrity check for ticket ${ticket.ticketId}.`,
        500,
        'QR_TOKEN_INTEGRITY_MISMATCH'
      );
    }
    return decrypted;
  }

  if (ticket.qrTokenHash) {
    throw new TicketingError(
      `Ticket ${ticket.ticketId} is missing its encrypted QR payload and cannot be exported safely.`,
      500,
      'QR_TOKEN_MISSING'
    );
  }

  if (ticket.qrCode) {
    return ticket.qrCode;
  }
  return ticket.ticketId;
}

/**
 * Renders a crisp vector QR code directly into a pdf-lib page using horizontal run-length merging.
 * Avoids PNG encoding/decoding overhead per ticket, produces infinitely sharp print output,
 * and stays well within Cloudflare Workers CPU & memory budgets.
 */
function drawVectorQrCode(
  page: PDFPage,
  rawToken: string,
  opts: {
    x: number;
    y: number;
    size: number;
    quietModules?: number;
    darkColor?: RGB;
    lightColor?: RGB;
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
  }
): void {
  const {
    x,
    y,
    size,
    quietModules = 2,
    darkColor = rgb(0.06, 0.09, 0.16),
    lightColor = rgb(1, 1, 1),
    errorCorrectionLevel = 'H',
  } = opts;

  const qr = QRCode.create(rawToken, { errorCorrectionLevel });
  const moduleCount = qr.modules.size;
  const totalModules = moduleCount + quietModules * 2;
  const cell = size / totalModules;

  // Solid high-contrast white quiet zone backdrop
  page.drawRectangle({
    x,
    y,
    width: size,
    height: size,
    color: lightColor,
  });

  // Merge contiguous horizontal dark modules per row to cut PDF draw commands by ~60%
  for (let row = 0; row < moduleCount; row += 1) {
    const drawY = y + size - (quietModules + row + 1) * cell;
    let col = 0;
    while (col < moduleCount) {
      if (!qr.modules.get(row, col)) {
        col += 1;
        continue;
      }
      const runStart = col;
      while (col < moduleCount && qr.modules.get(row, col)) {
        col += 1;
      }
      const runLen = col - runStart;
      page.drawRectangle({
        x: x + (quietModules + runStart) * cell,
        y: drawY,
        // Small 0.04pt overlap prevents hairline subpixel antialiasing seams on some PDF viewers
        width: runLen * cell + 0.04,
        height: cell + 0.04,
        color: darkColor,
      });
    }
  }
}

interface CategoryTheme {
  pillBg: ReturnType<typeof rgb>;
  stripe: ReturnType<typeof rgb>;
  bracket: ReturnType<typeof rgb>;
  softTint: ReturnType<typeof rgb>;
}

function getCategoryAccentRgb(category: string) {
  return getCategoryTheme(category).pillBg;
}

function getCategoryTheme(category: string): CategoryTheme {
  const upper = category.toUpperCase();
  if (upper.includes('PREMIUM')) {
    return {
      pillBg: rgb(0.24, 0.2, 0.72),
      stripe: rgb(0.92, 0.72, 0.22),
      bracket: rgb(0.31, 0.27, 0.85),
      softTint: rgb(0.96, 0.96, 1),
    };
  }
  if (upper.includes('VIP')) {
    return {
      pillBg: rgb(0.68, 0.34, 0.04),
      stripe: rgb(0.95, 0.74, 0.22),
      bracket: rgb(0.76, 0.44, 0.06),
      softTint: rgb(0.995, 0.975, 0.935),
    };
  }
  if (upper.includes('TABLE')) {
    return {
      pillBg: rgb(0.03, 0.42, 0.31),
      stripe: rgb(0.12, 0.65, 0.46),
      bracket: rgb(0.04, 0.5, 0.36),
      softTint: rgb(0.945, 0.988, 0.97),
    };
  }
  if (upper.includes('GOLD')) {
    return {
      pillBg: rgb(0.57, 0.39, 0.05),
      stripe: rgb(0.92, 0.74, 0.2),
      bracket: rgb(0.69, 0.48, 0.08),
      softTint: rgb(0.996, 0.982, 0.93),
    };
  }
  if (upper.includes('SILVER')) {
    return {
      pillBg: rgb(0.27, 0.33, 0.41),
      stripe: rgb(0.65, 0.71, 0.78),
      bracket: rgb(0.34, 0.41, 0.5),
      softTint: rgb(0.96, 0.97, 0.985),
    };
  }
  if (upper.includes('MEDIA') || upper.includes('PRESS')) {
    return {
      pillBg: rgb(0.07, 0.36, 0.56),
      stripe: rgb(0.18, 0.58, 0.8),
      bracket: rgb(0.09, 0.45, 0.68),
      softTint: rgb(0.945, 0.978, 0.996),
    };
  }
  if (upper.includes('STAFF') || upper.includes('CREW')) {
    return {
      pillBg: rgb(0.62, 0.14, 0.2),
      stripe: rgb(0.84, 0.26, 0.32),
      bracket: rgb(0.7, 0.18, 0.24),
      softTint: rgb(0.996, 0.955, 0.96),
    };
  }
  return {
    pillBg: rgb(0.12, 0.3, 0.24),
    stripe: rgb(0.84, 0.72, 0.49),
    bracket: rgb(0.12, 0.3, 0.24),
    softTint: rgb(0.955, 0.976, 0.965),
  };
}

function splitEventTitle(rawEventName: string): {
  headline: string;
  subtitle: string;
} {
  const clean = toPdfSafeText(rawEventName || 'JAY MEDIA Live Event');
  const colonIdx = clean.indexOf(':');
  if (colonIdx > 3 && colonIdx < clean.length - 3) {
    return {
      headline: clean.slice(0, colonIdx).trim(),
      subtitle: clean.slice(colonIdx + 1).trim(),
    };
  }
  if (clean.length > 34) {
    const breakAt = clean.lastIndexOf(' ', 34);
    if (breakAt > 12) {
      return {
        headline: clean.slice(0, breakAt).trim(),
        subtitle: clean.slice(breakAt + 1).trim(),
      };
    }
  }
  return { headline: clean, subtitle: '' };
}

function splitVenueParts(rawVenue: string): {
  primary: string;
  secondary: string;
} {
  const clean = toPdfSafeText(rawVenue || 'Venue TBA');
  const commaIdx = clean.indexOf(',');
  if (commaIdx > 2 && commaIdx < clean.length - 2) {
    return {
      primary: clean.slice(0, commaIdx).trim(),
      secondary: clean.slice(commaIdx + 1).trim(),
    };
  }
  return { primary: clean, secondary: 'Nepal' };
}

function splitDateDisplay(rawDate: string): {
  primary: string;
  secondary: string;
} {
  const clean = toPdfSafeText(rawDate || 'Event Date TBA');
  const parenIdx = clean.indexOf('(');
  if (parenIdx > 4) {
    return {
      primary: clean.slice(0, parenIdx).trim(),
      secondary: clean.slice(parenIdx).trim(),
    };
  }
  return { primary: clean, secondary: '' };
}

async function readPublicAssetBytes(
  relativePublicPath: string,
  assetBaseUrl?: string
): Promise<Uint8Array | null> {
  // 1. Local Node filesystem (next dev / next start)
  try {
    const localPath = path.join(process.cwd(), 'public', relativePublicPath);
    const bytes = await fs.readFile(localPath);
    return new Uint8Array(bytes);
  } catch {
    // Expected inside Cloudflare Workers where static files live in ASSETS binding
  }

  // 2. Cloudflare Workers ASSETS binding via @opennextjs/cloudflare
  try {
    const cfMod = await import('@opennextjs/cloudflare');
    const ctx = await cfMod.getCloudflareContext({ async: true });
    const env = ctx?.env as
      | { ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> } }
      | undefined;
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      const res = await env.ASSETS.fetch(
        `https://assets.local/${relativePublicPath.replace(/^\/+/, '')}`
      );
      if (res.ok) {
        return new Uint8Array(await res.arrayBuffer());
      }
    }
  } catch {
    // Not running inside Cloudflare Workers runtime
  }

  // 3. Optional HTTP fallback from request origin or public site URL
  const candidateBase = (
    assetBaseUrl ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  if (candidateBase && /^https?:\/\//i.test(candidateBase)) {
    try {
      const res = await fetch(
        `${candidateBase}/${relativePublicPath.replace(/^\/+/, '')}`
      );
      if (res.ok) {
        return new Uint8Array(await res.arrayBuffer());
      }
    } catch {
      // Non-fatal fallback
    }
  }

  return null;
}

async function loadBrandAssets(
  pdfDoc: PDFDocument,
  assetBaseUrl?: string
): Promise<{
  jayLogoImg: PDFImage | null;
  astraLogoImg: PDFImage | null;
}> {
  if (!globalBrandCache.__jmmBrandAssetBytes) {
    globalBrandCache.__jmmBrandAssetBytes = {};
  }
  const cache = globalBrandCache.__jmmBrandAssetBytes;

  if (cache.jayLogo === undefined) {
    cache.jayLogo = await readPublicAssetBytes(
      'images/official/main-logo.png',
      assetBaseUrl
    );
  }
  if (cache.astraLogo === undefined) {
    cache.astraLogo = await readPublicAssetBytes(
      'images/official/astra-logo.jpg',
      assetBaseUrl
    );
  }

  let jayLogoImg: PDFImage | null = null;
  let astraLogoImg: PDFImage | null = null;

  if (cache.jayLogo) {
    try {
      jayLogoImg = await pdfDoc.embedPng(cache.jayLogo);
    } catch {
      jayLogoImg = null;
    }
  }

  if (cache.astraLogo) {
    try {
      astraLogoImg = await pdfDoc.embedJpg(cache.astraLogo);
    } catch {
      astraLogoImg = null;
    }
  }

  return { jayLogoImg, astraLogoImg };
}

function appendTicketPage(params: {
  pdfDoc: PDFDocument;
  ticket: TicketDocument;
  rawToken: string;
  fontRegular: PDFFont;
  fontBold: PDFFont;
  fontMono: PDFFont;
  jayLogoImg: PDFImage | null;
  astraLogoImg: PDFImage | null;
}) {
  const {
    pdfDoc,
    ticket,
    rawToken,
    fontRegular,
    fontBold,
    fontMono,
    jayLogoImg,
    astraLogoImg,
  } = params;

  // Compact horizontal concert boarding-pass size (580 x 300 pt, non-A4)
  const width = 580;
  const height = 300;
  const page = pdfDoc.addPage([width, height]);

  const catUpper = toPdfSafeText(ticket.ticketCategory || 'GENERAL').toUpperCase();
  const theme = getCategoryTheme(catUpper);
  const seqNum = ticket.categorySequence ?? ticket.guestNumber ?? 1;
  const paddedSeq = String(seqNum).padStart(4, '0');
  const stubCode = `${catUpper.slice(0, 15)} #${paddedSeq}`;

  // Outer studio mat background
  const outerBg = rgb(0.945, 0.945, 0.975);
  page.drawRectangle({
    x: 0,
    y: 0,
    width,
    height,
    color: outerBg,
  });

  const cardX = 12;
  const cardY = 12;
  const cardW = width - 24; // 556
  const cardH = height - 24; // 276
  const cardTop = cardY + cardH; // 288
  const cardRight = cardX + cardW; // 568
  const stubX = 392;
  const stubW = cardRight - stubX; // 176
  const stubCenterX = stubX + stubW / 2;

  // Soft elevation drop shadow beneath pass
  page.drawRectangle({
    x: cardX + 2.5,
    y: cardY - 2.5,
    width: cardW,
    height: cardH,
    color: rgb(0.84, 0.83, 0.9),
  });

  // Main Pass Card Surface
  page.drawRectangle({
    x: cardX,
    y: cardY,
    width: cardW,
    height: cardH,
    color: rgb(1, 1, 1),
    borderColor: rgb(0.81, 0.79, 0.9),
    borderWidth: 1,
  });

  const footerH = 28;
  const footerLineY = cardY + footerH; // 40
  const headerH = 74;
  const headerY = cardTop - headerH; // 214

  // Right QR Gate Stub Tinted Background
  page.drawRectangle({
    x: stubX,
    y: footerLineY,
    width: stubW,
    height: headerY - footerLineY,
    color: theme.softTint,
  });

  // Top Header Band
  page.drawRectangle({
    x: cardX,
    y: headerY,
    width: cardW,
    height: headerH,
    color: rgb(0.12, 0.06, 0.27),
  });

  // Right header stub accent zone
  page.drawRectangle({
    x: stubX,
    y: headerY,
    width: stubW,
    height: headerH,
    color: rgb(0.08, 0.04, 0.2),
  });

  // Left vertical tier spine accent across main body + header
  page.drawRectangle({
    x: cardX,
    y: cardY,
    width: 6,
    height: cardH,
    color: theme.stripe,
  });

  // Metallic gold divider strip under header
  page.drawRectangle({
    x: cardX + 6,
    y: headerY,
    width: cardW - 6,
    height: 2.5,
    color: rgb(0.95, 0.74, 0.22),
  });

  // Brand Logo on Dark Header (Left)
  let textStartX = cardX + 18;
  if (jayLogoImg) {
    const maxLogoH = 38;
    const scale = maxLogoH / jayLogoImg.height;
    const logoW = Math.min(92, jayLogoImg.width * scale);
    page.drawImage(jayLogoImg, {
      x: cardX + 18,
      y: headerY + (headerH - maxLogoH) / 2,
      width: logoW,
      height: maxLogoH,
    });
    textStartX = cardX + 18 + logoW + 14;
  }

  // Header Event Details
  page.drawText('JAY MEDIA MANAGEMENT PVT. LTD.  |  OFFICIAL EVENT PASS', {
    x: textStartX,
    y: cardTop - 16,
    size: 7.4,
    font: fontBold,
    color: rgb(0.97, 0.8, 0.36),
  });

  const titleParts = splitEventTitle(ticket.eventName);
  const headlineSize = titleParts.headline.length > 28 ? 11.5 : 13.2;
  page.drawText(titleParts.headline.slice(0, 40), {
    x: textStartX,
    y: cardTop - 34,
    size: headlineSize,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  const artistLine = toPdfSafeText(ticket.artistName || '');
  const subDisplay = titleParts.subtitle
    ? `${titleParts.subtitle}${artistLine && !titleParts.headline.toLowerCase().includes(artistLine.toLowerCase()) ? `  |  Featuring ${artistLine}` : ''}`
    : artistLine
    ? `Featuring ${artistLine}`
    : '';
  if (subDisplay) {
    page.drawText(subDisplay.slice(0, 52), {
      x: textStartX,
      y: cardTop - 48.5,
      size: 8.8,
      font: fontBold,
      color: rgb(0.86, 0.83, 0.99),
    });
  }

  page.drawText('OFFICIAL ENTRY CREDENTIAL  |  GATE QR VERIFIED', {
    x: textStartX,
    y: cardTop - 62.5,
    size: 7,
    font: fontRegular,
    color: rgb(0.72, 0.69, 0.89),
  });

  // Right Stub Header (ADMIT ONE + Sequence)
  const admitText = 'ADMIT ONE';
  const admitW = fontBold.widthOfTextAtSize(admitText, 8.2);
  page.drawText(admitText, {
    x: stubCenterX - admitW / 2,
    y: cardTop - 22,
    size: 8.2,
    font: fontBold,
    color: rgb(0.97, 0.8, 0.36),
  });

  const stubSeqLabel = `#${paddedSeq}`;
  const stubSeqW = fontMono.widthOfTextAtSize(stubSeqLabel, 13);
  page.drawText(stubSeqLabel, {
    x: stubCenterX - stubSeqW / 2,
    y: cardTop - 42,
    size: 13,
    font: fontMono,
    color: rgb(1, 1, 1),
  });

  const singleText = 'SINGLE ENTRY ONLY';
  const singleW = fontBold.widthOfTextAtSize(singleText, 6.6);
  page.drawText(singleText, {
    x: stubCenterX - singleW / 2,
    y: cardTop - 58,
    size: 6.6,
    font: fontBold,
    color: rgb(0.75, 0.72, 0.91),
  });

  // Main Left Body Content
  const bodyLeftX = cardX + 20;

  // Tier Pill + Official Tag
  const catLabel = catUpper.slice(0, 26);
  const catTextW = fontBold.widthOfTextAtSize(catLabel, 9.5);
  const pillW = Math.min(220, Math.max(108, catTextW + 24));
  const pillY = headerY - 29;
  page.drawRectangle({
    x: bodyLeftX,
    y: pillY,
    width: pillW,
    height: 21,
    color: theme.pillBg,
  });
  page.drawRectangle({
    x: bodyLeftX,
    y: pillY + 19,
    width: pillW,
    height: 2,
    color: theme.stripe,
  });
  page.drawText(catLabel, {
    x: bodyLeftX + (pillW - catTextW) / 2,
    y: pillY + 6.5,
    size: 9.5,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  const validTagText = 'VALID FOR 1 GUEST';
  const validTagTextW = fontBold.widthOfTextAtSize(validTagText, 7.2);
  const validTagW = validTagTextW + 18;
  const validTagX = bodyLeftX + pillW + 10;
  if (validTagX + validTagW < stubX - 8) {
    page.drawRectangle({
      x: validTagX,
      y: pillY + 1,
      width: validTagW,
      height: 19,
      color: rgb(0.93, 0.99, 0.96),
      borderColor: rgb(0.68, 0.89, 0.79),
      borderWidth: 0.7,
    });
    page.drawText(validTagText, {
      x: validTagX + (validTagW - validTagTextW) / 2,
      y: pillY + 7,
      size: 7.2,
      font: fontBold,
      color: rgb(0.03, 0.44, 0.27),
    });
  }

  // Guest Pass Holder
  const guestDisplay = toPdfSafeText(
    ticket.guestName || ticket.customerName || 'Guest Pass'
  ).slice(0, 38);
  page.drawText('GUEST PASS HOLDER', {
    x: bodyLeftX,
    y: pillY - 19,
    size: 7,
    font: fontBold,
    color: rgb(0.46, 0.44, 0.56),
  });
  page.drawText(guestDisplay, {
    x: bodyLeftX,
    y: pillY - 34,
    size: guestDisplay.length > 28 ? 10.8 : 12.6,
    font: fontBold,
    color: rgb(0.08, 0.09, 0.16),
  });

  // Soft Horizontal Metadata Divider
  page.drawLine({
    start: { x: bodyLeftX, y: pillY - 43 },
    end: { x: stubX - 16, y: pillY - 43 },
    thickness: 0.6,
    color: rgb(0.89, 0.88, 0.94),
  });

  // Structured 2-Column Metadata Row (Date & Show Time | Venue)
  const col2X = bodyLeftX + 186;
  const dateParts = splitDateDisplay(ticket.eventDateDisplay);
  const venueParts = splitVenueParts(ticket.venue);

  page.drawText('DATE & SHOW TIME', {
    x: bodyLeftX,
    y: pillY - 56,
    size: 7,
    font: fontBold,
    color: rgb(0.46, 0.44, 0.56),
  });
  page.drawText(dateParts.primary.slice(0, 28), {
    x: bodyLeftX,
    y: pillY - 68.5,
    size: 8.6,
    font: fontBold,
    color: rgb(0.11, 0.12, 0.2),
  });
  page.drawText(
    toPdfSafeText(
      `${ticket.eventTime || '6:00 PM Onwards'}${dateParts.secondary ? ` ${dateParts.secondary}` : ''}`
    ).slice(0, 32),
    {
      x: bodyLeftX,
      y: pillY - 79.5,
      size: 7.5,
      font: fontRegular,
      color: rgb(0.38, 0.4, 0.49),
    }
  );

  page.drawText('VENUE', {
    x: col2X,
    y: pillY - 56,
    size: 7,
    font: fontBold,
    color: rgb(0.46, 0.44, 0.56),
  });
  page.drawText(venueParts.primary.slice(0, 26), {
    x: col2X,
    y: pillY - 68.5,
    size: 8.6,
    font: fontBold,
    color: rgb(0.11, 0.12, 0.2),
  });
  page.drawText(venueParts.secondary.slice(0, 28), {
    x: col2X,
    y: pillY - 79.5,
    size: 7.5,
    font: fontRegular,
    color: rgb(0.38, 0.4, 0.49),
  });

  // Soft Horizontal Metadata Divider 2
  page.drawLine({
    start: { x: bodyLeftX, y: pillY - 88 },
    end: { x: stubX - 16, y: pillY - 88 },
    thickness: 0.6,
    color: rgb(0.89, 0.88, 0.94),
  });

  // Admission Status + Ticket Number + Entry Rule
  page.drawCircle({
    x: bodyLeftX + 3,
    y: footerLineY + 34,
    size: 2.6,
    color: rgb(0.05, 0.6, 0.36),
  });
  page.drawText('Single Entry Scan  |  Locks automatically on first gate scan', {
    x: bodyLeftX + 10,
    y: footerLineY + 31.5,
    size: 7.9,
    font: fontBold,
    color: rgb(0.04, 0.44, 0.27),
  });

  const uniqueTicketNo = toPdfSafeText(ticket.ticketId || '').slice(0, 38);
  if (uniqueTicketNo) {
    page.drawText(`Ticket No: ${uniqueTicketNo}`, {
      x: bodyLeftX,
      y: footerLineY + 19,
      size: 7,
      font: fontMono,
      color: rgb(0.42, 0.44, 0.54),
    });
  }

  page.drawText('Show this QR at the entry gate. No re-entry after scan.', {
    x: bodyLeftX,
    y: footerLineY + 7.5,
    size: 7.4,
    font: fontRegular,
    color: rgb(0.42, 0.44, 0.52),
  });

  // Right Zone: High-Contrast Vector QR Box with Viewfinder Corner Brackets
  const scanHeader = 'SCAN AT ENTRY GATE';
  const scanHeaderW = fontBold.widthOfTextAtSize(scanHeader, 7.2);
  page.drawText(scanHeader, {
    x: stubCenterX - scanHeaderW / 2,
    y: headerY - 16,
    size: 7.2,
    font: fontBold,
    color: rgb(0.24, 0.18, 0.45),
  });

  const qrSize = 122;
  const qrPad = 6;
  const qrBoxW = qrSize + qrPad * 2; // 134
  const qrBoxH = qrSize + qrPad * 2; // 134
  const qrBoxX = stubCenterX - qrBoxW / 2;
  const qrBoxY = footerLineY + 22; // 62 .. 196

  page.drawRectangle({
    x: qrBoxX,
    y: qrBoxY,
    width: qrBoxW,
    height: qrBoxH,
    color: rgb(1, 1, 1),
    borderColor: rgb(0.84, 0.82, 0.92),
    borderWidth: 0.8,
  });

  drawVectorQrCode(page, rawToken, {
    x: qrBoxX + qrPad,
    y: qrBoxY + qrPad,
    size: qrSize,
    quietModules: 2,
    darkColor: rgb(0.06, 0.09, 0.16),
    errorCorrectionLevel: 'H',
  });

  // 4 Viewfinder Corner Brackets around QR Frame
  const arm = 9;
  const bColor = theme.bracket;
  const bThick = 1.6;
  page.drawLine({ start: { x: qrBoxX, y: qrBoxY + qrBoxH }, end: { x: qrBoxX + arm, y: qrBoxY + qrBoxH }, thickness: bThick, color: bColor });
  page.drawLine({ start: { x: qrBoxX, y: qrBoxY + qrBoxH }, end: { x: qrBoxX, y: qrBoxY + qrBoxH - arm }, thickness: bThick, color: bColor });
  page.drawLine({ start: { x: qrBoxX + qrBoxW - arm, y: qrBoxY + qrBoxH }, end: { x: qrBoxX + qrBoxW, y: qrBoxY + qrBoxH }, thickness: bThick, color: bColor });
  page.drawLine({ start: { x: qrBoxX + qrBoxW, y: qrBoxY + qrBoxH }, end: { x: qrBoxX + qrBoxW, y: qrBoxY + qrBoxH - arm }, thickness: bThick, color: bColor });
  page.drawLine({ start: { x: qrBoxX, y: qrBoxY }, end: { x: qrBoxX + arm, y: qrBoxY }, thickness: bThick, color: bColor });
  page.drawLine({ start: { x: qrBoxX, y: qrBoxY }, end: { x: qrBoxX, y: qrBoxY + arm }, thickness: bThick, color: bColor });
  page.drawLine({ start: { x: qrBoxX + qrBoxW - arm, y: qrBoxY }, end: { x: qrBoxX + qrBoxW, y: qrBoxY }, thickness: bThick, color: bColor });
  page.drawLine({ start: { x: qrBoxX + qrBoxW, y: qrBoxY }, end: { x: qrBoxX + qrBoxW, y: qrBoxY + arm }, thickness: bThick, color: bColor });

  // Stub Sequence Caption beneath QR
  const captionW = fontMono.widthOfTextAtSize(stubCode, 7.4);
  page.drawText(stubCode, {
    x: stubCenterX - captionW / 2,
    y: footerLineY + 9,
    size: 7.4,
    font: fontMono,
    color: rgb(0.18, 0.12, 0.42),
  });

  // Vertical Perforation Line separating Pass Body & QR Stub
  for (let py = footerLineY + 6; py < headerY - 4; py += 7) {
    page.drawLine({
      start: { x: stubX, y: py },
      end: { x: stubX, y: Math.min(py + 3.5, headerY - 4) },
      thickness: 0.9,
      color: rgb(0.77, 0.75, 0.87),
    });
  }

  // Astra Technology Horizon Footer Strip (Full Width)
  page.drawLine({
    start: { x: cardX + 12, y: footerLineY },
    end: { x: cardRight - 12, y: footerLineY },
    thickness: 0.7,
    color: rgb(0.88, 0.87, 0.93),
  });

  let footerTextX = bodyLeftX;
  if (astraLogoImg) {
    const astraH = 16;
    const scale = astraH / astraLogoImg.height;
    const astraW = Math.min(24, astraLogoImg.width * scale);
    page.drawImage(astraLogoImg, {
      x: bodyLeftX,
      y: cardY + 6,
      width: astraW,
      height: astraH,
    });
    footerTextX = bodyLeftX + astraW + 7;
  }

  page.drawText(
    'Managed by Astra Technology Horizon Pvt. Ltd. | astratech.com.np | 9852048719 | contact@astratech.com.np',
    {
      x: footerTextX,
      y: cardY + 10.5,
      size: 7.1,
      font: fontBold,
      color: rgb(0.24, 0.28, 0.38),
    }
  );

  // Die-Cut Circular Perforation Notches on Top & Bottom of Stub Seam
  page.drawCircle({
    x: stubX,
    y: cardTop,
    size: 7,
    color: outerBg,
    borderColor: rgb(0.81, 0.79, 0.9),
    borderWidth: 0.9,
  });
  page.drawCircle({
    x: stubX,
    y: cardY,
    size: 7,
    color: outerBg,
    borderColor: rgb(0.81, 0.79, 0.9),
    borderWidth: 0.9,
  });
  page.drawRectangle({ x: stubX - 10, y: cardTop + 0.6, width: 20, height: height - cardTop, color: outerBg });
  page.drawRectangle({ x: stubX - 10, y: 0, width: 20, height: cardY - 0.6, color: outerBg });
}

/**
 * Generates a compact multi-page PDF containing one individual vector-QR pass card per guest ticket.
 */
export async function generateConcertBookingPdf(
  tickets: TicketDocument[],
  issuedWithTokens?: IssuedTicketWithToken[],
  options?: { assetBaseUrl?: string }
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const first = tickets[0];
  pdfDoc.setTitle(
    `JAY MEDIA E-Tickets - ${toPdfSafeText(first?.bookingId || 'Booking')}`
  );
  pdfDoc.setAuthor('JAY MEDIA Management Pvt. Ltd.');
  pdfDoc.setSubject(toPdfSafeText(first?.eventName || 'Event Pass'));

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const { jayLogoImg, astraLogoImg } = await loadBrandAssets(
    pdfDoc,
    options?.assetBaseUrl
  );

  const tokenByTicketId = new Map<string, string>();
  if (issuedWithTokens) {
    for (const item of issuedWithTokens) {
      tokenByTicketId.set(item.ticket.ticketId, item.rawToken);
    }
  }

  for (const ticket of tickets) {
    const rawToken = resolveRawTokenForTicket(
      ticket,
      tokenByTicketId.get(ticket.ticketId)
    );
    appendTicketPage({
      pdfDoc,
      ticket,
      rawToken,
      fontRegular,
      fontBold,
      fontMono,
      jayLogoImg,
      astraLogoImg,
    });
  }

  return pdfDoc.save();
}

export async function generateConcertTicketPdf(
  ticket: TicketDocument,
  rawToken?: string,
  options?: { assetBaseUrl?: string }
): Promise<Uint8Array> {
  return generateConcertBookingPdf(
    [ticket],
    rawToken ? [{ ticket, rawToken }] : undefined,
    options
  );
}

/**
 * Generates an A4 3x4 (12-per-page) print-ready cutting sheet PDF containing
 * clear category headers, guest names, high-contrast vector QR codes, and Astra footer.
 */
export async function generateCompactQrGridPdf(
  tickets: TicketDocument[],
  issuedWithTokens?: IssuedTicketWithToken[],
  options?: { assetBaseUrl?: string }
): Promise<Uint8Array> {
  if (!tickets.length) {
    throw new Error('Cannot generate QR print sheet without tickets.');
  }

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(
    `JAY MEDIA Print Sheet - ${toPdfSafeText(tickets[0].eventName || 'Event')}`
  );
  pdfDoc.setAuthor('JAY MEDIA Management Pvt. Ltd.');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);
  const { astraLogoImg } = await loadBrandAssets(pdfDoc, options?.assetBaseUrl);

  const tokenByTicketId = new Map<string, string>();
  if (issuedWithTokens) {
    for (const item of issuedWithTokens) {
      tokenByTicketId.set(item.ticket.ticketId, item.rawToken);
    }
  }

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const cols = 3;
  const rows = 4;
  const perPage = cols * rows;
  const marginX = 24;
  const marginY = 26;
  const gapX = 10;
  const gapY = 10;
  const cellW = (pageWidth - marginX * 2 - gapX * (cols - 1)) / cols;
  const cellH = (pageHeight - marginY * 2 - gapY * (rows - 1)) / rows;

  for (let startIdx = 0; startIdx < tickets.length; startIdx += perPage) {
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    const pageTickets = tickets.slice(startIdx, startIdx + perPage);

    for (let cellIdx = 0; cellIdx < pageTickets.length; cellIdx += 1) {
      const ticket = pageTickets[cellIdx];
      const col = cellIdx % cols;
      const row = Math.floor(cellIdx / cols);
      const cellX = marginX + col * (cellW + gapX);
      const cellTop = pageHeight - marginY - row * (cellH + gapY);
      const cellY = cellTop - cellH;
      const accent = getCategoryAccentRgb(ticket.ticketCategory || 'GENERAL');

      // Card container
      page.drawRectangle({
        x: cellX,
        y: cellY,
        width: cellW,
        height: cellH,
        color: rgb(1, 1, 1),
        borderColor: rgb(0.84, 0.86, 0.9),
        borderWidth: 0.8,
      });

      // Top category header band
      page.drawRectangle({
        x: cellX,
        y: cellTop - 22,
        width: cellW,
        height: 22,
        color: accent,
      });

      const catLabel = toPdfSafeText(
        (ticket.ticketCategory || 'GENERAL').toUpperCase()
      ).slice(0, 18);
      const seqBadge = `#${String(ticket.categorySequence ?? ticket.guestNumber ?? 1).padStart(4, '0')}`;
      page.drawText(catLabel, {
        x: cellX + 8,
        y: cellTop - 15,
        size: 8.2,
        font: fontBold,
        color: rgb(1, 1, 1),
      });
      const seqW = fontMono.widthOfTextAtSize(seqBadge, 7.6);
      page.drawText(seqBadge, {
        x: cellX + cellW - seqW - 8,
        y: cellTop - 14.5,
        size: 7.6,
        font: fontMono,
        color: rgb(0.95, 0.95, 0.98),
      });

      const rawToken = resolveRawTokenForTicket(
        ticket,
        tokenByTicketId.get(ticket.ticketId)
      );
      const qrSize = 96;
      const qrX = cellX + (cellW - qrSize) / 2;
      const qrY = cellTop - 22 - 5 - qrSize;

      drawVectorQrCode(page, rawToken, {
        x: qrX,
        y: qrY,
        size: qrSize,
        quietModules: 2,
        darkColor: rgb(0.06, 0.09, 0.16),
        errorCorrectionLevel: 'H',
      });

      const guestLine = toPdfSafeText(ticket.guestName || 'Guest').slice(0, 26);
      page.drawText(guestLine, {
        x: cellX + 8,
        y: qrY - 12,
        size: 8.5,
        font: fontBold,
        color: rgb(0.08, 0.1, 0.16),
      });

      page.drawText('JAY MEDIA MANAGEMENT PVT. LTD.', {
        x: cellX + 8,
        y: qrY - 22,
        size: 6.4,
        font: fontBold,
        color: rgb(0.32, 0.34, 0.44),
      });

      const gridTicketNo = toPdfSafeText(ticket.ticketId || '').slice(0, 30);
      if (gridTicketNo) {
        page.drawText(gridTicketNo, {
          x: cellX + 8,
          y: qrY - 31.5,
          size: 7,
          font: fontMono,
          color: rgb(0.42, 0.44, 0.54),
        });
      }

      // Astra Technology Horizon Pvt. Ltd. footer in each badge card
      page.drawLine({
        start: { x: cellX + 6, y: cellY + 21 },
        end: { x: cellX + cellW - 6, y: cellY + 21 },
        thickness: 0.5,
        color: rgb(0.88, 0.89, 0.92),
      });

      let badgeFooterX = cellX + 8;
      if (astraLogoImg) {
        const iconH = 14;
        const scale = iconH / astraLogoImg.height;
        const iconW = Math.min(18, astraLogoImg.width * scale);
        page.drawImage(astraLogoImg, {
          x: cellX + 7,
          y: cellY + 3.5,
          width: iconW,
          height: iconH,
        });
        badgeFooterX = cellX + 7 + iconW + 4;
      }

      page.drawText('Managed by Astra Technology Horizon Pvt. Ltd.', {
        x: badgeFooterX,
        y: cellY + 12.5,
        size: 5.2,
        font: fontBold,
        color: rgb(0.22, 0.26, 0.36),
      });

      page.drawText('astratech.com.np | 9852048719 | contact@astratech.com.np', {
        x: badgeFooterX,
        y: cellY + 5.5,
        size: 4.8,
        font: fontRegular,
        color: rgb(0.32, 0.36, 0.45),
      });
    }
  }

  return pdfDoc.save();
}
