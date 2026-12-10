/**
 * Security sanitization, URL validation, header hygiene, PDF WinAnsi safety,
 * and binary file magic-byte inspection helpers.
 */

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

export function escapeHtml(input: unknown): string {
  const str = String(input ?? '');
  return str.replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

export function stripHeaderNewlines(input: unknown): string {
  return String(input ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim();
}

export function sanitizeHeaderFilename(
  input: unknown,
  fallback: string = 'document'
): string {
  const cleaned = String(input ?? '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

export function isValidEntityId(
  value: string,
  pattern: RegExp = /^[A-Za-z0-9_-]{3,64}$/
): boolean {
  return pattern.test(value.trim());
}

/**
 * Validates that a URL is either a safe site-relative path or an http/https URL.
 * Blocks javascript:, data:, vbscript:, file:, and protocol-relative bypasses.
 */
export function isSafeHttpOrRelativeUrl(input: unknown): boolean {
  if (typeof input !== 'string') return false;
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;

  // Safe root-relative site path (reject protocol-relative `//evil.com`)
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.startsWith('/\\');
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Sanitizes text so pdf-lib's WinAnsi StandardFonts never throw on emoji or non-Latin glyphs.
 */
export function toPdfSafeText(input: unknown, fallback: string = '-'): string {
  const normalized = String(input ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    // Replace common typographic punctuation before stripping non-WinAnsi
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    // Keep WinAnsi printable range (0x20-0x7E and basic Latin-1 supplement 0xA0-0xFF)
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized || fallback;
}

/**
 * Verifies image file magic bytes so spoofed HTML/SVG/script files renamed to .jpg/.png are rejected.
 */
export function validateImageMagicBytes(buffer: Buffer, ext: string): boolean {
  if (!buffer || buffer.length < 12) return false;
  const lowerExt = ext.toLowerCase();

  if (lowerExt === '.jpg' || lowerExt === '.jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }

  if (lowerExt === '.png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }

  if (lowerExt === '.webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }

  if (lowerExt === '.avif') {
    // ISO Base Media File Format: size(4) + "ftyp"(4) + brand("avif"/"avis"/"mif1")
    const boxType = buffer.subarray(4, 8).toString('ascii');
    if (boxType !== 'ftyp') return false;
    const headerBrandWindow = buffer.subarray(8, Math.min(buffer.length, 32)).toString('ascii');
    return (
      headerBrandWindow.includes('avif') ||
      headerBrandWindow.includes('avis') ||
      headerBrandWindow.includes('mif1')
    );
  }

  return false;
}
