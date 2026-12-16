import fs from 'node:fs/promises';
import path from 'node:path';
import QRCode from 'qrcode';
import type {
  IssuedTicketWithToken,
  TicketDocument,
} from '@/lib/ticketing/types';
import {
  decryptQrTokenFromStorage,
  verifyDecryptedQrTokenIntegrity,
} from '@/lib/ticketing/qrToken';
import { TicketingError } from '@/lib/ticketing/repository';
import {
  buildCompactQrGridPdf,
  buildConcertBookingPdf,
  type PublicAssetLoader,
  type TicketPdfDesign,
  type TicketPdfEntry,
  type TicketPdfLayout,
} from '@/lib/pdfTicketCore';

export type { TicketPdfDesign, TicketPdfEntry, TicketPdfLayout };

const globalBrandCache = globalThis as typeof globalThis & {
  __jmmPublicAssetCache?: Map<string, Uint8Array | null>;
};

function getAssetCache(): Map<string, Uint8Array | null> {
  if (!globalBrandCache.__jmmPublicAssetCache) {
    globalBrandCache.__jmmPublicAssetCache = new Map();
  }
  return globalBrandCache.__jmmPublicAssetCache;
}

async function readPublicAssetBytes(
  relativePublicPath: string,
  assetBaseUrl?: string
): Promise<Uint8Array | null> {
  const cleanRel = relativePublicPath.replace(/^\/+/, '');
  const cache = getAssetCache();
  if (cache.has(cleanRel)) {
    return cache.get(cleanRel) ?? null;
  }

  let loaded: Uint8Array | null = null;

  // 1. Local Node filesystem (next dev / next start / CLI tests)
  try {
    const localPath = path.join(process.cwd(), 'public', cleanRel);
    const bytes = await fs.readFile(localPath);
    loaded = new Uint8Array(bytes);
  } catch {
    // Expected inside Cloudflare Workers where static files live in ASSETS binding
  }

  // 2. Cloudflare Workers ASSETS binding via @opennextjs/cloudflare
  if (!loaded) {
    try {
      const cfMod = await import('@opennextjs/cloudflare');
      const ctx = await cfMod.getCloudflareContext({ async: true });
      const env = ctx?.env as
        | { ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> } }
        | undefined;
      if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
        const res = await env.ASSETS.fetch(`https://assets.local/${cleanRel}`);
        if (res.ok) {
          loaded = new Uint8Array(await res.arrayBuffer());
        }
      }
    } catch {
      // Not running inside Cloudflare Workers runtime
    }
  }

  // 3. Optional HTTP fallback from request origin or public site URL
  if (!loaded) {
    const candidateBase = (
      assetBaseUrl ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      ''
    )
      .trim()
      .replace(/\/+$/, '');
    if (candidateBase && /^https?:\/\//i.test(candidateBase)) {
      try {
        const res = await fetch(`${candidateBase}/${cleanRel}`);
        if (res.ok) {
          loaded = new Uint8Array(await res.arrayBuffer());
        }
      } catch {
        // Non-fatal fallback
      }
    }
  }

  if (loaded) {
    cache.set(cleanRel, loaded);
  }
  return loaded;
}

function createServerAssetLoader(assetBaseUrl?: string): PublicAssetLoader {
  return (relativePublicPath: string) =>
    readPublicAssetBytes(relativePublicPath, assetBaseUrl);
}

export async function generateQrCodeDataUrl(payload: string): Promise<string> {
  const svg = await QRCode.toString(payload, {
    type: 'svg',
    errorCorrectionLevel: 'H',
    margin: 2,
    width: 360,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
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

function buildResolvedEntries(
  tickets: TicketDocument[],
  issuedWithTokens?: IssuedTicketWithToken[]
): TicketPdfEntry[] {
  const tokenByTicketId = new Map<string, string>();
  if (issuedWithTokens) {
    for (const item of issuedWithTokens) {
      tokenByTicketId.set(item.ticket.ticketId, item.rawToken);
    }
  }
  return tickets.map((ticket) => ({
    ticket,
    rawToken: resolveRawTokenForTicket(ticket, tokenByTicketId.get(ticket.ticketId)),
  }));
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
  const entries = buildResolvedEntries(tickets, issuedWithTokens);
  return buildConcertBookingPdf(entries, {
    loadAssetBytes: createServerAssetLoader(options?.assetBaseUrl),
    design: options?.design,
    layout: options?.layout,
  });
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
  const entries = buildResolvedEntries(tickets, issuedWithTokens);
  return buildCompactQrGridPdf(entries, {
    loadAssetBytes: createServerAssetLoader(options?.assetBaseUrl),
  });
}
