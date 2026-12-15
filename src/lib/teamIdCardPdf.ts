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
import { toPdfSafeText } from '@/lib/security/sanitize';
import { resolveRawTokenForTeamMember } from '@/lib/ticketing/teamAccessRepository';
import type { TeamAccessMemberDocument } from '@/lib/ticketing/types';

export type TeamIdCardLayout = 'auto' | 'single' | 'a4_4up';

const TRUSTED_REMOTE_IMAGE_HOSTS = new Set([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
]);

async function readLocalOrWorkerAsset(
  relativePublicPath: string,
  assetBaseUrl?: string
): Promise<Uint8Array | null> {
  const cleanRel = relativePublicPath.replace(/^\/+/, '');
  const publicRoot = path.resolve(process.cwd(), 'public');
  const resolvedLocal = path.resolve(publicRoot, cleanRel);

  // Enforce strict containment inside `public/` to prevent path traversal
  if (resolvedLocal.startsWith(publicRoot + path.sep)) {
    try {
      const bytes = await fs.readFile(resolvedLocal);
      return new Uint8Array(bytes);
    } catch {
      // Fallback to Cloudflare ASSETS or HTTP origin
    }
  }

  try {
    const cfMod = await import('@opennextjs/cloudflare');
    const ctx = await cfMod.getCloudflareContext({ async: true });
    const env = ctx?.env as
      | { ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> } }
      | undefined;
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      const res = await env.ASSETS.fetch(`https://assets.local/${cleanRel}`);
      if (res.ok) {
        return new Uint8Array(await res.arrayBuffer());
      }
    }
  } catch {
    // Not in Cloudflare Workers runtime
  }

  const base = (assetBaseUrl || process.env.NEXT_PUBLIC_SITE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (base && /^https?:\/\//i.test(base)) {
    try {
      const res = await fetch(`${base}/${cleanRel}`);
      if (res.ok) {
        return new Uint8Array(await res.arrayBuffer());
      }
    } catch {
      // Ignore fetch failure
    }
  }

  return null;
}

async function fetchMemberPhotoBytes(
  photoUrl: string,
  assetBaseUrl?: string
): Promise<Uint8Array | null> {
  const trimmed = (photoUrl || '').trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return readLocalOrWorkerAsset(trimmed, assetBaseUrl);
  }

  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'https:' &&
      TRUSTED_REMOTE_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const res = await fetch(parsed.toString(), {
          signal: controller.signal,
        });
        if (res.ok) {
          return new Uint8Array(await res.arrayBuffer());
        }
      } finally {
        clearTimeout(timer);
      }
    }
  } catch {
    // Fallback to monogram avatar
  }

  return null;
}

async function embedRasterImageSafe(
  pdfDoc: PDFDocument,
  bytes: Uint8Array | null
): Promise<PDFImage | null> {
  if (!bytes || bytes.length < 12) return null;

  // PNG signature: 89 50 4E 47
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    try {
      return await pdfDoc.embedPng(bytes);
    } catch {
      return null;
    }
  }

  // JPEG signature: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    try {
      return await pdfDoc.embedJpg(bytes);
    } catch {
      return null;
    }
  }

  return null;
}

function drawVectorQr(
  page: PDFPage,
  rawToken: string,
  x: number,
  y: number,
  size: number
): void {
  const quietModules = 2;
  const qr = QRCode.create(rawToken, { errorCorrectionLevel: 'H' });
  const moduleCount = qr.modules.size;
  const totalModules = moduleCount + quietModules * 2;
  const cell = size / totalModules;
  const darkColor = rgb(0.05, 0.08, 0.07);

  page.drawRectangle({
    x,
    y,
    width: size,
    height: size,
    color: rgb(1, 1, 1),
  });

  for (let row = 0; row < moduleCount; row += 1) {
    const drawY = y + size - (quietModules + row + 1) * cell;
    let col = 0;
    while (col < moduleCount) {
      if (!qr.modules.get(row, col)) {
        col += 1;
        continue;
      }
      let runEnd = col + 1;
      while (runEnd < moduleCount && qr.modules.get(row, runEnd)) {
        runEnd += 1;
      }
      page.drawRectangle({
        x: x + (quietModules + col) * cell,
        y: drawY,
        width: (runEnd - col) * cell + 0.08,
        height: cell + 0.08,
        color: darkColor,
      });
      col = runEnd;
    }
  }
}

function drawQrBrackets(
  page: PDFPage,
  x: number,
  y: number,
  w: number,
  h: number,
  color: RGB
): void {
  const arm = 9;
  const thickness = 1.6;
  page.drawLine({ start: { x, y: y + h }, end: { x: x + arm, y: y + h }, thickness, color });
  page.drawLine({ start: { x, y: y + h }, end: { x, y: y + h - arm }, thickness, color });
  page.drawLine({ start: { x: x + w - arm, y: y + h }, end: { x: x + w, y: y + h }, thickness, color });
  page.drawLine({ start: { x: x + w, y: y + h }, end: { x: x + w, y: y + h - arm }, thickness, color });
  page.drawLine({ start: { x, y }, end: { x: x + arm, y }, thickness, color });
  page.drawLine({ start: { x, y }, end: { x, y: y + arm }, thickness, color });
  page.drawLine({ start: { x: x + w - arm, y }, end: { x: x + w, y }, thickness, color });
  page.drawLine({ start: { x: x + w, y }, end: { x: x + w, y: y + arm }, thickness, color });
}

function getCategoryBadgeColors(category: string): {
  bg: RGB;
  border: RGB;
  text: RGB;
} {
  const upper = category.toUpperCase();
  if (upper.includes('VIP')) {
    return {
      bg: rgb(0.99, 0.95, 0.85),
      border: rgb(0.84, 0.65, 0.22),
      text: rgb(0.48, 0.33, 0.04),
    };
  }
  if (upper.includes('STAGE') && !upper.includes('BACKSTAGE')) {
    return {
      bg: rgb(0.9, 0.96, 0.93),
      border: rgb(0.02, 0.36, 0.24),
      text: rgb(0.01, 0.26, 0.17),
    };
  }
  if (upper.includes('BACKSTAGE')) {
    return {
      bg: rgb(0.92, 0.94, 0.99),
      border: rgb(0.24, 0.34, 0.68),
      text: rgb(0.14, 0.21, 0.48),
    };
  }
  if (upper.includes('TABLE') || upper.includes('LOUNGE')) {
    return {
      bg: rgb(0.91, 0.97, 0.97),
      border: rgb(0.08, 0.48, 0.5),
      text: rgb(0.05, 0.34, 0.36),
    };
  }
  return {
    bg: rgb(0.94, 0.95, 0.94),
    border: rgb(0.62, 0.67, 0.64),
    text: rgb(0.14, 0.2, 0.17),
  };
}

function extractInitials(fullName: string): string {
  const parts = toPdfSafeText(fullName, 'JM')
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'JM';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

function appendTeamIdCardPage(params: {
  pdfDoc: PDFDocument;
  member: TeamAccessMemberDocument;
  rawToken: string;
  memberPhotoImg: PDFImage | null;
  jayLogoImg: PDFImage | null;
  astraLogoImg: PDFImage | null;
  fontRegular: PDFFont;
  fontBold: PDFFont;
  fontMono: PDFFont;
  whiteBackground?: boolean;
}): void {
  const {
    pdfDoc,
    member,
    rawToken,
    memberPhotoImg,
    jayLogoImg,
    astraLogoImg,
    fontRegular,
    fontBold,
    fontMono,
    whiteBackground,
  } = params;

  const width = 300;
  const height = 460;
  const page = pdfDoc.addPage([width, height]);
  const centerX = width / 2;

  const forest = rgb(0.004, 0.251, 0.169); // #01402B
  const forestDeep = rgb(0.004, 0.17, 0.115);
  const gold = rgb(0.784, 0.608, 0.235); // #C89B3C
  const ink = rgb(0.067, 0.094, 0.082); // #111815
  const muted = rgb(0.36, 0.41, 0.38);
  const outerBg = whiteBackground ? rgb(1, 1, 1) : rgb(0.95, 0.96, 0.95);

  page.drawRectangle({ x: 0, y: 0, width, height, color: outerBg });

  const cardX = 10;
  const cardY = 10;
  const cardW = width - 20; // 280
  const cardH = height - 20; // 440
  const cardTop = cardY + cardH; // 450

  // Subtle card drop shadow
  page.drawRectangle({
    x: cardX + 2,
    y: cardY - 2,
    width: cardW,
    height: cardH,
    color: rgb(0.85, 0.87, 0.86),
  });

  // Main ID card surface
  page.drawRectangle({
    x: cardX,
    y: cardY,
    width: cardW,
    height: cardH,
    color: rgb(1, 1, 1),
  });

  // 1. Official Jaymedia Management Pvt. Ltd. Header Band (y = 374..450, h = 76)
  const headerH = 76;
  const headerY = cardTop - headerH;
  page.drawRectangle({
    x: cardX,
    y: headerY,
    width: cardW,
    height: headerH,
    color: forest,
  });

  // Lanyard punch-slot guide centered at top
  const slotW = 40;
  const slotH = 7;
  const slotR = slotH / 2;
  const slotY = cardTop - 13;
  page.drawCircle({
    x: centerX - slotW / 2 + slotR,
    y: slotY + slotR,
    size: slotR,
    color: outerBg,
    borderColor: forestDeep,
    borderWidth: 0.6,
  });
  page.drawCircle({
    x: centerX + slotW / 2 - slotR,
    y: slotY + slotR,
    size: slotR,
    color: outerBg,
    borderColor: forestDeep,
    borderWidth: 0.6,
  });
  page.drawRectangle({
    x: centerX - slotW / 2 + slotR,
    y: slotY,
    width: slotW - slotH,
    height: slotH,
    color: outerBg,
  });

  // Gold accent bar beneath header
  page.drawRectangle({
    x: cardX,
    y: headerY - 3,
    width: cardW,
    height: 3,
    color: gold,
  });

  // Company Logo Pill + Official Company Name
  const logoBadgeX = cardX + 14;
  const logoBadgeY = headerY + 13;
  const logoBadgeW = 54;
  const logoBadgeH = 34;
  page.drawRectangle({
    x: logoBadgeX,
    y: logoBadgeY,
    width: logoBadgeW,
    height: logoBadgeH,
    color: rgb(1, 1, 1),
    borderColor: gold,
    borderWidth: 0.8,
  });

  if (jayLogoImg) {
    const scale = Math.min(
      (logoBadgeW - 8) / jayLogoImg.width,
      (logoBadgeH - 8) / jayLogoImg.height
    );
    const drawW = jayLogoImg.width * scale;
    const drawH = jayLogoImg.height * scale;
    page.drawImage(jayLogoImg, {
      x: logoBadgeX + (logoBadgeW - drawW) / 2,
      y: logoBadgeY + (logoBadgeH - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  } else {
    const jmW = fontBold.widthOfTextAtSize('JM', 14);
    page.drawText('JM', {
      x: logoBadgeX + (logoBadgeW - jmW) / 2,
      y: logoBadgeY + 11,
      size: 14,
      font: fontBold,
      color: forest,
    });
  }

  const brandTextX = logoBadgeX + logoBadgeW + 10;
  page.drawText('JAYMEDIA MANAGEMENT', {
    x: brandTextX,
    y: headerY + 35,
    size: 10.5,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText('PVT. LTD.', {
    x: brandTextX,
    y: headerY + 24,
    size: 8.5,
    font: fontBold,
    color: gold,
  });
  page.drawText('OFFICIAL TEAM ACCESS ID CARD', {
    x: brandTextX,
    y: headerY + 13.5,
    size: 6.4,
    font: fontBold,
    color: rgb(0.84, 0.91, 0.87),
  });

  // 2. Team Member Profile Photo + Personal Details (y = 278..366)
  const photoBoxX = cardX + 14;
  const photoBoxY = 282;
  const photoBoxW = 72;
  const photoBoxH = 78;

  page.drawRectangle({
    x: photoBoxX,
    y: photoBoxY,
    width: photoBoxW,
    height: photoBoxH,
    color: rgb(0.92, 0.95, 0.93),
    borderColor: gold,
    borderWidth: 1.2,
  });

  if (memberPhotoImg) {
    const scale = Math.min(
      (photoBoxW - 4) / memberPhotoImg.width,
      (photoBoxH - 4) / memberPhotoImg.height
    );
    const drawW = memberPhotoImg.width * scale;
    const drawH = memberPhotoImg.height * scale;
    page.drawImage(memberPhotoImg, {
      x: photoBoxX + (photoBoxW - drawW) / 2,
      y: photoBoxY + (photoBoxH - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  } else {
    // Clean monogram avatar when photo is unset or non-PNG/JPG
    const initials = extractInitials(member.fullName);
    const initW = fontBold.widthOfTextAtSize(initials, 22);
    page.drawCircle({
      x: photoBoxX + photoBoxW / 2,
      y: photoBoxY + photoBoxH / 2,
      size: 24,
      color: forest,
    });
    page.drawText(initials, {
      x: photoBoxX + (photoBoxW - initW) / 2,
      y: photoBoxY + photoBoxH / 2 - 7.5,
      size: 22,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
  }

  const infoX = photoBoxX + photoBoxW + 12;
  const maxInfoW = cardX + cardW - 14 - infoX;

  // Member ID Pill + Active Status
  const safeId = toPdfSafeText(member.memberId).slice(0, 20);
  const idTextW = fontMono.widthOfTextAtSize(safeId, 8);
  const idPillW = idTextW + 12;
  page.drawRectangle({
    x: infoX,
    y: 344,
    width: idPillW,
    height: 15,
    color: rgb(0.92, 0.96, 0.94),
    borderColor: forest,
    borderWidth: 0.6,
  });
  page.drawText(safeId, {
    x: infoX + 6,
    y: 348.5,
    size: 8,
    font: fontMono,
    color: forest,
  });

  const statusText = member.qrStatus === 'active' ? 'ACTIVE' : 'INACTIVE';
  const statusW = fontBold.widthOfTextAtSize(statusText, 6.4);
  page.drawRectangle({
    x: infoX + idPillW + 5,
    y: 345,
    width: statusW + 10,
    height: 13,
    color:
      member.qrStatus === 'active'
        ? rgb(0.89, 0.97, 0.92)
        : rgb(0.99, 0.94, 0.85),
  });
  page.drawText(statusText, {
    x: infoX + idPillW + 10,
    y: 349,
    size: 6.4,
    font: fontBold,
    color:
      member.qrStatus === 'active'
        ? rgb(0.02, 0.42, 0.24)
        : rgb(0.6, 0.36, 0.04),
  });

  // Full Name
  let safeName = toPdfSafeText(member.fullName, 'Team Member');
  let nameSize = 12.5;
  if (fontBold.widthOfTextAtSize(safeName, nameSize) > maxInfoW) {
    nameSize = 10.5;
  }
  while (
    safeName.length > 8 &&
    fontBold.widthOfTextAtSize(safeName, nameSize) > maxInfoW
  ) {
    safeName = `${safeName.slice(0, -2).trim()}...`;
  }
  page.drawText(safeName, {
    x: infoX,
    y: 325,
    size: nameSize,
    font: fontBold,
    color: ink,
  });

  // Optional Role / Department
  const roleLabel = toPdfSafeText(
    member.roleTitle || 'Working Team Crew'
  ).slice(0, 30);
  page.drawText(roleLabel, {
    x: infoX,
    y: 312,
    size: 7.8,
    font: fontBold,
    color: gold,
  });

  // Contact Number
  page.drawText('CONTACT:', {
    x: infoX,
    y: 297,
    size: 6.2,
    font: fontBold,
    color: muted,
  });
  const safePhone = toPdfSafeText(member.phone).slice(0, 22);
  page.drawText(safePhone, {
    x: infoX,
    y: 286,
    size: 8.8,
    font: fontMono,
    color: ink,
  });

  // 3. Assigned Access Categories Badges Section (y = 224..274)
  page.drawLine({
    start: { x: cardX + 14, y: 274 },
    end: { x: cardX + cardW - 14, y: 274 },
    thickness: 0.6,
    color: rgb(0.89, 0.91, 0.9),
  });

  page.drawText('AUTHORIZED ACCESS ZONES', {
    x: cardX + 14,
    y: 263,
    size: 6.4,
    font: fontBold,
    color: muted,
  });

  const categories =
    member.accessCategories.length > 0
      ? member.accessCategories
      : ['General Team Access'];
  let curX = cardX + 14;
  let curY = 244;
  const maxRight = cardX + cardW - 14;
  const badgeH = 14;

  for (let i = 0; i < Math.min(categories.length, 6); i += 1) {
    const rawCat = toPdfSafeText(categories[i]).toUpperCase().slice(0, 22);
    const textW = fontBold.widthOfTextAtSize(rawCat, 6.6);
    const pillW = textW + 12;

    if (curX + pillW > maxRight && curX > cardX + 14) {
      curX = cardX + 14;
      curY -= 17;
      if (curY < 225) break;
    }

    const palette = getCategoryBadgeColors(rawCat);
    page.drawRectangle({
      x: curX,
      y: curY,
      width: pillW,
      height: badgeH,
      color: palette.bg,
      borderColor: palette.border,
      borderWidth: 0.65,
    });
    page.drawText(rawCat, {
      x: curX + 6,
      y: curY + 4.4,
      size: 6.6,
      font: fontBold,
      color: palette.text,
    });

    curX += pillW + 5;
  }

  // 4. High-Contrast Multi-Entry QR Verification Zone (y = 40..220)
  const qrZoneTop = 220;
  const footerH = 30;
  const footerTop = cardY + footerH; // 40

  page.drawRectangle({
    x: cardX,
    y: footerTop,
    width: cardW,
    height: qrZoneTop - footerTop,
    color: rgb(0.965, 0.978, 0.971),
  });

  page.drawLine({
    start: { x: cardX, y: qrZoneTop },
    end: { x: cardX + cardW, y: qrZoneTop },
    thickness: 0.7,
    color: rgb(0.84, 0.88, 0.86),
  });

  const qrTitle = 'SCAN FOR MULTI-ENTRY & EXIT VERIFICATION';
  const qrTitleW = fontBold.widthOfTextAtSize(qrTitle, 6.6);
  page.drawText(qrTitle, {
    x: centerX - qrTitleW / 2,
    y: qrZoneTop - 13,
    size: 6.6,
    font: fontBold,
    color: forest,
  });

  const qrSize = 122;
  const qrPad = 6;
  const qrBoxSize = qrSize + qrPad * 2; // 134
  const qrBoxX = centerX - qrBoxSize / 2;
  const qrBoxY = 64;

  page.drawRectangle({
    x: qrBoxX,
    y: qrBoxY,
    width: qrBoxSize,
    height: qrBoxSize,
    color: rgb(1, 1, 1),
    borderColor: rgb(0.83, 0.87, 0.85),
    borderWidth: 0.8,
  });

  drawVectorQr(page, rawToken, qrBoxX + qrPad, qrBoxY + qrPad, qrSize);
  drawQrBrackets(page, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, gold);

  const caption = `${safeId}  •  QR v${member.qrVersion || 1}  •  NON-TRANSFERABLE`;
  const captionW = fontMono.widthOfTextAtSize(caption, 6.4);
  page.drawText(caption, {
    x: centerX - captionW / 2,
    y: 49,
    size: 6.4,
    font: fontMono,
    color: muted,
  });

  // 5. Company Footer (y = 10..40)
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
    thickness: 0.6,
    color: rgb(0.88, 0.9, 0.89),
  });

  let footerTextX = cardX + 14;
  if (astraLogoImg) {
    const iconH = 15;
    const scale = iconH / astraLogoImg.height;
    const iconW = Math.min(20, astraLogoImg.width * scale);
    page.drawImage(astraLogoImg, {
      x: cardX + 12,
      y: cardY + 7.5,
      width: iconW,
      height: iconH,
    });
    footerTextX = cardX + 12 + iconW + 6;
  }

  page.drawText('Jaymedia Management Pvt. Ltd. • Official Crew Credential', {
    x: footerTextX,
    y: cardY + 16.5,
    size: 6.3,
    font: fontBold,
    color: ink,
  });
  const astraFooterLine =
    'Managed by Astra Technology Horizon Pvt. Ltd. | +9779852048719';
  const maxFooterW = cardX + cardW - 10 - footerTextX;
  let footerFontSize = 5.5;
  while (
    footerFontSize > 4.2 &&
    fontRegular.widthOfTextAtSize(astraFooterLine, footerFontSize) > maxFooterW
  ) {
    footerFontSize -= 0.1;
  }
  page.drawText(astraFooterLine, {
    x: footerTextX,
    y: cardY + 8,
    size: footerFontSize,
    font: fontRegular,
    color: muted,
  });

  // Outer crisp border
  page.drawRectangle({
    x: cardX,
    y: cardY,
    width: cardW,
    height: cardH,
    borderColor: rgb(0.78, 0.82, 0.8),
    borderWidth: 1,
  });
}

function drawA4CutCrosshairs(
  page: PDFPage,
  pageWidth: number,
  pageHeight: number
): void {
  const guideColor = rgb(0.84, 0.86, 0.85);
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
 * Generates official Jaymedia Management Pvt. Ltd. Team QR ID Cards in vector PDF format.
 * - Single team member (`layout = 'auto'` and `members.length === 1`): 1 digital/badge page (`300 x 460` pt)
 * - Multiple team members (`members.length > 1` or `layout = 'a4_4up'`): 4 ID cards per A4 portrait sheet (`2 x 2`)
 */
export async function generateTeamMemberIdCardsPdf(
  members: TeamAccessMemberDocument[],
  options?: {
    assetBaseUrl?: string;
    layout?: TeamIdCardLayout;
  }
): Promise<Uint8Array> {
  if (members.length === 0) {
    throw new Error('At least one team member is required to generate ID cards.');
  }

  const layoutMode: TeamIdCardLayout = options?.layout ?? 'auto';
  const useA4FourUp =
    layoutMode === 'a4_4up' || (layoutMode === 'auto' && members.length > 1);

  const outDoc = await PDFDocument.create();
  outDoc.setTitle(
    members.length === 1
      ? `Jaymedia Team ID - ${toPdfSafeText(members[0].memberId)}`
      : `Jaymedia Team ID Cards (${members.length} Members)`
  );
  outDoc.setAuthor('Jaymedia Management Pvt. Ltd.');

  const targetBuildDoc = useA4FourUp ? await PDFDocument.create() : outDoc;
  const fontRegular = await targetBuildDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await targetBuildDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await targetBuildDoc.embedFont(StandardFonts.CourierBold);

  const [jayLogoBytes, astraLogoBytes] = await Promise.all([
    readLocalOrWorkerAsset('images/official/main-logo.png', options?.assetBaseUrl),
    readLocalOrWorkerAsset('images/official/astra-logo.jpg', options?.assetBaseUrl),
  ]);

  const [jayLogoImg, astraLogoImg] = await Promise.all([
    embedRasterImageSafe(targetBuildDoc, jayLogoBytes),
    embedRasterImageSafe(targetBuildDoc, astraLogoBytes),
  ]);

  // Cache embedded photos by URL so members sharing a placeholder don't duplicate image bytes
  const photoCache = new Map<string, PDFImage | null>();

  for (const member of members) {
    const rawToken = resolveRawTokenForTeamMember(member);
    let memberPhotoImg: PDFImage | null = null;
    const cleanUrl = (member.photoUrl || '').trim();
    if (cleanUrl) {
      if (photoCache.has(cleanUrl)) {
        memberPhotoImg = photoCache.get(cleanUrl) ?? null;
      } else {
        const photoBytes = await fetchMemberPhotoBytes(
          cleanUrl,
          options?.assetBaseUrl
        );
        memberPhotoImg = await embedRasterImageSafe(targetBuildDoc, photoBytes);
        photoCache.set(cleanUrl, memberPhotoImg);
      }
    }

    appendTeamIdCardPage({
      pdfDoc: targetBuildDoc,
      member,
      rawToken,
      memberPhotoImg,
      jayLogoImg,
      astraLogoImg,
      fontRegular,
      fontBold,
      fontMono,
      whiteBackground: useA4FourUp,
    });
  }

  if (!useA4FourUp) {
    return outDoc.save();
  }

  await targetBuildDoc.flush();
  const srcPages = targetBuildDoc.getPages();
  const cropBox = { left: 9, bottom: 7, right: 291, top: 451 };
  const embeddedCards = await outDoc.embedPages(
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
    const a4Page = outDoc.addPage([pageWidth, pageHeight]);
    a4Page.drawRectangle({
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
      color: rgb(1, 1, 1),
    });
    drawA4CutCrosshairs(a4Page, pageWidth, pageHeight);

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

  return outDoc.save();
}
