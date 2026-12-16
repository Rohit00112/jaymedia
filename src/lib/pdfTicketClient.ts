'use client';

import QRCode from 'qrcode';
import {
  buildCompactQrGridPdf,
  buildConcertBookingPdf,
  type TicketPdfDesign,
  type TicketPdfEntry,
  type TicketPdfLayout,
} from '@/lib/pdfTicketCore';
import { createZipArchive, type ZipEntryInput } from '@/lib/zipExport';

const browserAssetCache = new Map<string, Promise<Uint8Array | null>>();

function loadPublicAssetInBrowser(
  relativePublicPath: string
): Promise<Uint8Array | null> {
  const cleanRel = relativePublicPath.replace(/^\/+/, '');
  const existing = browserAssetCache.get(cleanRel);
  if (existing) return existing;

  const promise = fetch(`/${cleanRel}`, { cache: 'force-cache' })
    .then(async (res) => {
      if (!res.ok) return null;
      return new Uint8Array(await res.arrayBuffer());
    })
    .catch(() => null);

  browserAssetCache.set(cleanRel, promise);
  return promise;
}

function sanitizeFileSegment(input: string): string {
  return (
    input
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'GENERAL'
  );
}

function escapeCsvCell(value: string | number): string {
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function generateConcertBookingPdfInBrowser(
  entries: TicketPdfEntry[],
  options?: {
    design?: TicketPdfDesign;
    layout?: TicketPdfLayout;
  }
): Promise<Uint8Array> {
  return buildConcertBookingPdf(entries, {
    loadAssetBytes: loadPublicAssetInBrowser,
    design: options?.design,
    layout: options?.layout,
  });
}

export async function generateCompactQrGridPdfInBrowser(
  entries: TicketPdfEntry[]
): Promise<Uint8Array> {
  return buildCompactQrGridPdf(entries, {
    loadAssetBytes: loadPublicAssetInBrowser,
  });
}

export async function generateQrZipInBrowser(
  entries: TicketPdfEntry[]
): Promise<Uint8Array> {
  const zipEntries: ZipEntryInput[] = [];
  const manifestLines: string[] = [
    'Ticket ID,Category,Category Sequence,Guest Label,Status,File Path,QR Payload Token',
  ];

  const CHUNK = 20;
  for (let i = 0; i < entries.length; i += CHUNK) {
    const slice = entries.slice(i, i + CHUNK);
    const rendered = await Promise.all(
      slice.map(async ({ ticket, rawToken }) => {
        const dataUrl = await QRCode.toDataURL(rawToken, {
          errorCorrectionLevel: 'H',
          margin: 2,
          width: 420,
          color: {
            dark: '#0F172A',
            light: '#FFFFFF',
          },
        });
        const folder = sanitizeFileSegment(ticket.ticketCategory);
        const filePath = `${folder}/${ticket.ticketId}.png`;
        return {
          ticket,
          rawToken,
          filePath,
          pngBytes: dataUrlToUint8Array(dataUrl),
        };
      })
    );

    for (const item of rendered) {
      zipEntries.push({
        path: item.filePath,
        data: item.pngBytes,
      });
      manifestLines.push(
        [
          escapeCsvCell(item.ticket.ticketId),
          escapeCsvCell(item.ticket.ticketCategory),
          escapeCsvCell(
            item.ticket.categorySequence ?? item.ticket.guestNumber
          ),
          escapeCsvCell(item.ticket.guestName),
          escapeCsvCell(item.ticket.ticketStatus),
          escapeCsvCell(item.filePath),
          escapeCsvCell(item.rawToken),
        ].join(',')
      );
    }

    // Yield back to browser event loop between chunks so the UI stays responsive
    if (i + CHUNK < entries.length) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }
  }

  zipEntries.push({
    path: 'manifest.csv',
    data: new TextEncoder().encode(`${manifestLines.join('\n')}\n`),
  });

  return createZipArchive(zipEntries);
}
