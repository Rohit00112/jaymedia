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
import type {
  IssuedTicketWithToken,
  TicketDesignType,
  TicketDocument,
} from '@/lib/ticketing/types';
import {
  decryptQrTokenFromStorage,
  verifyDecryptedQrTokenIntegrity,
} from '@/lib/ticketing/qrToken';
import { TicketingError } from '@/lib/ticketing/repository';

export type TicketPdfDesign = TicketDesignType;

const globalBrandCache = globalThis as typeof globalThis & {
  __jmmBrandAssetBytes?: {
    jayLogo?: Uint8Array | null;
    astraLogo?: Uint8Array | null;
    atifPortrait?: Uint8Array | null;
  };
};

function isAtifAslamEvent(ticket: TicketDocument): boolean {
  const haystack = `${ticket.eventId ?? ''} ${ticket.eventName ?? ''} ${ticket.artistName ?? ''}`.toLowerCase();
  return haystack.includes('atif');
}

function drawRightFadeOverlay(
  page: PDFPage,
  x: number,
  y: number,
  width: number,
  height: number,
  bgColor: RGB,
  steps = 18
): void {
  const sliceW = width / steps;
  for (let i = 0; i < steps; i += 1) {
    const t = (i + 1) / steps;
    // Smooth quadratic ramp to 1.0 so the right seam melts cleanly into midnight navy
    const opacity = Math.min(1, t * t);
    page.drawRectangle({
      x: x + i * sliceW,
      y,
      width: sliceW + 0.35,
      height,
      color: bgColor,
      opacity,
    });
  }
}

function drawQrViewfinderBrackets(
  page: PDFPage,
  qrBoxX: number,
  qrBoxY: number,
  qrBoxW: number,
  qrBoxH: number,
  color: RGB,
  arm = 10,
  thickness = 1.7
): void {
  page.drawLine({ start: { x: qrBoxX, y: qrBoxY + qrBoxH }, end: { x: qrBoxX + arm, y: qrBoxY + qrBoxH }, thickness, color });
  page.drawLine({ start: { x: qrBoxX, y: qrBoxY + qrBoxH }, end: { x: qrBoxX, y: qrBoxY + qrBoxH - arm }, thickness, color });
  page.drawLine({ start: { x: qrBoxX + qrBoxW - arm, y: qrBoxY + qrBoxH }, end: { x: qrBoxX + qrBoxW, y: qrBoxY + qrBoxH }, thickness, color });
  page.drawLine({ start: { x: qrBoxX + qrBoxW, y: qrBoxY + qrBoxH }, end: { x: qrBoxX + qrBoxW, y: qrBoxY + qrBoxH - arm }, thickness, color });
  page.drawLine({ start: { x: qrBoxX, y: qrBoxY }, end: { x: qrBoxX + arm, y: qrBoxY }, thickness, color });
  page.drawLine({ start: { x: qrBoxX, y: qrBoxY }, end: { x: qrBoxX, y: qrBoxY + arm }, thickness, color });
  page.drawLine({ start: { x: qrBoxX + qrBoxW - arm, y: qrBoxY }, end: { x: qrBoxX + qrBoxW, y: qrBoxY }, thickness, color });
  page.drawLine({ start: { x: qrBoxX + qrBoxW, y: qrBoxY }, end: { x: qrBoxX + qrBoxW, y: qrBoxY + arm }, thickness, color });
}

function drawCenteredAstraFooter(params: {
  page: PDFPage;
  cardX: number;
  cardY: number;
  cardW: number;
  footerH: number;
  fontBold: PDFFont;
  fontRegular: PDFFont;
  astraLogoImg: PDFImage | null;
  logoSize: number;
  titleSize: number;
  detailSize: number;
}): void {
  const {
    page,
    cardX,
    cardY,
    cardW,
    footerH,
    fontBold,
    fontRegular,
    astraLogoImg,
    logoSize,
    titleSize,
    detailSize,
  } = params;

  const footerTop = cardY + footerH;
  page.drawRectangle({
    x: cardX,
    y: cardY,
    width: cardW,
    height: footerH,
    color: rgb(1, 1, 1),
  });
  page.drawLine({
    start: { x: cardX, y: footerTop },
    end: { x: cardX + cardW, y: footerTop },
    thickness: 0.7,
    color: rgb(0.87, 0.86, 0.92),
  });

  const line1 = 'Managed by Astra Technology Horizon Pvt. Ltd.';
  const line2 = 'astratech.com.np  |  +9779852048719  |  contact@astratech.com.np';
  let logoW = 0;
  let logoH = 0;
  const gap = astraLogoImg ? 7 : 0;
  if (astraLogoImg) {
    logoH = logoSize;
    const scale = logoH / astraLogoImg.height;
    logoW = Math.min(logoSize * 1.4, astraLogoImg.width * scale);
  }

  const maxTextW = cardW - 16 - logoW - gap;
  let fittedDetailSize = detailSize;
  while (
    fittedDetailSize > 4.6 &&
    fontRegular.widthOfTextAtSize(line2, fittedDetailSize) > maxTextW
  ) {
    fittedDetailSize -= 0.15;
  }

  const line1W = fontBold.widthOfTextAtSize(line1, titleSize);
  const line2W = fontRegular.widthOfTextAtSize(line2, fittedDetailSize);
  const textBlockW = Math.max(line1W, line2W);

  const totalW = logoW + gap + textBlockW;
  const startX = cardX + Math.max(8, (cardW - totalW) / 2);

  if (astraLogoImg) {
    page.drawImage(astraLogoImg, {
      x: startX,
      y: cardY + (footerH - logoH) / 2,
      width: logoW,
      height: logoH,
    });
  }

  const textX = startX + logoW + gap;
  page.drawText(line1, {
    x: textX,
    y: cardY + footerH / 2 + 2.2,
    size: titleSize,
    font: fontBold,
    color: rgb(0.17, 0.21, 0.31),
  });
  page.drawText(line2, {
    x: textX,
    y: cardY + footerH / 2 - fittedDetailSize - 2.5,
    size: fittedDetailSize,
    font: fontRegular,
    color: rgb(0.32, 0.36, 0.46),
  });
}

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
        // Small 0.18pt overlap prevents hairline subpixel antialiasing seams in PDF rasterizers
        width: runLen * cell + 0.18,
        height: cell + 0.18,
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

function isHospitalityTierCategory(category: string): boolean {
  const upper = category.trim().toUpperCase();
  return (
    upper.includes('LOUNGE') ||
    (upper.includes('VVIP') &&
      (upper.includes('TABLE') || upper.includes('HOSPITALITY'))) ||
    upper.includes('PREMIUM')
  );
}
function getCategoryTheme(category: string): CategoryTheme {
  const upper = category.toUpperCase();
  const isHospitality = isHospitalityTierCategory(upper);

  if (upper.includes('VVIP')) {
    if (isHospitality) {
      // Untouched VVIP Lounge / VVIP Table theme (Royal Burgundy & Gold)
      return {
        pillBg: rgb(0.42, 0.07, 0.18),
        stripe: rgb(0.95, 0.74, 0.22),
        bracket: rgb(0.52, 0.1, 0.22),
        softTint: rgb(0.995, 0.968, 0.974),
      };
    }
    // Standalone VVIP pass theme (Royal Amethyst & Gold, General layout)
    return {
      pillBg: rgb(0.32, 0.08, 0.44),
      stripe: rgb(0.92, 0.72, 0.22),
      bracket: rgb(0.42, 0.12, 0.56),
      softTint: rgb(0.978, 0.955, 0.995),
    };
  }
  if (upper.includes('PREMIUM')) {
    return {
      pillBg: rgb(0.24, 0.2, 0.72),
      stripe: rgb(0.92, 0.72, 0.22),
      bracket: rgb(0.31, 0.27, 0.85),
      softTint: rgb(0.96, 0.96, 1),
    };
  }
  if (upper.includes('VIP')) {
    if (isHospitality) {
      // Untouched VIP Lounge theme (Warm Amber & Gold)
      return {
        pillBg: rgb(0.68, 0.34, 0.04),
        stripe: rgb(0.95, 0.74, 0.22),
        bracket: rgb(0.76, 0.44, 0.06),
        softTint: rgb(0.995, 0.975, 0.935),
      };
    }
    // Standalone VIP pass theme (Royal Sapphire & Sky Blue, General layout)
    return {
      pillBg: rgb(0.06, 0.3, 0.55),
      stripe: rgb(0.22, 0.68, 0.92),
      bracket: rgb(0.08, 0.38, 0.68),
      softTint: rgb(0.945, 0.975, 0.998),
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
  if (
    upper.includes('CREATOR') ||
    upper.includes('MEDIA') ||
    upper.includes('PRESS')
  ) {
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

interface HospitalityCopy {
  headline: string;
  sub: string;
  titleColor: RGB;
  plaqueBg: RGB;
  plaqueBorder: RGB;
}

/** Category label without the trailing VVIP table number (e.g. "VVIP TABLE N-1" -> "VVIP TABLE"). */
function getDisplayCategory(ticket: TicketDocument): string {
  const cat = toPdfSafeText(ticket.ticketCategory || 'GENERAL').toUpperCase();
  const table = toPdfSafeText(ticket.tableNumber || '').toUpperCase();
  if (table && cat.endsWith(` ${table}`)) {
    return cat.slice(0, cat.length - table.length - 1).trim();
  }
  return cat;
}

function getTableNumber(ticket: TicketDocument): string {
  return toPdfSafeText(ticket.tableNumber || '').toUpperCase().slice(0, 8);
}

function getCustomGuestName(ticket: TicketDocument): string {
  return toPdfSafeText(ticket.customGuestName || '').slice(0, 40);
}

/**
 * "Thank You for Purchasing" plaque copy strictly for Lounge / VVIP Table hospitality passes
 * (VVIP TABLE, VVIP LOUNGE, VIP LOUNGE, PREMIUM LOUNGE).
 * Standalone VVIP, VIP, GENERAL, and all other tiers return null so they use the standard layout.
 */
function resolveHospitalityCopy(ticket: TicketDocument): HospitalityCopy | null {
  const upper = (ticket.ticketCategory || '').toUpperCase();
  const table = getTableNumber(ticket);
  if (!isHospitalityTierCategory(upper)) {
    return null;
  }
  if (upper.includes('VVIP')) {
    return {
      headline: 'Thank You for Purchasing',
      sub: `${table ? `VVIP TABLE ${table}` : 'OFFICIAL VVIP LOUNGE PASS'}  |  JAY MEDIA MANAGEMENT`,
      titleColor: rgb(0.42, 0.07, 0.18),
      plaqueBg: rgb(0.998, 0.984, 0.945),
      plaqueBorder: rgb(0.83, 0.64, 0.18),
    };
  }
  if (upper.includes('PREMIUM')) {
    return {
      headline: 'Thank You for Purchasing',
      sub: 'OFFICIAL PREMIUM LOUNGE PASS  |  JAY MEDIA MANAGEMENT',
      titleColor: rgb(0.2, 0.16, 0.62),
      plaqueBg: rgb(0.975, 0.975, 1),
      plaqueBorder: rgb(0.76, 0.62, 0.22),
    };
  }
  if (upper.includes('VIP')) {
    return {
      headline: 'Thank You for Purchasing',
      sub: 'OFFICIAL VIP LOUNGE PASS  |  JAY MEDIA MANAGEMENT',
      titleColor: rgb(0.55, 0.26, 0.03),
      plaqueBg: rgb(0.998, 0.985, 0.945),
      plaqueBorder: rgb(0.85, 0.64, 0.18),
    };
  }
  return null;
}

function drawGoldDiamond(page: PDFPage, cx: number, cy: number, r: number, color: RGB): void {
  const steps = 5;
  const sliceH = (r * 2) / steps;
  for (let i = 0; i < steps; i += 1) {
    const frac = i / (steps - 1);
    const halfW = r * (1 - Math.abs(frac * 2 - 1));
    page.drawRectangle({
      x: cx - halfW,
      y: cy - r + i * sliceH,
      width: Math.max(0.6, halfW * 2),
      height: sliceH + 0.15,
      color,
    });
  }
}

/** Draws the gold-trimmed "Thank You for Purchasing" plaque with an optional GUEST: name row. */
function drawHospitalityPlaque(params: {
  page: PDFPage;
  x: number;
  y: number;
  width: number;
  height: number;
  copy: HospitalityCopy;
  stripe: RGB;
  guestName: string;
  fontBold: PDFFont;
  fontSerif: PDFFont;
  scale?: number;
}): void {
  const { page, x, y, width, height, copy, stripe, guestName, fontBold, fontSerif } = params;
  const s = params.scale ?? 1;
  const centerX = x + width / 2;

  page.drawRectangle({
    x,
    y,
    width,
    height,
    color: copy.plaqueBg,
    borderColor: copy.plaqueBorder,
    borderWidth: 0.9,
  });
  page.drawRectangle({ x, y, width: 3.2 * s, height, color: stripe });
  page.drawRectangle({ x: x + width - 3.2 * s, y, width: 3.2 * s, height, color: stripe });

  const fitText = (text: string, font: PDFFont, size: number, maxW: number) => {
    let sz = size;
    while (sz > 5 && font.widthOfTextAtSize(text, sz) > maxW) sz -= 0.2;
    return sz;
  };
  const innerW = width - 24 * s;

  let headBaseY = y + height / 2 + 1.6 * s;
  let subY = y + 6.3 * s;

  if (guestName) {
    const label = 'GUEST:';
    const labelSize = 6.9 * s;
    const nameSize = fitText(guestName, fontBold, 10.5 * s, innerW - fontBold.widthOfTextAtSize(label, labelSize) - 6);
    const labelW = fontBold.widthOfTextAtSize(label, labelSize);
    const nameW = fontBold.widthOfTextAtSize(guestName, nameSize);
    const gap = 4.5 * s;
    const startX = centerX - (labelW + gap + nameW) / 2;
    const rowY = y + height - 14.2 * s;
    page.drawText(label, { x: startX, y: rowY + 1, size: labelSize, font: fontBold, color: rgb(0.48, 0.44, 0.36) });
    page.drawText(guestName, { x: startX + labelW + gap, y: rowY, size: nameSize, font: fontBold, color: rgb(0.08, 0.09, 0.16) });
    page.drawLine({
      start: { x: x + 18 * s, y: rowY - 5.3 * s },
      end: { x: x + width - 18 * s, y: rowY - 5.3 * s },
      thickness: 0.5,
      color: rgb(0.89, 0.8, 0.56),
    });
    headBaseY = y + 15.2 * s;
    subY = y + 5.5 * s;
  } else {
    headBaseY = y + 17.2 * s;
  }

  const headSize = fitText(copy.headline, fontSerif, (guestName ? 11.8 : 12.4) * s, innerW - 24 * s);
  const headW = fontSerif.widthOfTextAtSize(copy.headline, headSize);
  const headX = centerX - headW / 2;
  page.drawText(copy.headline, { x: headX, y: headBaseY, size: headSize, font: fontSerif, color: copy.titleColor });
  drawGoldDiamond(page, headX - 9 * s, headBaseY + headSize * 0.32, 2.4 * s, copy.plaqueBorder);
  drawGoldDiamond(page, headX + headW + 9 * s, headBaseY + headSize * 0.32, 2.4 * s, copy.plaqueBorder);

  const subSize = fitText(copy.sub, fontBold, 6.1 * s, innerW);
  const subW = fontBold.widthOfTextAtSize(copy.sub, subSize);
  page.drawText(copy.sub, { x: centerX - subW / 2, y: subY, size: subSize, font: fontBold, color: rgb(0.36, 0.38, 0.48) });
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
  options?: { assetBaseUrl?: string; includeAtifPortrait?: boolean }
): Promise<{
  jayLogoImg: PDFImage | null;
  astraLogoImg: PDFImage | null;
  atifPortraitImg: PDFImage | null;
}> {
  const assetBaseUrl = options?.assetBaseUrl;
  const includeAtifPortrait = options?.includeAtifPortrait ?? false;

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
  if (includeAtifPortrait && cache.atifPortrait === undefined) {
    cache.atifPortrait = await readPublicAssetBytes(
      'images/official/atif-aslam-ticket-portrait.jpg',
      assetBaseUrl
    );
  }

  let jayLogoImg: PDFImage | null = null;
  let astraLogoImg: PDFImage | null = null;
  let atifPortraitImg: PDFImage | null = null;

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

  if (includeAtifPortrait && cache.atifPortrait) {
    try {
      atifPortraitImg = await pdfDoc.embedJpg(cache.atifPortrait);
    } catch {
      atifPortraitImg = null;
    }
  }

  return { jayLogoImg, astraLogoImg, atifPortraitImg };
}

/**
 * Option 3: Vertical Mobile / Wallet Pass (360 x 620 pt).
 * Phone-first portrait concert pass featuring Atif Aslam's stage portrait on top-left,
 * no guest name block, perforated tear seam, centered high-contrast vector QR code,
 * and full Astra Technology Horizon footer with contact@astratech.com.np.
 */
function appendMobilePassPage(params: {
  pdfDoc: PDFDocument;
  ticket: TicketDocument;
  rawToken: string;
  fontRegular: PDFFont;
  fontBold: PDFFont;
  fontMono: PDFFont;
  fontSerif: PDFFont;
  jayLogoImg: PDFImage | null;
  astraLogoImg: PDFImage | null;
  atifPortraitImg: PDFImage | null;
  whiteBackground?: boolean;
}): void {
  const {
    pdfDoc,
    ticket,
    rawToken,
    fontRegular,
    fontBold,
    fontMono,
    fontSerif,
    jayLogoImg,
    astraLogoImg,
    atifPortraitImg,
    whiteBackground,
  } = params;

  const width = 360;
  const height = 620;
  const page = pdfDoc.addPage([width, height]);
  const centerX = width / 2;

  const catUpper = getDisplayCategory(ticket);
  const tableNo = getTableNumber(ticket);
  const guestNameText = getCustomGuestName(ticket);
  const hospitality = resolveHospitalityCopy(ticket);
  const hasGuestRow = Boolean(hospitality && guestNameText);
  const hasStandaloneNameRow = !hospitality && Boolean(guestNameText);
  const theme = getCategoryTheme(catUpper);
  const seqNum = ticket.categorySequence ?? ticket.guestNumber ?? 1;
  const paddedSeq = String(seqNum).padStart(4, '0');
  const stubCode = tableNo
    ? `${catUpper.slice(0, 14)} (${tableNo}) #${paddedSeq}`
    : `${catUpper.slice(0, 18)} #${paddedSeq}`;
  const isAtif = isAtifAslamEvent(ticket);

  const outerBg = whiteBackground ? rgb(1, 1, 1) : rgb(0.935, 0.935, 0.965);
  const heroBg = rgb(0.012, 0.035, 0.09); // #030917 midnight stage
  const gold = rgb(0.95, 0.74, 0.22);

  // Outer studio mat background
  page.drawRectangle({ x: 0, y: 0, width, height, color: outerBg });

  const cardX = 14;
  const cardY = 14;
  const cardW = width - 28; // 332
  const cardH = height - 28; // 592
  const cardTop = cardY + cardH; // 606
  const cardRight = cardX + cardW; // 346

  // Soft elevation drop shadow beneath pass
  page.drawRectangle({
    x: cardX + 2.5,
    y: cardY - 2.5,
    width: cardW,
    height: cardH,
    color: rgb(0.83, 0.82, 0.89),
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

  // Layout vertical anchors (y = 0 at bottom)
  const footerH = 38;
  const footerTop = cardY + footerH; // 52
  const tearY = hospitality
    ? hasGuestRow
      ? 270
      : 284
    : hasStandaloneNameRow
    ? 288
    : 296;
  const topBarH = 5;
  const heroH = 168;
  const heroTop = cardTop - topBarH; // 601
  const heroY = heroTop - heroH; // 433

  // Top tier color bar
  page.drawRectangle({
    x: cardX,
    y: heroTop,
    width: cardW,
    height: topBarH,
    color: theme.stripe,
  });

  // Dark Stage Hero Band
  page.drawRectangle({
    x: cardX,
    y: heroY,
    width: cardW,
    height: heroH,
    color: heroBg,
  });

  // Left Atif Aslam portrait (exact 3:4 aspect ratio: 126 x 168) with smooth right fade
  const showPortrait = isAtif && Boolean(atifPortraitImg);
  let heroTextX = cardX + 18;
  if (showPortrait && atifPortraitImg) {
    const portraitW = 126;
    page.drawImage(atifPortraitImg, {
      x: cardX,
      y: heroY,
      width: portraitW,
      height: heroH,
    });
    drawRightFadeOverlay(page, cardX + portraitW - 28, heroY, 29, heroH, heroBg, 18);
    heroTextX = cardX + portraitW + 8;
  }

  // Metallic gold divider strip under hero
  page.drawRectangle({
    x: cardX,
    y: heroY - 2.5,
    width: cardW,
    height: 2.5,
    color: gold,
  });

  // Hero Top Row: JAY MEDIA logo + Sequence badge
  if (jayLogoImg) {
    const logoH = 22;
    const scale = logoH / jayLogoImg.height;
    const logoW = Math.min(56, jayLogoImg.width * scale);
    page.drawImage(jayLogoImg, {
      x: heroTextX,
      y: heroTop - 32,
      width: logoW,
      height: logoH,
    });
  }

  const seqBadgeText = tableNo ? `${tableNo} | #${paddedSeq}` : `#${paddedSeq}`;
  const seqBadgeTextW = fontMono.widthOfTextAtSize(seqBadgeText, 8.8);
  const seqBadgeW = seqBadgeTextW + 12;
  const seqBadgeX = cardRight - 14 - seqBadgeW;
  const seqBadgeY = heroTop - 29;
  page.drawRectangle({
    x: seqBadgeX,
    y: seqBadgeY,
    width: seqBadgeW,
    height: 17,
    color: rgb(0.11, 0.1, 0.17),
    borderColor: rgb(0.75, 0.58, 0.2),
    borderWidth: 0.7,
  });
  page.drawText(seqBadgeText, {
    x: seqBadgeX + (seqBadgeW - seqBadgeTextW) / 2,
    y: seqBadgeY + 5,
    size: 8.8,
    font: fontMono,
    color: rgb(0.97, 0.8, 0.36),
  });

  // Hero Event Typography
  if (isAtif) {
    page.drawText('SUBAH AYE NA TOUR', {
      x: heroTextX,
      y: heroTop - 57,
      size: 7.2,
      font: fontBold,
      color: rgb(0.97, 0.8, 0.36),
    });
    page.drawText('ATIF ASLAM', {
      x: heroTextX,
      y: heroTop - 82,
      size: 19.5,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
    page.drawText('LIVE IN NEPAL', {
      x: heroTextX,
      y: heroTop - 99,
      size: 11.2,
      font: fontBold,
      color: rgb(0.82, 0.86, 1),
    });
    page.drawRectangle({
      x: heroTextX,
      y: heroTop - 110,
      width: 44,
      height: 1.5,
      color: gold,
    });
    page.drawText('Eastern Echoes', {
      x: heroTextX,
      y: heroTop - 125,
      size: 8.6,
      font: fontBold,
      color: rgb(0.89, 0.91, 0.98),
    });
  } else {
    const titleParts = splitEventTitle(ticket.eventName);
    page.drawText('OFFICIAL LIVE EVENT', {
      x: heroTextX,
      y: heroTop - 57,
      size: 7.2,
      font: fontBold,
      color: rgb(0.97, 0.8, 0.36),
    });
    const hSize = titleParts.headline.length > 22 ? 13 : 16;
    page.drawText(titleParts.headline.slice(0, 34), {
      x: heroTextX,
      y: heroTop - 80,
      size: hSize,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
    if (titleParts.subtitle) {
      page.drawText(titleParts.subtitle.slice(0, 38), {
        x: heroTextX,
        y: heroTop - 98,
        size: 9.2,
        font: fontBold,
        color: rgb(0.82, 0.86, 1),
      });
    }
    page.drawRectangle({
      x: heroTextX,
      y: heroTop - 110,
      width: 44,
      height: 1.5,
      color: gold,
    });
  }

  page.drawText('JAY MEDIA MANAGEMENT PVT. LTD.', {
    x: heroTextX,
    y: heroY + 21,
    size: 6.7,
    font: fontBold,
    color: rgb(0.7, 0.74, 0.88),
  });
  page.drawText('OFFICIAL GATE QR CREDENTIAL', {
    x: heroTextX,
    y: heroY + 10.5,
    size: 6.3,
    font: fontRegular,
    color: rgb(0.56, 0.62, 0.77),
  });

  // White Event Details Section
  const bodyX = cardX + 18; // 32
  const bodyRight = cardRight - 18; // 328
  const bodyW = bodyRight - bodyX;
  // Hospitality tiers use a slightly tighter grid so the Thank You plaque fits above the tear line
  const L = hospitality
    ? { pillY: 399, div1: 390, label: 378, value: 365, detail: 354, div2: 0, ruleY: hasGuestRow ? 280.5 : 294.5 }
    : hasStandaloneNameRow
    ? { pillY: 399, div1: 390, label: 378, value: 365, detail: 354, div2: 0, ruleY: 299 }
    : { pillY: 395, div1: 382, label: 367, value: 352.5, detail: 340, div2: 327, ruleY: 310.3 };

  // Category Pill + optional TABLE badge + ADMIT ONE Badge
  const catLabel = catUpper.slice(0, 22);
  const catFontSize = tableNo ? 9.6 : 10;
  const catTextW = fontBold.widthOfTextAtSize(catLabel, catFontSize);
  const pillW = tableNo
    ? Math.min(150, Math.max(96, catTextW + 20))
    : Math.min(190, Math.max(106, catTextW + 24));
  const pillY = L.pillY;
  page.drawRectangle({ x: bodyX, y: pillY, width: pillW, height: 23, color: theme.pillBg });
  page.drawRectangle({ x: bodyX, y: pillY + 20.5, width: pillW, height: 2.5, color: theme.stripe });
  page.drawText(catLabel, {
    x: bodyX + (pillW - catTextW) / 2,
    y: pillY + 7.2,
    size: catFontSize,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  if (tableNo) {
    const tblText = `TABLE: ${tableNo}`;
    const tblTextW = fontBold.widthOfTextAtSize(tblText, 8.6);
    const tblW = tblTextW + 16;
    const tblX = bodyX + pillW + 7;
    page.drawRectangle({
      x: tblX,
      y: pillY + 1,
      width: tblW,
      height: 21,
      color: rgb(0.998, 0.975, 0.91),
      borderColor: rgb(0.83, 0.62, 0.14),
      borderWidth: 1,
    });
    page.drawText(tblText, {
      x: tblX + (tblW - tblTextW) / 2,
      y: pillY + 7.7,
      size: 8.6,
      font: fontBold,
      color: rgb(0.42, 0.07, 0.18),
    });
  }

  const admitTag = 'ADMIT ONE';
  const admitTagTextW = fontBold.widthOfTextAtSize(admitTag, 7.6);
  const admitTagW = admitTagTextW + 18;
  const admitTagX = bodyRight - admitTagW;
  page.drawRectangle({
    x: admitTagX,
    y: pillY + 1.5,
    width: admitTagW,
    height: 20,
    color: rgb(0.93, 0.99, 0.96),
    borderColor: rgb(0.66, 0.89, 0.78),
    borderWidth: 0.75,
  });
  page.drawText(admitTag, {
    x: admitTagX + (admitTagW - admitTagTextW) / 2,
    y: pillY + 8,
    size: 7.6,
    font: fontBold,
    color: rgb(0.03, 0.44, 0.27),
  });

  // Divider 1
  page.drawLine({
    start: { x: bodyX, y: L.div1 },
    end: { x: bodyRight, y: L.div1 },
    thickness: 0.6,
    color: rgb(0.89, 0.88, 0.94),
  });

  // 2-Column Metadata Row (Date & Show Time | Venue)
  const dateParts = splitDateDisplay(ticket.eventDateDisplay);
  const venueParts = splitVenueParts(ticket.venue);
  const col2X = bodyX + 166;
  const col1MaxW = col2X - bodyX - 8;
  const col2MaxW = bodyRight - col2X;
  const fitSize = (text: string, font: PDFFont, size: number, maxW: number) => {
    let sz = size;
    while (sz > 6 && font.widthOfTextAtSize(text, sz) > maxW) sz -= 0.2;
    return sz;
  };

  const datePrimary = dateParts.primary.slice(0, 40);
  const dateDetail = toPdfSafeText(
    `${ticket.eventTime || '6:00 PM Onwards'}${dateParts.secondary ? ` ${dateParts.secondary}` : ''}`
  ).slice(0, 48);
  const venuePrimary = venueParts.primary.slice(0, 34);
  const venueDetail = venueParts.secondary.slice(0, 36);

  page.drawText('DATE & SHOW TIME', { x: bodyX, y: L.label, size: 6.9, font: fontBold, color: rgb(0.46, 0.44, 0.56) });
  page.drawText(datePrimary, {
    x: bodyX,
    y: L.value,
    size: fitSize(datePrimary, fontBold, 9.4, col1MaxW),
    font: fontBold,
    color: rgb(0.09, 0.1, 0.18),
  });
  page.drawText(dateDetail, {
    x: bodyX,
    y: L.detail,
    size: fitSize(dateDetail, fontRegular, 7.4, col1MaxW),
    font: fontRegular,
    color: rgb(0.38, 0.4, 0.49),
  });

  page.drawText('VENUE', { x: col2X, y: L.label, size: 6.9, font: fontBold, color: rgb(0.46, 0.44, 0.56) });
  page.drawText(venuePrimary, {
    x: col2X,
    y: L.value,
    size: fitSize(venuePrimary, fontBold, 9.4, col2MaxW),
    font: fontBold,
    color: rgb(0.09, 0.1, 0.18),
  });
  page.drawText(venueDetail, {
    x: col2X,
    y: L.detail,
    size: fitSize(venueDetail, fontRegular, 7.4, col2MaxW),
    font: fontRegular,
    color: rgb(0.38, 0.4, 0.49),
  });

  if (hospitality) {
    // Gold-trimmed "Thank You for Purchasing" plaque (with optional GUEST: name row)
    const plaqueH = hasGuestRow ? 49 : 33;
    const plaqueY = hasGuestRow ? 297 : 312;
    drawHospitalityPlaque({
      page,
      x: bodyX,
      y: plaqueY,
      width: bodyW,
      height: plaqueH,
      copy: hospitality,
      stripe: theme.stripe,
      guestName: hasGuestRow ? guestNameText : '',
      fontBold,
      fontSerif,
    });
  } else if (hasStandaloneNameRow) {
    // Clean optional Creator / Guest name bar for CREATORS (preserves existing card design)
    const nameBarY = 315;
    const nameBarH = 26;
    const rolePrefix = catUpper.includes('CREATOR') ? 'CREATOR:' : 'GUEST:';
    const prefixSize = 7.4;
    const prefixW = fontBold.widthOfTextAtSize(rolePrefix, prefixSize);
    const maxNameW = bodyW - prefixW - 26;
    const nSize = fitSize(guestNameText, fontBold, 10.6, maxNameW);
    const nW = fontBold.widthOfTextAtSize(guestNameText, nSize);
    const gap = 5;
    const startX = centerX - (prefixW + gap + nW) / 2;

    page.drawRectangle({
      x: bodyX,
      y: nameBarY,
      width: bodyW,
      height: nameBarH,
      color: theme.softTint,
      borderColor: theme.stripe,
      borderWidth: 0.85,
    });
    page.drawRectangle({
      x: bodyX,
      y: nameBarY,
      width: 3,
      height: nameBarH,
      color: theme.pillBg,
    });
    page.drawText(rolePrefix, {
      x: startX,
      y: nameBarY + 9.2,
      size: prefixSize,
      font: fontBold,
      color: theme.pillBg,
    });
    page.drawText(guestNameText, {
      x: startX + prefixW + gap,
      y: nameBarY + 8.6,
      size: nSize,
      font: fontBold,
      color: rgb(0.08, 0.1, 0.18),
    });
  } else {
    // Divider 2
    page.drawLine({
      start: { x: bodyX, y: L.div2 },
      end: { x: bodyRight, y: L.div2 },
      thickness: 0.6,
      color: rgb(0.89, 0.88, 0.94),
    });
  }

  // Entry Security Rule Row
  page.drawCircle({ x: bodyX + 3.5, y: L.ruleY + 2.7, size: 2.8, color: rgb(0.05, 0.6, 0.36) });
  page.drawText('Single Entry Only  |  Locks automatically on first gate scan', {
    x: bodyX + 11,
    y: L.ruleY,
    size: 7.9,
    font: fontBold,
    color: rgb(0.04, 0.44, 0.27),
  });

  // Tinted QR Gate Zone
  page.drawRectangle({
    x: cardX,
    y: footerTop,
    width: cardW,
    height: tearY - footerTop,
    color: theme.softTint,
  });

  // Horizontal Perforation Tear Line
  for (let px = cardX + 12; px < cardRight - 10; px += 8) {
    page.drawLine({
      start: { x: px, y: tearY },
      end: { x: Math.min(px + 4, cardRight - 10), y: tearY },
      thickness: 0.9,
      color: rgb(0.76, 0.74, 0.86),
    });
  }

  // QR Zone Content
  const scanHeading = 'SHOW THIS QR CODE AT THE ENTRY GATE';
  const scanHeadingW = fontBold.widthOfTextAtSize(scanHeading, 7.6);
  page.drawText(scanHeading, {
    x: centerX - scanHeadingW / 2,
    y: tearY - (hospitality || hasStandaloneNameRow ? 17 : 22),
    size: 7.6,
    font: fontBold,
    color: rgb(0.24, 0.18, 0.45),
  });

  const qrSize = hospitality ? (hasGuestRow ? 136 : 144) : hasStandaloneNameRow ? 146 : 152;
  const qrPad = hospitality || hasStandaloneNameRow ? 7 : 8;
  const qrBoxW = qrSize + qrPad * 2;
  const qrBoxH = qrSize + qrPad * 2;
  const qrBoxX = centerX - qrBoxW / 2;
  const qrBoxY = hospitality ? (hasGuestRow ? 94 : 96) : hasStandaloneNameRow ? 96 : 98;

  page.drawRectangle({
    x: qrBoxX,
    y: qrBoxY,
    width: qrBoxW,
    height: qrBoxH,
    color: rgb(1, 1, 1),
    borderColor: rgb(0.84, 0.82, 0.92),
    borderWidth: 0.85,
  });

  drawVectorQrCode(page, rawToken, {
    x: qrBoxX + qrPad,
    y: qrBoxY + qrPad,
    size: qrSize,
    quietModules: 2,
    darkColor: rgb(0.06, 0.09, 0.16),
    errorCorrectionLevel: 'H',
  });

  drawQrViewfinderBrackets(page, qrBoxX, qrBoxY, qrBoxW, qrBoxH, theme.bracket, 11, 1.8);

  const uniqueTicketNo = toPdfSafeText(ticket.ticketId || '').slice(0, 38);
  if (uniqueTicketNo) {
    const tIdSize = hospitality ? 8 : 8.6;
    const tIdW = fontMono.widthOfTextAtSize(uniqueTicketNo, tIdSize);
    page.drawText(uniqueTicketNo, {
      x: centerX - tIdW / 2,
      y: hospitality ? 78.5 : 80,
      size: tIdSize,
      font: fontMono,
      color: rgb(0.18, 0.12, 0.42),
    });
  }

  const subCaption = `${stubCode}  |  NO RE-ENTRY AFTER SCAN`;
  const subCaptionW = fontBold.widthOfTextAtSize(subCaption, 7.1);
  page.drawText(subCaption, {
    x: centerX - subCaptionW / 2,
    y: 65,
    size: 7.1,
    font: fontBold,
    color: rgb(0.4, 0.42, 0.52),
  });

  // Full Astra Technology Horizon Footer with contact@astratech.com.np
  drawCenteredAstraFooter({
    page,
    cardX,
    cardY,
    cardW,
    footerH,
    fontBold,
    fontRegular,
    astraLogoImg,
    logoSize: 18,
    titleSize: 7.4,
    detailSize: 6.7,
  });

  // Stroke clean card outer border BEFORE die-cut notches so notches cleanly punch through
  page.drawRectangle({
    x: cardX,
    y: cardY,
    width: cardW,
    height: cardH,
    borderColor: rgb(0.81, 0.79, 0.9),
    borderWidth: 1,
  });

  // Die-Cut Circular Perforation Notches on Left & Right of Tear Seam
  page.drawCircle({
    x: cardX,
    y: tearY,
    size: 7.5,
    color: outerBg,
    borderColor: rgb(0.81, 0.79, 0.9),
    borderWidth: 0.9,
  });
  page.drawCircle({
    x: cardRight,
    y: tearY,
    size: 7.5,
    color: outerBg,
    borderColor: rgb(0.81, 0.79, 0.9),
    borderWidth: 0.9,
  });
  page.drawRectangle({ x: 0, y: tearY - 10, width: cardX - 0.5, height: 20, color: outerBg });
  page.drawRectangle({ x: cardRight + 0.5, y: tearY - 10, width: width - cardRight, height: 20, color: outerBg });
}

/**
 * Option 4: A6 VIP / Crew Lanyard Hanging Badge (298 x 420 pt).
 * Built for PVC lanyard pouches and physical hanging credentials with top punch-slot guide,
 * bold tier header, Atif Aslam stage hero band, no guest name block, crisp vector QR code,
 * and full Astra Technology Horizon footer with contact@astratech.com.np.
 */
function appendLanyardBadgePage(params: {
  pdfDoc: PDFDocument;
  ticket: TicketDocument;
  rawToken: string;
  fontRegular: PDFFont;
  fontBold: PDFFont;
  fontMono: PDFFont;
  fontSerif: PDFFont;
  jayLogoImg: PDFImage | null;
  astraLogoImg: PDFImage | null;
  atifPortraitImg: PDFImage | null;
  whiteBackground?: boolean;
}): void {
  const {
    pdfDoc,
    ticket,
    rawToken,
    fontRegular,
    fontBold,
    fontMono,
    fontSerif,
    jayLogoImg,
    astraLogoImg,
    atifPortraitImg,
    whiteBackground,
  } = params;

  const width = 298;
  const height = 420;
  const page = pdfDoc.addPage([width, height]);
  const centerX = width / 2;

  const catUpper = getDisplayCategory(ticket);
  const tableNo = getTableNumber(ticket);
  const guestNameText = getCustomGuestName(ticket);
  const hospitality = resolveHospitalityCopy(ticket);
  const hasGuestRow = Boolean(hospitality && guestNameText);
  const hasStandaloneNameRow = !hospitality && Boolean(guestNameText);
  const theme = getCategoryTheme(catUpper);
  const seqNum = ticket.categorySequence ?? ticket.guestNumber ?? 1;
  const paddedSeq = String(seqNum).padStart(4, '0');
  const isAtif = isAtifAslamEvent(ticket);

  const outerBg = whiteBackground ? rgb(1, 1, 1) : rgb(0.935, 0.935, 0.965);
  const heroBg = rgb(0.012, 0.035, 0.09); // #030917 midnight stage
  const gold = rgb(0.95, 0.74, 0.22);

  // Outer mat
  page.drawRectangle({ x: 0, y: 0, width, height, color: outerBg });

  const cardX = 10;
  const cardY = 10;
  const cardW = width - 20; // 278
  const cardH = height - 20; // 400
  const cardTop = cardY + cardH; // 410

  // Soft shadow
  page.drawRectangle({
    x: cardX + 2,
    y: cardY - 2,
    width: cardW,
    height: cardH,
    color: rgb(0.83, 0.82, 0.89),
  });

  // Base white card
  page.drawRectangle({
    x: cardX,
    y: cardY,
    width: cardW,
    height: cardH,
    color: rgb(1, 1, 1),
  });

  const footerH = 36;
  const footerTop = cardY + footerH; // 46
  const topBandH = 64;
  const topBandY = cardTop - topBandH; // 346
  const heroH = 116;
  const heroTop = topBandY - 3; // 343
  const heroY = heroTop - heroH; // 227

  // Top Lanyard Tier Header Band
  page.drawRectangle({
    x: cardX,
    y: topBandY,
    width: cardW,
    height: topBandH,
    color: theme.pillBg,
  });
  page.drawRectangle({
    x: cardX,
    y: heroTop,
    width: cardW,
    height: 3,
    color: theme.stripe,
  });

  // Lanyard Punch-Slot Cut Guide (pill cutout centered near top)
  const slotW = 42;
  const slotH = 8;
  const slotR = slotH / 2;
  const slotY = cardTop - 16;
  page.drawCircle({
    x: centerX - slotW / 2 + slotR,
    y: slotY + slotR,
    size: slotR,
    color: outerBg,
    borderColor: rgb(0.25, 0.25, 0.35),
    borderWidth: 0.7,
  });
  page.drawCircle({
    x: centerX + slotW / 2 - slotR,
    y: slotY + slotR,
    size: slotR,
    color: outerBg,
    borderColor: rgb(0.25, 0.25, 0.35),
    borderWidth: 0.7,
  });
  page.drawRectangle({
    x: centerX - slotW / 2 + slotR,
    y: slotY,
    width: slotW - slotH,
    height: slotH,
    color: outerBg,
  });
  page.drawLine({
    start: { x: centerX - slotW / 2 + slotR, y: slotY + slotH },
    end: { x: centerX + slotW / 2 - slotR, y: slotY + slotH },
    thickness: 0.7,
    color: rgb(0.25, 0.25, 0.35),
  });
  page.drawLine({
    start: { x: centerX - slotW / 2 + slotR, y: slotY },
    end: { x: centerX + slotW / 2 - slotR, y: slotY },
    thickness: 0.7,
    color: rgb(0.25, 0.25, 0.35),
  });

  // Centered Bold Category Tier Label
  const catLabel = catUpper.slice(0, 22);
  const tierFontSize = catLabel.length > 15 ? 11.4 : 13.5;
  const catTextW = fontBold.widthOfTextAtSize(catLabel, tierFontSize);
  page.drawText(catLabel, {
    x: centerX - catTextW / 2,
    y: topBandY + 23.5,
    size: tierFontSize,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  const passMeta = tableNo
    ? `TABLE ${tableNo}  |  PASS #${paddedSeq}  |  ADMIT ONE`
    : `PASS #${paddedSeq}  |  ADMIT ONE  |  SINGLE ENTRY`;
  const passMetaW = fontMono.widthOfTextAtSize(passMeta, 7.2);
  page.drawText(passMeta, {
    x: centerX - passMetaW / 2,
    y: topBandY + 9,
    size: 7.2,
    font: fontMono,
    color: rgb(0.96, 0.96, 0.99),
  });

  // Dark Stage Hero Band with Atif Portrait
  page.drawRectangle({
    x: cardX,
    y: heroY,
    width: cardW,
    height: heroH,
    color: heroBg,
  });

  const showPortrait = isAtif && Boolean(atifPortraitImg);
  let heroTextX = cardX + 14;
  if (showPortrait && atifPortraitImg) {
    // Exact 3:4 portrait aspect ratio (87 x 116)
    const portraitW = 87;
    page.drawImage(atifPortraitImg, {
      x: cardX,
      y: heroY,
      width: portraitW,
      height: heroH,
    });
    drawRightFadeOverlay(page, cardX + portraitW - 22, heroY, 23, heroH, heroBg, 16);
    heroTextX = cardX + portraitW + 6;
  }

  // Gold divider under hero band
  page.drawRectangle({
    x: cardX,
    y: heroY - 2.2,
    width: cardW,
    height: 2.2,
    color: gold,
  });

  if (jayLogoImg) {
    const logoH = 18;
    const scale = logoH / jayLogoImg.height;
    const logoW = Math.min(46, jayLogoImg.width * scale);
    page.drawImage(jayLogoImg, {
      x: heroTextX,
      y: heroTop - 27,
      width: logoW,
      height: logoH,
    });
  }

  const dateParts = splitDateDisplay(ticket.eventDateDisplay);
  const venueParts = splitVenueParts(ticket.venue);

  if (isAtif) {
    page.drawText('SUBAH AYE NA TOUR', {
      x: heroTextX,
      y: heroTop - 42,
      size: 6.4,
      font: fontBold,
      color: rgb(0.97, 0.8, 0.36),
    });
    page.drawText('ATIF ASLAM', {
      x: heroTextX,
      y: heroTop - 60,
      size: 15,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
    page.drawText('LIVE IN NEPAL', {
      x: heroTextX,
      y: heroTop - 73,
      size: 8.8,
      font: fontBold,
      color: rgb(0.82, 0.86, 1),
    });
  } else {
    const titleParts = splitEventTitle(ticket.eventName);
    page.drawText('OFFICIAL EVENT PASS', {
      x: heroTextX,
      y: heroTop - 42,
      size: 6.4,
      font: fontBold,
      color: rgb(0.97, 0.8, 0.36),
    });
    page.drawText(titleParts.headline.slice(0, 26), {
      x: heroTextX,
      y: heroTop - 60,
      size: titleParts.headline.length > 18 ? 11 : 13,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
    if (titleParts.subtitle) {
      page.drawText(titleParts.subtitle.slice(0, 30), {
        x: heroTextX,
        y: heroTop - 73,
        size: 7.8,
        font: fontBold,
        color: rgb(0.82, 0.86, 1),
      });
    }
  }

  const rawDateTimeLine = toPdfSafeText(
    `${dateParts.primary} | ${ticket.eventTime || '6:00 PM'}`
  );
  const maxHeroDateW = cardX + cardW - 10 - heroTextX;
  const dateFontSize =
    fontBold.widthOfTextAtSize(rawDateTimeLine, 7.1) <= maxHeroDateW ? 7.1 : 6.4;
  page.drawText(rawDateTimeLine.slice(0, 42), {
    x: heroTextX,
    y: heroY + 23,
    size: dateFontSize,
    font: fontBold,
    color: rgb(0.95, 0.96, 1),
  });
  page.drawText(
    toPdfSafeText(`${venueParts.primary}, ${venueParts.secondary}`).slice(0, 42),
    {
      x: heroTextX,
      y: heroY + 11.5,
      size: 6.8,
      font: fontRegular,
      color: rgb(0.75, 0.8, 0.93),
    }
  );

  // Tinted QR Gate Zone (y = 46..224.8)
  page.drawRectangle({
    x: cardX,
    y: footerTop,
    width: cardW,
    height: heroY - 2.2 - footerTop,
    color: theme.softTint,
  });

  if (hospitality) {
    // Compact "Thank You for Purchasing" plaque replaces the scan header on hospitality tiers
    const plaqueH = hasGuestRow ? 36 : 27;
    drawHospitalityPlaque({
      page,
      x: cardX + 10,
      y: heroY - 4.5 - plaqueH,
      width: cardW - 20,
      height: plaqueH,
      copy: hospitality,
      stripe: theme.stripe,
      guestName: hasGuestRow ? guestNameText : '',
      fontBold,
      fontSerif,
      scale: 0.78,
    });
  } else if (hasStandaloneNameRow) {
    const rolePrefix = catUpper.includes('CREATOR') ? 'CREATOR:' : 'GUEST:';
    const boxW = cardW - 24;
    const boxX = cardX + 12;
    const boxY = heroY - 26;
    const prefixW = fontBold.widthOfTextAtSize(rolePrefix, 6.4);
    let nSize = 8.6;
    while (
      nSize > 6 &&
      fontBold.widthOfTextAtSize(guestNameText, nSize) > boxW - prefixW - 18
    ) {
      nSize -= 0.2;
    }
    const nW = fontBold.widthOfTextAtSize(guestNameText, nSize);
    const startX = centerX - (prefixW + 4 + nW) / 2;
    page.drawRectangle({
      x: boxX,
      y: boxY,
      width: boxW,
      height: 19,
      color: rgb(1, 1, 1),
      borderColor: theme.stripe,
      borderWidth: 0.75,
    });
    page.drawText(rolePrefix, {
      x: startX,
      y: boxY + 6.4,
      size: 6.4,
      font: fontBold,
      color: theme.pillBg,
    });
    page.drawText(guestNameText, {
      x: startX + prefixW + 4,
      y: boxY + 5.8,
      size: nSize,
      font: fontBold,
      color: rgb(0.08, 0.1, 0.18),
    });
  } else {
    const scanHeader = 'SCAN AT ENTRY GATE';
    const scanHeaderW = fontBold.widthOfTextAtSize(scanHeader, 7.2);
    page.drawText(scanHeader, {
      x: centerX - scanHeaderW / 2,
      y: heroY - 16,
      size: 7.2,
      font: fontBold,
      color: rgb(0.24, 0.18, 0.45),
    });
  }

  const qrSize = hospitality
    ? hasGuestRow
      ? 96
      : 104
    : hasStandaloneNameRow
    ? 104
    : 114;
  const qrPad = 6;
  const qrBoxW = qrSize + qrPad * 2;
  const qrBoxH = qrSize + qrPad * 2;
  const qrBoxX = centerX - qrBoxW / 2;
  const qrBoxY = hospitality || hasStandaloneNameRow ? 74 : 78;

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

  drawQrViewfinderBrackets(page, qrBoxX, qrBoxY, qrBoxW, qrBoxH, theme.bracket, 9, 1.6);

  const uniqueTicketNo = toPdfSafeText(ticket.ticketId || '').slice(0, 34);
  if (uniqueTicketNo) {
    const tIdW = fontMono.widthOfTextAtSize(uniqueTicketNo, 7.6);
    page.drawText(uniqueTicketNo, {
      x: centerX - tIdW / 2,
      y: hospitality ? 63 : 64.5,
      size: 7.6,
      font: fontMono,
      color: rgb(0.18, 0.12, 0.42),
    });
  }

  const ruleText = 'Single Entry Only  |  Locks automatically on first scan';
  const ruleTextW = fontBold.widthOfTextAtSize(ruleText, 6.5);
  page.drawText(ruleText, {
    x: centerX - ruleTextW / 2,
    y: 53,
    size: 6.5,
    font: fontBold,
    color: rgb(0.04, 0.44, 0.27),
  });

  // Full Astra Technology Horizon Footer with contact@astratech.com.np
  drawCenteredAstraFooter({
    page,
    cardX,
    cardY,
    cardW,
    footerH,
    fontBold,
    fontRegular,
    astraLogoImg,
    logoSize: 15,
    titleSize: 6.6,
    detailSize: 5.9,
  });

  // Clean outer card border
  page.drawRectangle({
    x: cardX,
    y: cardY,
    width: cardW,
    height: cardH,
    borderColor: rgb(0.81, 0.79, 0.9),
    borderWidth: 1,
  });
}

export type TicketPdfLayout = 'auto' | 'a4_4up' | 'single';

function drawA4QuarterCutGuides(
  page: PDFPage,
  pageWidth: number,
  pageHeight: number
): void {
  const guideColor = rgb(0.84, 0.85, 0.89);
  const midX = pageWidth / 2;
  const midY = pageHeight / 2;

  for (let y = 16; y < pageHeight - 16; y += 10) {
    page.drawLine({
      start: { x: midX, y },
      end: { x: midX, y: Math.min(y + 4, pageHeight - 16) },
      thickness: 0.6,
      color: guideColor,
    });
  }

  for (let x = 16; x < pageWidth - 16; x += 10) {
    page.drawLine({
      start: { x, y: midY },
      end: { x: Math.min(x + 4, pageWidth - 16), y: midY },
      thickness: 0.6,
      color: guideColor,
    });
  }
}

/**
 * Generates a PDF containing individual vector-QR passes for each ticket.
 * When more than 1 ticket is generated (`layout = 'auto'`), arranges 4 passes
 * per A4 portrait page (2x2 grid) for printing; a single ticket keeps its compact card size.
 */
export async function generateConcertBookingPdf(
  tickets: TicketDocument[],
  issuedWithTokens?: IssuedTicketWithToken[],
  options?: {
    assetBaseUrl?: string;
    design?: TicketPdfDesign;
    layout?: TicketPdfLayout;
  }
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const first = tickets[0];
  const design: TicketPdfDesign = options?.design ?? 'mobile_pass';
  const layoutMode: TicketPdfLayout = options?.layout ?? 'auto';
  const useA4FourUp =
    layoutMode === 'a4_4up' || (layoutMode === 'auto' && tickets.length > 1);
  const designTitle = design === 'lanyard_badge' ? 'Lanyard Passes' : 'E-Tickets';

  pdfDoc.setTitle(
    `JAY MEDIA ${designTitle} - ${toPdfSafeText(first?.bookingId || 'Booking')}`
  );
  pdfDoc.setAuthor('JAY MEDIA Management Pvt. Ltd.');
  pdfDoc.setSubject(toPdfSafeText(first?.eventName || 'Event Pass'));

  const tokenByTicketId = new Map<string, string>();
  if (issuedWithTokens) {
    for (const item of issuedWithTokens) {
      tokenByTicketId.set(item.ticket.ticketId, item.rawToken);
    }
  }

  const needsAtifPortrait = tickets.some((t) => isAtifAslamEvent(t));

  if (!useA4FourUp) {
    const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    const fontMono = await pdfDoc.embedFont(StandardFonts.CourierBold);
    const fontSerif = await pdfDoc.embedFont(StandardFonts.TimesRomanBoldItalic);

    const { jayLogoImg, astraLogoImg, atifPortraitImg } = await loadBrandAssets(
      pdfDoc,
      {
        assetBaseUrl: options?.assetBaseUrl,
        includeAtifPortrait: needsAtifPortrait,
      }
    );

    for (const ticket of tickets) {
      const rawToken = resolveRawTokenForTicket(
        ticket,
        tokenByTicketId.get(ticket.ticketId)
      );
      const pageArgs = {
        pdfDoc,
        ticket,
        rawToken,
        fontRegular,
        fontBold,
        fontMono,
        fontSerif,
        jayLogoImg,
        astraLogoImg,
        atifPortraitImg,
      };

      if (design === 'lanyard_badge') {
        appendLanyardBadgePage(pageArgs);
      } else {
        appendMobilePassPage(pageArgs);
      }
    }

    return pdfDoc.save();
  }

  // Multi-ticket A4 2x2 print sheet (4 passes per A4 portrait page)
  const srcDoc = await PDFDocument.create();
  const fontRegular = await srcDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await srcDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await srcDoc.embedFont(StandardFonts.CourierBold);
  const fontSerif = await srcDoc.embedFont(StandardFonts.TimesRomanBoldItalic);

  const { jayLogoImg, astraLogoImg, atifPortraitImg } = await loadBrandAssets(
    srcDoc,
    {
      assetBaseUrl: options?.assetBaseUrl,
      includeAtifPortrait: needsAtifPortrait,
    }
  );

  for (const ticket of tickets) {
    const rawToken = resolveRawTokenForTicket(
      ticket,
      tokenByTicketId.get(ticket.ticketId)
    );
    const pageArgs = {
      pdfDoc: srcDoc,
      ticket,
      rawToken,
      fontRegular,
      fontBold,
      fontMono,
      fontSerif,
      jayLogoImg,
      astraLogoImg,
      atifPortraitImg,
      whiteBackground: true,
    };

    if (design === 'lanyard_badge') {
      appendLanyardBadgePage(pageArgs);
    } else {
      appendMobilePassPage(pageArgs);
    }
  }

  const cropBox =
    design === 'lanyard_badge'
      ? { left: 9, bottom: 7, right: 291, top: 411 }
      : { left: 13, bottom: 11, right: 349, top: 607 };

  await srcDoc.flush();
  const srcPages = srcDoc.getPages();
  const embeddedCards = await pdfDoc.embedPages(
    srcPages,
    srcPages.map(() => cropBox)
  );

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const cols = 2;
  const rows = 2;
  const perPage = cols * rows;
  const marginX = 20;
  const marginY = 18;
  const gapX = 14;
  const gapY = 14;
  const cellW = (pageWidth - marginX * 2 - gapX) / cols;
  const cellH = (pageHeight - marginY * 2 - gapY) / rows;

  for (let startIdx = 0; startIdx < embeddedCards.length; startIdx += perPage) {
    const a4Page = pdfDoc.addPage([pageWidth, pageHeight]);
    a4Page.drawRectangle({
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
      color: rgb(1, 1, 1),
    });
    drawA4QuarterCutGuides(a4Page, pageWidth, pageHeight);

    const slice = embeddedCards.slice(startIdx, startIdx + perPage);
    for (let slotIdx = 0; slotIdx < slice.length; slotIdx += 1) {
      const card = slice[slotIdx];
      const col = slotIdx % cols;
      const row = Math.floor(slotIdx / cols);
      const cellX = marginX + col * (cellW + gapX);
      const cellBottom = pageHeight - marginY - (row + 1) * cellH - row * gapY;

      const scale = Math.min(cellW / card.width, cellH / card.height);
      const drawW = card.width * scale;
      const drawH = card.height * scale;
      const drawX = cellX + (cellW - drawW) / 2;
      const drawY = cellBottom + (cellH - drawH) / 2;

      a4Page.drawPage(card, {
        x: drawX,
        y: drawY,
        xScale: scale,
        yScale: scale,
      });
    }
  }

  return pdfDoc.save();
}

export async function generateConcertTicketPdf(
  ticket: TicketDocument,
  rawToken?: string,
  options?: { assetBaseUrl?: string; design?: TicketPdfDesign }
): Promise<Uint8Array> {
  return generateConcertBookingPdf(
    [ticket],
    rawToken ? [{ ticket, rawToken }] : undefined,
    options
  );
}

/**
 * Generates an A4 2x3 (6-per-page) print-ready cutting sheet PDF with Atif Aslam's
 * stage portrait (for Atif events), category headers, event/venue metadata, high-contrast
 * vector QR codes, subtle crop guides, and full Astra Technology Horizon footer.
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
    `JAY MEDIA A4 Print Sheet - ${toPdfSafeText(tickets[0].eventName || 'Event')}`
  );
  pdfDoc.setAuthor('JAY MEDIA Management Pvt. Ltd.');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const needsAtifPortrait = tickets.some((t) => isAtifAslamEvent(t));
  const { jayLogoImg, astraLogoImg, atifPortraitImg } = await loadBrandAssets(
    pdfDoc,
    {
      assetBaseUrl: options?.assetBaseUrl,
      includeAtifPortrait: needsAtifPortrait,
    }
  );

  const tokenByTicketId = new Map<string, string>();
  if (issuedWithTokens) {
    for (const item of issuedWithTokens) {
      tokenByTicketId.set(item.ticket.ticketId, item.rawToken);
    }
  }

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const cols = 2;
  const rows = 3;
  const perPage = cols * rows;
  const marginX = 18;
  const marginY = 18;
  const gapX = 12;
  const gapY = 12;
  const cellW = (pageWidth - marginX * 2 - gapX * (cols - 1)) / cols; // ~273.64
  const cellH = (pageHeight - marginY * 2 - gapY * (rows - 1)) / rows; // ~260.63

  const heroBg = rgb(0.012, 0.035, 0.09); // #030917
  const gold = rgb(0.95, 0.74, 0.22);

  for (let startIdx = 0; startIdx < tickets.length; startIdx += perPage) {
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    const pageTickets = tickets.slice(startIdx, startIdx + perPage);

    // Subtle dashed cutting guides in the center gutters for easy print-shop trimming
    const midX = pageWidth / 2;
    for (let cy = marginY; cy < pageHeight - marginY; cy += 10) {
      page.drawLine({
        start: { x: midX, y: cy },
        end: { x: midX, y: Math.min(cy + 4.5, pageHeight - marginY) },
        thickness: 0.45,
        color: rgb(0.78, 0.79, 0.85),
      });
    }
    for (let r = 1; r < rows; r += 1) {
      const cutY = pageHeight - marginY - r * cellH - (r - 0.5) * gapY;
      for (let cx = marginX; cx < pageWidth - marginX; cx += 10) {
        page.drawLine({
          start: { x: cx, y: cutY },
          end: { x: Math.min(cx + 4.5, pageWidth - marginX), y: cutY },
          thickness: 0.45,
          color: rgb(0.78, 0.79, 0.85),
        });
      }
    }

    for (let cellIdx = 0; cellIdx < pageTickets.length; cellIdx += 1) {
      const ticket = pageTickets[cellIdx];
      const col = cellIdx % cols;
      const row = Math.floor(cellIdx / cols);
      const cellX = marginX + col * (cellW + gapX);
      const cellTop = pageHeight - marginY - row * (cellH + gapY);
      const cellY = cellTop - cellH;

      const catUpper = toPdfSafeText(
        ticket.ticketCategory || 'GENERAL'
      ).toUpperCase();
      const theme = getCategoryTheme(catUpper);
      const seqNum = ticket.categorySequence ?? ticket.guestNumber ?? 1;
      const paddedSeq = String(seqNum).padStart(4, '0');
      const isAtif = isAtifAslamEvent(ticket);

      // Card container background
      page.drawRectangle({
        x: cellX,
        y: cellY,
        width: cellW,
        height: cellH,
        color: rgb(1, 1, 1),
      });

      const topBandH = 22;
      const topBandY = cellTop - topBandH;
      const heroTop = topBandY - 2;
      const heroH = 88;
      const heroY = heroTop - heroH;
      const bodyTop = heroY - 2;
      const footerH = 27;
      const bodyY = cellY + footerH;
      const bodyH = bodyTop - bodyY; // ~119.63

      // 1. Top Category Header Band
      page.drawRectangle({
        x: cellX,
        y: topBandY,
        width: cellW,
        height: topBandH,
        color: theme.pillBg,
      });
      page.drawRectangle({
        x: cellX,
        y: heroTop,
        width: cellW,
        height: 2,
        color: theme.stripe,
      });

      const displayCat = getDisplayCategory(ticket);
      const tableNum = getTableNumber(ticket);
      const catLabel = displayCat.slice(0, 18);
      page.drawText(catLabel, {
        x: cellX + 9,
        y: topBandY + 7.5,
        size: 8.8,
        font: fontBold,
        color: rgb(1, 1, 1),
      });

      const seqBadge = tableNum
        ? `TABLE ${tableNum}  |  #${paddedSeq}`
        : `#${paddedSeq}  |  ADMIT ONE`;
      const seqW = fontMono.widthOfTextAtSize(seqBadge, 7.1);
      page.drawText(seqBadge, {
        x: cellX + cellW - seqW - 9,
        y: topBandY + 8,
        size: 7.1,
        font: fontMono,
        color: rgb(0.96, 0.96, 0.99),
      });

      // 2. Dark Stage Hero Band with Atif Aslam Portrait (exact 3:4 ratio: 66 x 88)
      page.drawRectangle({
        x: cellX,
        y: heroY,
        width: cellW,
        height: heroH,
        color: heroBg,
      });

      const showPortrait = isAtif && Boolean(atifPortraitImg);
      let heroTextX = cellX + 11;
      if (showPortrait && atifPortraitImg) {
        const portraitW = 66;
        page.drawImage(atifPortraitImg, {
          x: cellX,
          y: heroY,
          width: portraitW,
          height: heroH,
        });
        drawRightFadeOverlay(
          page,
          cellX + portraitW - 18,
          heroY,
          19,
          heroH,
          heroBg,
          16
        );
        heroTextX = cellX + portraitW + 6;
      }

      // Metallic gold divider under hero
      page.drawRectangle({
        x: cellX,
        y: bodyTop,
        width: cellW,
        height: 2,
        color: gold,
      });

      if (jayLogoImg) {
        const logoH = 15;
        const scale = logoH / jayLogoImg.height;
        const logoW = Math.min(38, jayLogoImg.width * scale);
        page.drawImage(jayLogoImg, {
          x: heroTextX,
          y: heroTop - 21,
          width: logoW,
          height: logoH,
        });
      }

      if (isAtif) {
        page.drawText('SUBAH AYE NA TOUR', {
          x: heroTextX,
          y: heroTop - 33.5,
          size: 6,
          font: fontBold,
          color: rgb(0.97, 0.8, 0.36),
        });
        page.drawText('ATIF ASLAM', {
          x: heroTextX,
          y: heroTop - 49.5,
          size: 13.8,
          font: fontBold,
          color: rgb(1, 1, 1),
        });
        page.drawText('LIVE IN NEPAL', {
          x: heroTextX,
          y: heroTop - 61.5,
          size: 8.3,
          font: fontBold,
          color: rgb(0.82, 0.86, 1),
        });
        page.drawText('Eastern Echoes  |  Official Gate Credential', {
          x: heroTextX,
          y: heroY + 10,
          size: 6.4,
          font: fontRegular,
          color: rgb(0.72, 0.77, 0.91),
        });
      } else {
        const titleParts = splitEventTitle(ticket.eventName);
        page.drawText('OFFICIAL EVENT PASS', {
          x: heroTextX,
          y: heroTop - 33.5,
          size: 6,
          font: fontBold,
          color: rgb(0.97, 0.8, 0.36),
        });
        page.drawText(titleParts.headline.slice(0, 28), {
          x: heroTextX,
          y: heroTop - 49.5,
          size: titleParts.headline.length > 20 ? 10.5 : 12.2,
          font: fontBold,
          color: rgb(1, 1, 1),
        });
        if (titleParts.subtitle) {
          page.drawText(titleParts.subtitle.slice(0, 32), {
            x: heroTextX,
            y: heroTop - 61.5,
            size: 7.4,
            font: fontBold,
            color: rgb(0.82, 0.86, 1),
          });
        }
        page.drawText('JAY MEDIA MANAGEMENT PVT. LTD.', {
          x: heroTextX,
          y: heroY + 10,
          size: 6.4,
          font: fontRegular,
          color: rgb(0.72, 0.77, 0.91),
        });
      }

      // 3. Body Split: Event Details (Left) | Vector QR Stub (Right)
      const stubW = 118;
      const stubX = cellX + cellW - stubW;
      const stubCenterX = stubX + stubW / 2;

      page.drawRectangle({
        x: stubX,
        y: bodyY,
        width: stubW,
        height: bodyH,
        color: theme.softTint,
      });

      // Vertical perforated seam inside card
      for (let py = bodyY + 5; py < bodyTop - 4; py += 6) {
        page.drawLine({
          start: { x: stubX, y: py },
          end: { x: stubX, y: Math.min(py + 3, bodyTop - 4) },
          thickness: 0.7,
          color: rgb(0.78, 0.76, 0.87),
        });
      }

      // Left Details Stack (no guest name)
      const leftX = cellX + 10;
      const leftRight = stubX - 9;
      const dateParts = splitDateDisplay(ticket.eventDateDisplay);
      const venueParts = splitVenueParts(ticket.venue);

      page.drawText('DATE & SHOW TIME', {
        x: leftX,
        y: bodyTop - 14,
        size: 5.9,
        font: fontBold,
        color: rgb(0.46, 0.44, 0.56),
      });
      page.drawText(dateParts.primary.slice(0, 22), {
        x: leftX,
        y: bodyTop - 25,
        size: 8.2,
        font: fontBold,
        color: rgb(0.09, 0.1, 0.18),
      });
      page.drawText(
        toPdfSafeText(
          `${ticket.eventTime || '6:00 PM Onwards'}${dateParts.secondary ? ` ${dateParts.secondary}` : ''}`
        ).slice(0, 26),
        {
          x: leftX,
          y: bodyTop - 34.5,
          size: 6.5,
          font: fontRegular,
          color: rgb(0.38, 0.4, 0.49),
        }
      );

      page.drawLine({
        start: { x: leftX, y: bodyTop - 42 },
        end: { x: leftRight, y: bodyTop - 42 },
        thickness: 0.5,
        color: rgb(0.89, 0.88, 0.94),
      });

      page.drawText('VENUE', {
        x: leftX,
        y: bodyTop - 52,
        size: 5.9,
        font: fontBold,
        color: rgb(0.46, 0.44, 0.56),
      });
      page.drawText(venueParts.primary.slice(0, 22), {
        x: leftX,
        y: bodyTop - 63,
        size: 8.2,
        font: fontBold,
        color: rgb(0.09, 0.1, 0.18),
      });
      page.drawText(venueParts.secondary.slice(0, 24), {
        x: leftX,
        y: bodyTop - 72.5,
        size: 6.5,
        font: fontRegular,
        color: rgb(0.38, 0.4, 0.49),
      });

      page.drawLine({
        start: { x: leftX, y: bodyTop - 80 },
        end: { x: leftRight, y: bodyTop - 80 },
        thickness: 0.5,
        color: rgb(0.89, 0.88, 0.94),
      });

      const gridGuest = getCustomGuestName(ticket);
      const gridPrefix = (ticket.ticketCategory || '')
        .toUpperCase()
        .includes('CREATOR')
        ? 'Creator'
        : 'Guest';
      page.drawCircle({
        x: leftX + 2.5,
        y: bodyTop - 90,
        size: 2.2,
        color: rgb(0.05, 0.6, 0.36),
      });
      page.drawText('Single Entry Only', {
        x: leftX + 8,
        y: bodyTop - 92.2,
        size: 6.8,
        font: fontBold,
        color: rgb(0.04, 0.44, 0.27),
      });
      page.drawText(
        gridGuest
          ? `${gridPrefix}: ${gridGuest}`.slice(0, 26)
          : 'Locks automatically on first scan',
        {
          x: leftX,
          y: bodyTop - 101.5,
          size: 5.9,
          font: gridGuest ? fontBold : fontRegular,
          color: gridGuest ? rgb(0.14, 0.16, 0.26) : rgb(0.4, 0.42, 0.52),
        }
      );

      const gridTicketNo = toPdfSafeText(ticket.ticketId || '').slice(0, 28);
      if (gridTicketNo) {
        page.drawText(gridTicketNo, {
          x: leftX,
          y: bodyY + 6,
          size: 6.2,
          font: fontMono,
          color: rgb(0.22, 0.16, 0.46),
        });
      }

      // Right High-Contrast Vector QR Frame
      const scanLbl = 'SCAN AT ENTRY GATE';
      const scanLblW = fontBold.widthOfTextAtSize(scanLbl, 5.9);
      page.drawText(scanLbl, {
        x: stubCenterX - scanLblW / 2,
        y: bodyTop - 12,
        size: 5.9,
        font: fontBold,
        color: rgb(0.24, 0.18, 0.45),
      });

      const rawToken = resolveRawTokenForTicket(
        ticket,
        tokenByTicketId.get(ticket.ticketId)
      );
      const qrSize = 86;
      const qrPad = 4.5;
      const qrBoxW = qrSize + qrPad * 2; // 95
      const qrBoxH = qrSize + qrPad * 2; // 95
      const qrBoxX = stubCenterX - qrBoxW / 2;
      const qrBoxY = bodyY + 9;

      page.drawRectangle({
        x: qrBoxX,
        y: qrBoxY,
        width: qrBoxW,
        height: qrBoxH,
        color: rgb(1, 1, 1),
        borderColor: rgb(0.84, 0.82, 0.92),
        borderWidth: 0.7,
      });

      drawVectorQrCode(page, rawToken, {
        x: qrBoxX + qrPad,
        y: qrBoxY + qrPad,
        size: qrSize,
        quietModules: 2,
        darkColor: rgb(0.06, 0.09, 0.16),
        errorCorrectionLevel: 'H',
      });

      drawQrViewfinderBrackets(
        page,
        qrBoxX,
        qrBoxY,
        qrBoxW,
        qrBoxH,
        theme.bracket,
        7.5,
        1.4
      );

      // 4. Full Astra Technology Horizon Footer with contact@astratech.com.np
      drawCenteredAstraFooter({
        page,
        cardX: cellX,
        cardY: cellY,
        cardW: cellW,
        footerH,
        fontBold,
        fontRegular,
        astraLogoImg,
        logoSize: 13.5,
        titleSize: 6.2,
        detailSize: 5.6,
      });

      // Outer card hairline border
      page.drawRectangle({
        x: cellX,
        y: cellY,
        width: cellW,
        height: cellH,
        borderColor: rgb(0.8, 0.79, 0.88),
        borderWidth: 0.8,
      });
    }
  }

  return pdfDoc.save();
}
