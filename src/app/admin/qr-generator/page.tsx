'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  FileArchive,
  FileSpreadsheet,
  Grid2x2,
  IdCard,
  KeyRound,
  Loader2,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Smartphone,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/lib/firebase/auth-context';
import { DEFAULT_CONCERT_EVENT_ID } from '@/lib/ticketing/seed';
import type {
  PublicTicketRecord,
  QrBatchDocument,
  TicketDesignType,
} from '@/lib/ticketing/types';
import type { TicketPdfDesign, TicketPdfEntry } from '@/lib/pdfTicketCore';
import { cn } from '@/lib/utils';

interface CategoryRowDraft {
  id: string;
  category: string;
  categoryCustom: boolean;
  quantity: number;
  /** VVIP table number (N-1..N-20, I-1..I-20) for VVIP TABLE rows */
  tableNumber: string;
  /** Optional numbered guest names ("1. Name") for VVIP / Premium Lounge rows */
  guestNamesText: string;
}

const VVIP_TABLE_OPTIONS: string[] = [
  ...Array.from({ length: 20 }, (_, i) => `N-${i + 1}`),
  ...Array.from({ length: 20 }, (_, i) => `I-${i + 1}`),
];

function isVvipTableCategory(category: string): boolean {
  const upper = category.trim().toUpperCase();
  return upper.includes('VVIP') && upper.includes('TABLE');
}

function supportsGuestNames(category: string): boolean {
  const upper = category.trim().toUpperCase();
  const isLoungeOrTable =
    upper.includes('LOUNGE') ||
    upper.includes('TABLE') ||
    upper.includes('HOSPITALITY');
  return (
    (upper.includes('VVIP') && isLoungeOrTable) ||
    upper.includes('PREMIUM') ||
    upper.includes('CREATOR')
  );
}

/**
 * Parses an optional numbered guest list ("1. Name", "2) Name", "3 - Name" or plain lines)
 * into positional names: line 1 -> pass #0001, line 2 -> pass #0002, ...
 */
function parseGuestNames(text: string): string[] {
  const names = text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) =>
      line
        .replace(/^\s*\d+\s*[.):,\-]\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80)
    );
  while (names.length > 0 && !names[names.length - 1]) names.pop();
  return names;
}

function rowKey(row: Pick<CategoryRowDraft, 'category' | 'tableNumber'>): string {
  const table = isVvipTableCategory(row.category) ? row.tableNumber.trim().toUpperCase() : '';
  return `${row.category.trim().toLowerCase()}|${table}`;
}

interface EventOption {
  slug: string;
  title: string;
}

type ExportFormat =
  | 'mobile_pass'
  | 'lanyard_badge'
  | 'ticket_pdf'
  | 'grid_pdf'
  | 'zip'
  | 'csv';

interface ConfirmDialogState {
  title: string;
  description: string;
  confirmLabel: string;
  tone: 'danger' | 'warning';
  onConfirm: () => Promise<void>;
}

const PDF_CHUNK_SIZE = 400;
const ZIP_CHUNK_SIZE = 300;

const CATEGORY_PRESETS = [
  'VVIP TABLE',
  'VVIP LOUNGE',
  'VIP LOUNGE',
  'PREMIUM LOUNGE',
  'VVIP',
  'VIP',
  'TABLE ACCESS',
  'GENERAL',
  'GOLD',
  'SILVER',
  'CREATORS',
  'STAFF / CREW',
] as const;

const TICKET_DESIGN_OPTIONS: Array<{
  id: TicketDesignType;
  title: string;
  badge: string;
  dimensions: string;
  description: string;
}> = [
  {
    id: 'mobile_pass',
    title: 'Mobile / Wallet Pass',
    badge: 'Design A',
    dimensions: '360 x 620 pt (Portrait)',
    description:
      'Vertical phone-friendly pass with Atif Aslam hero banner, event details, tear seam, large centered QR, and Astra footer.',
  },
  {
    id: 'lanyard_badge',
    title: 'A6 Lanyard / Hanging Badge',
    badge: 'Design B',
    dimensions: '298 x 420 pt (A6 PVC)',
    description:
      'Hanging badge with top punch-slot guide, bold tier header, Atif Aslam hero strip, centered QR, and Astra footer.',
  },
];

function createRowId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function formatDateTime(iso?: string): string {
  if (!iso) return 'Not available';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-NP', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function buildChunkRanges(
  total: number,
  chunkSize: number
): Array<{ offset: number; limit: number; label: string }> {
  if (total <= chunkSize) return [];
  const ranges: Array<{ offset: number; limit: number; label: string }> = [];
  for (let offset = 0; offset < total; offset += chunkSize) {
    const end = Math.min(total, offset + chunkSize);
    ranges.push({
      offset,
      limit: chunkSize,
      label: `${offset + 1}-${end}`,
    });
  }
  return ranges;
}

export default function AdminQrGeneratorPage() {
  const { user } = useAuth();
  const [events, setEvents] = useState<EventOption[]>([
    { slug: DEFAULT_CONCERT_EVENT_ID, title: 'Atif Aslam Live in Nepal' },
  ]);
  const [selectedEventId, setSelectedEventId] = useState<string>(
    DEFAULT_CONCERT_EVENT_ID
  );

  const [batches, setBatches] = useState<QrBatchDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [exportValidOnly, setExportValidOnly] = useState(false);
  const [busyBatchId, setBusyBatchId] = useState<string | null>(null);
  const [busyTicketId, setBusyTicketId] = useState<string | null>(null);
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);
  const [loadingBatchTicketsId, setLoadingBatchTicketsId] = useState<string | null>(null);
  const [batchTicketsMap, setBatchTicketsMap] = useState<
    Record<string, PublicTicketRecord[]>
  >({});
  const [batchTicketFilter, setBatchTicketFilter] = useState<
    'ALL' | 'used' | 'valid' | 'cancelled'
  >('ALL');
  const [batchTicketSearch, setBatchTicketSearch] = useState('');
  const [storageMode, setStorageMode] = useState<'firestore' | 'local_quota_fallback'>(
    'firestore'
  );
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [batchLabel, setBatchLabel] = useState(
    'Atif Aslam Live - Guest & Lounge Passes'
  );
  const [batchNotes, setBatchNotes] = useState('');
  const [bulkTableSeats, setBulkTableSeats] = useState(1);
  const [ticketDesign, setTicketDesign] =
    useState<TicketDesignType>('mobile_pass');
  const [rows, setRows] = useState<CategoryRowDraft[]>(() => [
    {
      id: createRowId(),
      category: 'VIP LOUNGE',
      categoryCustom: false,
      quantity: 10,
      tableNumber: '',
      guestNamesText: '',
    },
  ]);

  const totalCount = useMemo(
    () =>
      rows.reduce(
        (sum, r) =>
          sum + (Number.isFinite(r.quantity) ? Math.max(0, r.quantity) : 0),
        0
      ),
    [rows]
  );

  const duplicateCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) {
      if (!r.category.trim()) continue;
      const key = rowKey(r);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [key, count] of counts.entries()) {
      if (count > 1) dups.add(key);
    }
    return dups;
  }, [rows]);

  const getAuthHeaders = useCallback(async (): Promise<HeadersInit> => {
    const token = user ? await user.getIdToken() : undefined;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [user]);

  // Close confirmation modal on Escape
  useEffect(() => {
    if (!confirmDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmBusy) {
        setConfirmDialog(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmDialog, confirmBusy]);

  // Load available events for selector
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/events?all=1', {
          headers,
          cache: 'no-store',
        });
        if (!res.ok) return;
        const json = await res.json();
        if (!active || !Array.isArray(json?.events)) return;
        const mapped: EventOption[] = json.events
          .filter(
            (ev: unknown): ev is { slug: string; title: string } =>
              Boolean(ev) &&
              typeof (ev as { slug?: unknown }).slug === 'string' &&
              typeof (ev as { title?: unknown }).title === 'string'
          )
          .map((ev: { slug: string; title: string }) => ({
            slug: ev.slug,
            title: ev.title,
          }));
        if (mapped.length > 0) {
          if (!mapped.some((e) => e.slug === DEFAULT_CONCERT_EVENT_ID)) {
            mapped.unshift({
              slug: DEFAULT_CONCERT_EVENT_ID,
              title: 'Atif Aslam Live in Nepal',
            });
          }
          setEvents(mapped);
        }
      } catch {
        // Keep default event option
      }
    })();
    return () => {
      active = false;
    };
  }, [getAuthHeaders]);

  const loadBatches = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const qs = selectedEventId
        ? `?eventId=${encodeURIComponent(selectedEventId)}`
        : '';
      const res = await fetch(`/api/admin/qr-batches${qs}`, {
        headers,
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to load QR batches.',
        });
        return;
      }
      setBatches((json.batches as QrBatchDocument[]) ?? []);
      setStorageMode(
        json.storageMode === 'local_quota_fallback'
          ? 'local_quota_fallback'
          : 'firestore'
      );
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error loading generated QR batches.',
      });
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders, selectedEventId]);

  useEffect(() => {
    queueMicrotask(() => {
      void loadBatches();
    });
  }, [loadBatches]);

  const handleAddRow = () => {
    const used = new Set(rows.map((r) => r.category.trim().toUpperCase()));
    const nextPreset =
      CATEGORY_PRESETS.find((p) => !used.has(p)) ?? 'GENERAL';
    setRows((prev) => [
      ...prev,
      {
        id: createRowId(),
        category: nextPreset,
        categoryCustom: false,
        quantity: 10,
        tableNumber: '',
        guestNamesText: '',
      },
    ]);
  };

  /** Adds one VVIP TABLE row per missing table in a series (N-1..N-20 or I-1..I-20). */
  const handleAddTableSeries = (series: 'N' | 'I', seatsPerTable: number) => {
    const seats = Math.max(1, Math.floor(seatsPerTable) || 1);
    setRows((prev) => {
      const usedTables = new Set(
        prev
          .filter((r) => isVvipTableCategory(r.category))
          .map((r) => r.tableNumber.trim().toUpperCase())
      );
      const additions: CategoryRowDraft[] = VVIP_TABLE_OPTIONS.filter(
        (t) => t.startsWith(`${series}-`) && !usedTables.has(t)
      ).map((t) => ({
        id: createRowId(),
        category: 'VVIP TABLE',
        categoryCustom: false,
        quantity: seats,
        tableNumber: t,
        guestNamesText: '',
      }));
      // Replace an untouched VVIP TABLE row with no table selected
      const base = prev.filter(
        (r) => !(isVvipTableCategory(r.category) && !r.tableNumber && !r.guestNamesText)
      );
      return [...(base.length > 0 ? base : []), ...additions];
    });
  };

  const handleGuestNamesKeyDown = (
    rowId: string,
    e: React.KeyboardEvent<HTMLTextAreaElement>
  ) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    const el = e.currentTarget;
    const { selectionStart, selectionEnd, value } = el;
    const before = value.slice(0, selectionStart);
    const after = value.slice(selectionEnd);
    const nextNum = before.split(/\r?\n/).length + 1;
    const insert = `\n${nextNum}. `;
    const nextValue = before + insert + after;
    handleUpdateRow(rowId, { guestNamesText: nextValue });
    window.requestAnimationFrame(() => {
      const pos = before.length + insert.length;
      el.selectionStart = pos;
      el.selectionEnd = pos;
    });
  };

  const handleRemoveRow = (id: string) => {
    setRows((prev) =>
      prev.length > 1 ? prev.filter((r) => r.id !== id) : prev
    );
  };

  const handleUpdateRow = (
    id: string,
    patch: Partial<Omit<CategoryRowDraft, 'id'>>
  ) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const handleGenerateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (duplicateCategories.size > 0) {
      setFeedback({
        ok: false,
        message:
        'Duplicate category rows found (or the same VVIP table twice). Combine quantities into one row or use unique categories/tables.',
      });
      return;
    }

    const missingTable = rows.find(
      (r) => isVvipTableCategory(r.category) && !r.tableNumber.trim()
    );
    if (missingTable) {
      setFeedback({
        ok: false,
        message: 'Select a table number (N-1 to N-20 or I-1 to I-20) for every VVIP TABLE row.',
      });
      return;
    }

    const tooManyNames = rows.find(
      (r) =>
        supportsGuestNames(r.category) &&
        parseGuestNames(r.guestNamesText).filter(Boolean).length > r.quantity
    );
    if (tooManyNames) {
      setFeedback({
        ok: false,
        message: `${tooManyNames.category}${tooManyNames.tableNumber ? ` ${tooManyNames.tableNumber}` : ''} has more guest names than passes. Increase the quantity or remove names.`,
      });
      return;
    }

    const cleaned = rows.map((r) => {
      const isTable = isVvipTableCategory(r.category);
      const names = supportsGuestNames(r.category)
        ? parseGuestNames(r.guestNamesText)
        : [];
      return {
        category: r.category.trim(),
        quantity: Math.floor(Number(r.quantity) || 0),
        ...(isTable ? { tableNumber: r.tableNumber.trim().toUpperCase() } : {}),
        ...(names.some(Boolean) ? { guestNames: names } : {}),
      };
    });

    if (cleaned.some((c) => c.category.length < 2 || c.quantity < 1)) {
      setFeedback({
        ok: false,
        message:
          'Every category row needs a name (at least 2 characters) and quantity of 1 or more.',
      });
      return;
    }

    if (totalCount < 1 || totalCount > 5000) {
      setFeedback({
        ok: false,
        message: 'Total passes in one batch must be between 1 and 5,000.',
      });
      return;
    }

    setGenerating(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/qr-batches', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          eventId: selectedEventId,
          label: batchLabel.trim(),
          notes: batchNotes.trim() || undefined,
          ticketDesign,
          categories: cleaned,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to generate bulk QR passes.',
        });
        return;
      }

      setFeedback({
        ok: true,
        message: `Generated ${json.generatedCount.toLocaleString()} unique QR passes in batch ${json.batch.batchId}. All passes are live and scannable at /scanner.`,
      });
      await loadBatches();
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error while generating QR passes.',
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleExport = async (params: {
    batchId: string;
    format: ExportFormat;
    category?: string;
    ticketId?: string;
    includeTokens?: boolean;
    offset?: number;
    limit?: number;
  }) => {
    const { batchId, format, category, ticketId, includeTokens, offset, limit } =
      params;
    const key = [
      batchId,
      format,
      category ?? 'ALL',
      ticketId ?? '',
      includeTokens ? 'tok' : 'aud',
      offset ?? 0,
    ].join(':');
    setExportingKey(key);
    setFeedback(null);

    try {
      const headers = await getAuthHeaders();
      const isCsv = format === 'csv';
      const qs = new URLSearchParams({ format: isCsv ? 'csv' : 'payload' });
      if (!isCsv) qs.set('target', format);
      if (category) qs.set('category', category);
      if (ticketId) qs.set('ticketId', ticketId);
      if (!ticketId && exportValidOnly) qs.set('status', 'valid');
      if (isCsv && includeTokens) qs.set('includeTokens', '1');
      if (typeof offset === 'number' && offset > 0) qs.set('offset', String(offset));
      if (typeof limit === 'number' && limit > 0) qs.set('limit', String(limit));

      const res = await fetch(
        `/api/admin/qr-batches/${encodeURIComponent(batchId)}/export?${qs.toString()}`,
        { headers, cache: 'no-store' }
      );

      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setFeedback({
          ok: false,
          message: json?.error || `Export failed (HTTP ${res.status}).`,
        });
        return;
      }

      let blob: Blob;
      let filename: string;

      if (isCsv) {
        blob = await res.blob();
        const disposition = res.headers.get('Content-Disposition') || '';
        const match = disposition.match(/filename="([^"]+)"/);
        filename =
          match?.[1] || `JAY-MEDIA-${batchId}-${category || 'ALL'}.csv`;
      } else {
        const payload = (await res.json()) as {
          entries?: TicketPdfEntry[];
          design?: TicketPdfDesign;
          filename?: string;
        };
        const entries = Array.isArray(payload.entries) ? payload.entries : [];
        if (entries.length === 0) {
          setFeedback({
            ok: false,
            message: 'No tickets match this export filter.',
          });
          return;
        }

        const {
          generateCompactQrGridPdfInBrowser,
          generateConcertBookingPdfInBrowser,
          generateQrZipInBrowser,
        } = await import('@/lib/pdfTicketClient');

        const ext = format === 'zip' ? 'zip' : 'pdf';
        filename =
          payload.filename || `JAY-MEDIA-${batchId}-${category || 'ALL'}.${ext}`;

        if (format === 'zip') {
          const zipBytes = await generateQrZipInBrowser(entries);
          blob = new Blob([new Uint8Array(zipBytes)], {
            type: 'application/zip',
          });
        } else if (format === 'grid_pdf') {
          const pdfBytes = await generateCompactQrGridPdfInBrowser(entries);
          blob = new Blob([new Uint8Array(pdfBytes)], {
            type: 'application/pdf',
          });
        } else {
          const resolvedDesign: TicketPdfDesign =
            format === 'lanyard_badge'
              ? 'lanyard_badge'
              : format === 'mobile_pass'
              ? 'mobile_pass'
              : payload.design === 'lanyard_badge'
              ? 'lanyard_badge'
              : 'mobile_pass';
          const pdfBytes = await generateConcertBookingPdfInBrowser(entries, {
            design: resolvedDesign,
          });
          blob = new Blob([new Uint8Array(pdfBytes)], {
            type: 'application/pdf',
          });
        }
      }

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2500);
    } catch (err) {
      setFeedback({
        ok: false,
        message:
          err instanceof Error && err.message
            ? `Export error: ${err.message}`
            : 'Network error downloading QR export.',
      });
    } finally {
      setExportingKey(null);
    }
  };

  const handleToggleInspectBatch = async (
    batchId: string,
    forceRefresh = false
  ) => {
    if (!forceRefresh && expandedBatchId === batchId) {
      setExpandedBatchId(null);
      return;
    }
    setExpandedBatchId(batchId);
    if (!forceRefresh) setBatchTicketSearch('');
    setLoadingBatchTicketsId(batchId);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/admin/qr-batches?batchId=${encodeURIComponent(batchId)}&includeTickets=1`,
        { headers, cache: 'no-store' }
      );
      const json = await res.json();
      if (res.ok && Array.isArray(json?.tickets)) {
        setBatchTicketsMap((prev) => ({
          ...prev,
          [batchId]: json.tickets as PublicTicketRecord[],
        }));
      } else {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to load batch pass scan statuses.',
        });
      }
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error loading batch pass scan statuses.',
      });
    } finally {
      setLoadingBatchTicketsId(null);
    }
  };

  const handleCancelSingleTicket = (
    batchId: string,
    ticket: PublicTicketRecord
  ) => {
    setConfirmDialog({
      title: `Cancel Pass ${ticket.ticketId}?`,
      description: `This revokes ${ticket.guestName} (${ticket.ticketCategory}). Gate scanners will reject this QR pass immediately.`,
      confirmLabel: 'Cancel Pass',
      tone: 'danger',
      onConfirm: async () => {
        setBusyTicketId(ticket.ticketId);
        setFeedback(null);
        try {
          const headers = await getAuthHeaders();
          const res = await fetch('/api/admin/qr-batches', {
            method: 'PATCH',
            headers: {
              ...headers,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              batchId,
              ticketId: ticket.ticketId,
              action: 'cancel_ticket',
            }),
          });
          const json = await res.json();
          if (!res.ok) {
            setFeedback({
              ok: false,
              message: json?.error || 'Failed to cancel pass.',
            });
            return;
          }
          setFeedback({
            ok: true,
            message: `Pass ${ticket.ticketId} (${ticket.guestName}) cancelled. Scanners will deny entry.`,
          });
          await Promise.all([
            loadBatches(),
            handleToggleInspectBatch(batchId, true),
          ]);
        } catch {
          setFeedback({
            ok: false,
            message: 'Network error cancelling pass.',
          });
        } finally {
          setBusyTicketId(null);
        }
      },
    });
  };

  const handleCancelBatch = (batch: QrBatchDocument) => {
    const scannedCount = batch.scanStats?.scannedCount ?? 0;
    setConfirmDialog({
      title: `Cancel Batch ${batch.batchId}?`,
      description: `All passes in "${batch.label}" (${batch.totalQuantity.toLocaleString()} total${scannedCount > 0 ? `, including ${scannedCount.toLocaleString()} already-scanned pass${scannedCount === 1 ? '' : 'es'}` : ''}) will be cancelled immediately, and all gate check-in records, scan logs, and scanner counters for this batch will be removed.`,
      confirmLabel: 'Cancel Batch & Clear Scans',
      tone: 'warning',
      onConfirm: async () => {
        setBusyBatchId(batch.batchId);
        setFeedback(null);
        try {
          const headers = await getAuthHeaders();
          const res = await fetch('/api/admin/qr-batches', {
            method: 'PATCH',
            headers: {
              ...headers,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              batchId: batch.batchId,
              action: 'cancel_batch',
            }),
          });
          const json = await res.json();
          if (!res.ok) {
            setFeedback({
              ok: false,
              message: json?.error || 'Failed to cancel batch.',
            });
            return;
          }

          const clearedNote =
            json.clearedScannedCount > 0 || json.removedScanLogsCount > 0
              ? ` Removed ${json.clearedScannedCount ?? 0} checked-in record(s) and ${json.removedScanLogsCount ?? 0} scan log(s).`
              : '';
          setFeedback({
            ok: true,
            message: `Cancelled ${json.cancelledCount} QR pass(es) in ${batch.batchId}.${clearedNote}`,
          });
          await loadBatches();
          if (expandedBatchId === batch.batchId) {
            await handleToggleInspectBatch(batch.batchId, true);
          }
        } catch {
          setFeedback({ ok: false, message: 'Network error cancelling batch.' });
        } finally {
          setBusyBatchId(null);
        }
      },
    });
  };

  const handleDeleteBatch = (batch: QrBatchDocument) => {
    setConfirmDialog({
      title: `Permanently Delete ${batch.batchId}?`,
      description: `This permanently deletes batch "${batch.label}", all ${batch.totalQuantity.toLocaleString()} ticket records, and any remaining gate scan logs and scanner counter entries for this batch. This cannot be undone.`,
      confirmLabel: 'Delete Permanently',
      tone: 'danger',
      onConfirm: async () => {
        setBusyBatchId(batch.batchId);
        setFeedback(null);
        try {
          const headers = await getAuthHeaders();
          const res = await fetch(
            `/api/admin/qr-batches?batchId=${encodeURIComponent(batch.batchId)}`,
            {
              method: 'DELETE',
              headers,
            }
          );
          const json = await res.json();
          if (!res.ok) {
            setFeedback({
              ok: false,
              message: json?.error || 'Failed to delete QR batch.',
            });
            return;
          }

          if (expandedBatchId === batch.batchId) {
            setExpandedBatchId(null);
          }
          const logsNote =
            json.removedScanLogsCount > 0
              ? ` and ${json.removedScanLogsCount.toLocaleString()} scan log(s)`
              : '';
          setFeedback({
            ok: true,
            message: `Deleted batch ${batch.batchId}, ${json.deletedTicketsCount.toLocaleString()} ticket record(s)${logsNote}.`,
          });
          await loadBatches();
        } catch {
          setFeedback({
            ok: false,
            message: 'Network error deleting QR batch.',
          });
        } finally {
          setBusyBatchId(null);
        }
      },
    });
  };

  const executeConfirmDialog = async () => {
    if (!confirmDialog || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirmDialog.onConfirm();
    } finally {
      setConfirmBusy(false);
      setConfirmDialog(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-line pb-5 sm:flex-row sm:items-end">
        <div>
          <span className="eyebrow text-forest">
            Bulk Issuance &amp; Print Control
          </span>
          <h1 className="display mt-1 text-2xl font-bold text-ink sm:text-3xl">
            Bulk Guest QR Generator
          </h1>
          <p className="mt-1 text-sm text-muted">
            Generate cryptographic single-entry passes with crisp vector QR codes,
            export A4 4-per-page concert pass sheets or 6-per-page A4 photo
            cutting sheets, and manage pass validity live.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="sr-only" htmlFor="qr-event-select">
            Filter by Event
          </label>
          <select
            id="qr-event-select"
            value={selectedEventId}
            onChange={(e) => {
              setSelectedEventId(e.target.value);
              const chosen = events.find((ev) => ev.slug === e.target.value);
              if (chosen) {
                setBatchLabel(`${chosen.title} - Guest Passes`);
              }
            }}
            className="min-h-[40px] cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs font-semibold text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/20"
          >
            {events.map((ev) => (
              <option key={ev.slug} value={ev.slug}>
                {ev.title}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void loadBatches()}
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-card px-3.5 py-2 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-forest/30"
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5', loading && 'animate-spin')}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {storageMode === 'local_quota_fallback' && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 sm:text-sm"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
            aria-hidden="true"
          />
          <div>
            <strong>Local Fallback Active:</strong> Firestore reached its daily
            quota limit. New batches and scans are temporarily persisted locally
            until quota resets or billing is enabled.
          </div>
        </div>
      )}

      {feedback && (
        <div
          role={feedback.ok ? 'status' : 'alert'}
          className={cn(
            'flex items-center justify-between gap-2.5 rounded-lg border px-4 py-3 text-sm',
            feedback.ok
              ? 'border-forest/25 bg-forest-soft text-forest'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          )}
        >
          <div className="flex items-center gap-2.5">
            {feedback.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
            className="cursor-pointer rounded p-1 hover:bg-black/5"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Batch Builder Form */}
      <form
        onSubmit={handleGenerateBatch}
        className="rounded-lg border border-line bg-card p-5 shadow-2xs sm:p-6"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <QrCode className="h-5 w-5 text-forest" aria-hidden="true" />
            <h2 className="text-base font-bold text-ink">
              Configure Categories &amp; Pass Counts
            </h2>
          </div>
          <span className="rounded bg-forest-soft px-3 py-1 font-mono text-xs font-bold text-forest">
            Total to Generate: {totalCount.toLocaleString()} QR Passes
          </span>
        </div>

        <div className="mb-5 grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="batch-label-input"
              className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
            >
              Batch Name / Label
            </label>
            <input
              id="batch-label-input"
              type="text"
              required
              value={batchLabel}
              onChange={(e) => setBatchLabel(e.target.value)}
              placeholder="e.g. Atif Aslam Live - Lounge & General Batch"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2.5 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none focus:ring-2 focus:ring-forest/15"
            />
          </div>
          <div>
            <label
              htmlFor="batch-notes-input"
              className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
            >
              Optional Print / Distribution Notes
            </label>
            <input
              id="batch-notes-input"
              type="text"
              value={batchNotes}
              onChange={(e) => setBatchNotes(e.target.value)}
              placeholder="e.g. Printed passes for Gate 1-4 & VIP Hospitality"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2.5 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none focus:ring-2 focus:ring-forest/15"
            />
          </div>
        </div>

        {/* Ticket Design Picker (Option 3 vs Option 4) */}
        <div className="mb-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Ticket Pass Design (Choose Before Generating)
            </span>
            <span className="text-[11px] text-muted">
              Guest names are omitted from passes; both designs remain downloadable later
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label="Ticket Pass Design"
            className="grid gap-3 sm:grid-cols-2"
          >
            {TICKET_DESIGN_OPTIONS.map((opt) => {
              const selected = ticketDesign === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setTicketDesign(opt.id)}
                  className={cn(
                    'flex min-h-[84px] cursor-pointer items-start gap-3 rounded-lg border p-3.5 text-left transition focus:outline-none focus:ring-2 focus:ring-forest/25',
                    selected
                      ? 'border-forest bg-forest-soft/55 ring-1 ring-forest/30'
                      : 'border-line bg-paper hover:border-forest/50'
                  )}
                >
                  <div
                    className={cn(
                      'mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border',
                      selected
                        ? 'border-forest/30 bg-forest text-white'
                        : 'border-line bg-card text-muted'
                    )}
                  >
                    {opt.id === 'mobile_pass' ? (
                      <Smartphone className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <IdCard className="h-4 w-4" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-sm font-bold text-ink">
                        {opt.title}
                      </span>
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase',
                          selected
                            ? 'bg-forest text-white'
                            : 'bg-paper-deep text-muted'
                        )}
                      >
                        {opt.dimensions}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted">
                      {opt.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Dynamic Category Rows */}
        <div className="space-y-3">
          {rows.map((row, idx) => {
            const isDup = duplicateCategories.has(rowKey(row));
            const isTableRow = isVvipTableCategory(row.category);
            const showNamesBox = supportsGuestNames(row.category);
            const parsedNames = showNamesBox
              ? parseGuestNames(row.guestNamesText)
              : [];
            const namedCount = parsedNames.filter(Boolean).length;
            const exceedsQty = namedCount > row.quantity;
            return (
              <div
                key={row.id}
                className={cn(
                  'rounded-lg border p-3.5',
                  isDup || exceedsQty
                    ? 'border-rose-300 bg-rose-50/40'
                    : 'border-line bg-paper-deep/35'
                )}
              >
                <div className="grid items-start gap-3 sm:grid-cols-12">
                  <div
                    className={cn(
                      'space-y-2',
                      isTableRow ? 'sm:col-span-5' : 'sm:col-span-7'
                    )}
                  >
                    <label
                      htmlFor={`cat-select-${row.id}`}
                      className="block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
                    >
                      Category #{idx + 1}
                    </label>
                    <select
                      id={`cat-select-${row.id}`}
                      value={row.categoryCustom ? '__CUSTOM__' : row.category}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__CUSTOM__') {
                          handleUpdateRow(row.id, {
                            categoryCustom: true,
                            category: CATEGORY_PRESETS.includes(
                              row.category as (typeof CATEGORY_PRESETS)[number]
                            )
                              ? ''
                              : row.category,
                          });
                        } else {
                          handleUpdateRow(row.id, {
                            categoryCustom: false,
                            category: val,
                            tableNumber: isVvipTableCategory(val)
                              ? row.tableNumber || 'N-1'
                              : '',
                          });
                        }
                      }}
                      className="w-full cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-sm font-semibold text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/15"
                    >
                      {CATEGORY_PRESETS.map((preset) => (
                        <option key={preset} value={preset}>
                          {preset}
                        </option>
                      ))}
                      <option value="__CUSTOM__">Custom Category...</option>
                    </select>
                    {row.categoryCustom && (
                      <input
                        type="text"
                        required
                        aria-label={`Custom category name for row ${idx + 1}`}
                        value={row.category}
                        onChange={(e) =>
                          handleUpdateRow(row.id, { category: e.target.value })
                        }
                        placeholder="Enter custom category name"
                        className="w-full rounded-lg border border-forest/50 bg-card px-3 py-2 text-sm font-semibold text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/15"
                      />
                    )}
                    {isDup && (
                      <p className="text-xs font-medium text-rose-700">
                        Duplicate category/table row. Pick a different table or merge quantities.
                      </p>
                    )}
                  </div>

                  {isTableRow && (
                    <div className="sm:col-span-3">
                      <label
                        htmlFor={`table-select-${row.id}`}
                        className="mb-2 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
                      >
                        VVIP Table No.
                      </label>
                      <select
                        id={`table-select-${row.id}`}
                        value={row.tableNumber}
                        onChange={(e) =>
                          handleUpdateRow(row.id, { tableNumber: e.target.value })
                        }
                        className="w-full cursor-pointer rounded-lg border border-amber-400/70 bg-amber-50/60 px-3 py-2 font-mono text-sm font-bold text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/15"
                      >
                        <option value="">Select Table...</option>
                        <optgroup label="N-Series (N-1 to N-20)">
                          {VVIP_TABLE_OPTIONS.filter((t) => t.startsWith('N-')).map(
                            (t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            )
                          )}
                        </optgroup>
                        <optgroup label="I-Series (I-1 to I-20)">
                          {VVIP_TABLE_OPTIONS.filter((t) => t.startsWith('I-')).map(
                            (t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            )
                          )}
                        </optgroup>
                      </select>
                    </div>
                  )}

                  <div className={isTableRow ? 'sm:col-span-3' : 'sm:col-span-4'}>
                    <label
                      htmlFor={`qty-input-${row.id}`}
                      className="mb-2 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
                    >
                      Pass Quantity
                    </label>
                    <input
                      id={`qty-input-${row.id}`}
                      type="number"
                      required
                      min={1}
                      max={5000}
                      value={row.quantity}
                      onChange={(e) =>
                        handleUpdateRow(row.id, {
                          quantity: Math.max(
                            0,
                            Number.parseInt(e.target.value || '0', 10)
                          ),
                        })
                      }
                      className="w-full rounded-lg border border-line bg-card px-3 py-2 font-mono text-sm font-bold text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/15"
                    />
                  </div>

                  <div className="flex justify-end pt-6 sm:col-span-1">
                    <button
                      type="button"
                      disabled={rows.length === 1}
                      onClick={() => handleRemoveRow(row.id)}
                      aria-label={`Remove category row ${idx + 1}`}
                      title="Remove Category Row"
                      className="min-h-[38px] min-w-[38px] cursor-pointer rounded-lg border border-line bg-card p-2 text-muted transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {showNamesBox && (
                  <div className="mt-3 border-t border-line/80 pt-3">
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor={`names-input-${row.id}`}
                        className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
                      >
                        {row.category.trim().toUpperCase().includes('CREATOR')
                          ? 'Optional Creator Names (Bulk: 1. Name, 2. Name, 3. Name)'
                          : 'Optional Guest Names (Bulk: 1. Name, 2. Name, 3. Name)'}
                      </label>
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            'rounded px-2 py-0.5 font-mono text-[10px] font-bold',
                            exceedsQty
                              ? 'bg-rose-100 text-rose-800'
                              : namedCount > 0
                              ? 'bg-forest-soft text-forest'
                              : 'bg-card text-muted ring-1 ring-line'
                          )}
                        >
                          {namedCount} / {row.quantity} named (optional)
                        </span>
                        {exceedsQty && (
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateRow(row.id, { quantity: namedCount })
                            }
                            className="cursor-pointer rounded bg-forest px-2 py-0.5 text-[10px] font-bold text-white hover:bg-accent-hover"
                          >
                            Sync Qty to {namedCount}
                          </button>
                        )}
                      </div>
                    </div>
                    <textarea
                      id={`names-input-${row.id}`}
                      rows={Math.min(6, Math.max(2, row.guestNamesText.split('\n').length))}
                      value={row.guestNamesText}
                      onChange={(e) =>
                        handleUpdateRow(row.id, { guestNamesText: e.target.value })
                      }
                      onKeyDown={(e) => handleGuestNamesKeyDown(row.id, e)}
                      onFocus={() => {
                        if (!row.guestNamesText) {
                          handleUpdateRow(row.id, { guestNamesText: '1. ' });
                        }
                      }}
                      onBlur={() => {
                        if (/^\s*1\.\s*$/.test(row.guestNamesText)) {
                          handleUpdateRow(row.id, { guestNamesText: '' });
                        }
                      }}
                      placeholder={'Leave blank if unnamed, or enter:\n1. Mr. Rajesh Sharma\n2. Ms. Sita Gurung\n3. Mr. Anil Thapa'}
                      className="w-full rounded-lg border border-line bg-card px-3 py-2 font-mono text-xs text-ink placeholder:text-faint focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/15"
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Quick VVIP Table Series Helpers + Add Row / Generate Submit */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-paper-deep/30 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Bulk VVIP Tables:
            </span>
            <label className="inline-flex items-center gap-1.5 text-xs text-ink">
              <span>Seats/Table</span>
              <input
                type="number"
                min={1}
                max={20}
                value={bulkTableSeats}
                onChange={(e) =>
                  setBulkTableSeats(
                    Math.max(1, Math.min(20, Number.parseInt(e.target.value || '1', 10)))
                  )
                }
                className="w-14 rounded border border-line bg-card px-2 py-1 font-mono text-xs font-bold text-ink"
              />
            </label>
            <button
              type="button"
              onClick={() => handleAddTableSeries('N', bulkTableSeats)}
              className="cursor-pointer rounded border border-amber-400/70 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-950 transition hover:bg-amber-100"
            >
              + Add N-1 to N-20
            </button>
            <button
              type="button"
              onClick={() => handleAddTableSeries('I', bulkTableSeats)}
              className="cursor-pointer rounded border border-amber-400/70 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-950 transition hover:bg-amber-100"
            >
              + Add I-1 to I-20
            </button>
          </div>
          <span className="text-[11px] text-muted">
            VVIP Table, VVIP Lounge &amp; Premium Lounge print &ldquo;Thank You for Purchasing&rdquo;.
          </span>
        </div>

        <div className="mt-3 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={handleAddRow}
            className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 self-start rounded-lg border border-line bg-card px-3.5 py-2 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add Category Row</span>
          </button>

          <button
            type="submit"
            disabled={generating || totalCount < 1 || duplicateCategories.size > 0}
            className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg bg-forest px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {generating ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Generating {totalCount.toLocaleString()} QR Passes...</span>
              </>
            ) : (
              <>
                <QrCode className="h-4 w-4" aria-hidden="true" />
                <span>
                  Generate {totalCount.toLocaleString()} Unique QR Passes
                </span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* Generated Batches History & Export Controls */}
      <section className="space-y-4">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-bold text-ink">
              Generated QR Batches ({batches.length})
            </h2>
            <p className="text-xs text-muted">
              Export as Mobile / Wallet Passes, A6 Lanyard Badges, 6-per-page A4
              cutting sheets (with photo), PNG ZIPs, audit CSV, or print-vendor token CSV.
            </p>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 self-start rounded-lg border border-line bg-card px-3 py-2 text-xs font-medium text-ink sm:self-auto">
            <input
              type="checkbox"
              checked={exportValidOnly}
              onChange={(e) => setExportValidOnly(e.target.checked)}
              className="h-4 w-4 cursor-pointer accent-forest"
            />
            <span>Export unused (valid) passes only</span>
          </label>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 rounded-lg border border-line bg-card py-12 text-sm text-muted">
            <Loader2
              className="h-4 w-4 animate-spin text-forest"
              aria-hidden="true"
            />
            <span>Loading generated QR batches...</span>
          </div>
        ) : batches.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line-strong bg-card p-10 text-center text-sm text-muted">
            No bulk QR batches generated for this event yet. Configure categories
            above to issue your first batch.
          </div>
        ) : (
          <div className="space-y-4">
            {batches.map((batch) => {
              const isBusy = busyBatchId === batch.batchId;
              const scanned = batch.scanStats?.scannedCount ?? 0;
              const valid =
                batch.scanStats?.validCount ??
                (batch.status === 'cancelled' ? 0 : batch.totalQuantity);
              const cancelled = batch.scanStats?.cancelledCount ?? 0;
              const activeTotal = Math.max(0, batch.totalQuantity - cancelled);
              const progressPct =
                activeTotal > 0
                  ? Math.min(100, Math.round((scanned / activeTotal) * 100))
                  : 0;
              const effectiveExportCount = exportValidOnly
                ? valid
                : batch.totalQuantity;
              const pdfChunks = buildChunkRanges(
                effectiveExportCount,
                PDF_CHUNK_SIZE
              );
              const zipChunks = buildChunkRanges(
                effectiveExportCount,
                ZIP_CHUNK_SIZE
              );

              const batchDefaultDesign: TicketDesignType =
                batch.ticketDesign === 'lanyard_badge'
                  ? 'lanyard_badge'
                  : 'mobile_pass';

              return (
                <div
                  key={batch.batchId}
                  className="rounded-lg border border-line bg-card p-5 shadow-2xs"
                >
                  <div className="border-b border-line pb-4">
                    {/* Top Row: Batch Identity (left) + Inspect / Cancel Controls (right) */}
                    <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-ink">
                            {batch.batchId}
                          </span>
                          <span
                            className={cn(
                              'rounded px-2 py-0.5 text-[10px] font-bold uppercase',
                              batch.status === 'active'
                                ? 'bg-forest-soft text-forest'
                                : 'bg-rose-100 text-rose-800'
                            )}
                          >
                            {batch.status}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded border border-line bg-paper px-2 py-0.5 font-mono text-[10px] font-semibold text-ink">
                            {batchDefaultDesign === 'lanyard_badge' ? (
                              <IdCard className="h-3 w-3 text-forest" aria-hidden="true" />
                            ) : (
                              <Smartphone className="h-3 w-3 text-forest" aria-hidden="true" />
                            )}
                            <span>
                              {batchDefaultDesign === 'lanyard_badge'
                                ? 'A6 Lanyard'
                                : 'Mobile Pass'}
                            </span>
                          </span>
                          <span className="rounded bg-paper-deep px-2 py-0.5 font-mono text-[11px] font-semibold text-ink">
                            {batch.totalQuantity.toLocaleString()} issued
                          </span>
                          <span
                            className={cn(
                              'rounded px-2 py-0.5 font-mono text-[11px] font-bold',
                              scanned > 0
                                ? 'bg-forest-soft text-forest'
                                : 'bg-paper-deep text-muted'
                            )}
                          >
                            {scanned.toLocaleString()} scanned ({progressPct}%)
                          </span>
                          {cancelled > 0 && (
                            <span className="rounded bg-rose-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-800">
                              {cancelled.toLocaleString()} cancelled
                            </span>
                          )}
                        </div>
                        <h3 className="mt-1.5 text-base font-semibold text-ink">
                          {batch.label}
                        </h3>
                        <p className="text-xs text-muted">
                          Created {formatDateTime(batch.createdAt)} by{' '}
                          {batch.createdByEmail}
                          {batch.notes ? ` | ${batch.notes}` : ''}
                        </p>

                        {/* Progress Bar */}
                        <div className="mt-3 max-w-md">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-deep">
                            <div
                              className="h-full rounded-full bg-forest transition-all duration-300"
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                          <div className="mt-1 flex justify-between gap-4 font-mono text-[10px] text-muted">
                            <span>{scanned.toLocaleString()} entered</span>
                            <span>{valid.toLocaleString()} remaining valid</span>
                          </div>
                        </div>
                      </div>

                      {/* Compact Lifecycle Actions */}
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void handleToggleInspectBatch(batch.batchId)
                          }
                          className={cn(
                            'inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition',
                            expandedBatchId === batch.batchId
                              ? 'border-forest/40 bg-forest-soft text-forest'
                              : 'border-line bg-paper text-ink hover:border-forest hover:text-forest'
                          )}
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Inspect Passes ({scanned})</span>
                          {expandedBatchId === batch.batchId ? (
                            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>

                        {batch.status === 'active' ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleCancelBatch(batch)}
                            className="inline-flex min-h-[38px] cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-rose-800 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <XCircle
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                            )}
                            <span>Cancel Batch</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDeleteBatch(batch)}
                            className="inline-flex min-h-[38px] cursor-pointer items-center gap-1 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-white transition hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <Trash2
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                            )}
                            <span>Delete Batch</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Full-Width Export Toolbar Row */}
                    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line/70 pt-3.5">
                      <span className="mr-1 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                        Export:
                      </span>

                      {pdfChunks.length === 0 && (
                        <>
                          <button
                            type="button"
                            disabled={
                              Boolean(exportingKey) || effectiveExportCount === 0
                            }
                            onClick={() =>
                              void handleExport({
                                batchId: batch.batchId,
                                format: 'mobile_pass',
                              })
                            }
                            title="Mobile / Wallet Pass PDF (1 card per page for single ticket, 4 passes per A4 page for 2+ tickets)"
                            className={cn(
                              'inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-50',
                              batchDefaultDesign === 'mobile_pass'
                                ? 'bg-forest text-white hover:bg-accent-hover'
                                : 'border border-forest/35 bg-forest-soft text-forest hover:border-forest'
                            )}
                          >
                            {exportingKey?.startsWith(
                              `${batch.batchId}:mobile_pass:ALL:`
                            ) ? (
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <Smartphone
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                            )}
                            <span>Mobile Pass PDF (4/pg A4)</span>
                          </button>

                          <button
                            type="button"
                            disabled={
                              Boolean(exportingKey) || effectiveExportCount === 0
                            }
                            onClick={() =>
                              void handleExport({
                                batchId: batch.batchId,
                                format: 'lanyard_badge',
                              })
                            }
                            title="Lanyard Hanging Badge PDF (4 passes per A4 page for 2+ tickets)"
                            className={cn(
                              'inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-50',
                              batchDefaultDesign === 'lanyard_badge'
                                ? 'bg-forest text-white hover:bg-accent-hover'
                                : 'border border-forest/35 bg-forest-soft text-forest hover:border-forest'
                            )}
                          >
                            {exportingKey?.startsWith(
                              `${batch.batchId}:lanyard_badge:ALL:`
                            ) ? (
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <IdCard
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                            )}
                            <span>Lanyard PDF (4/pg A4)</span>
                          </button>

                          <button
                            type="button"
                            disabled={
                              Boolean(exportingKey) || effectiveExportCount === 0
                            }
                            onClick={() =>
                              void handleExport({
                                batchId: batch.batchId,
                                format: 'grid_pdf',
                              })
                            }
                            title="A4 2x3 (6 photo passes per page) with cutting guides"
                            className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-paper px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-ink transition hover:border-forest hover:text-forest disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {exportingKey?.startsWith(
                              `${batch.batchId}:grid_pdf:ALL:`
                            ) ? (
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <Grid2x2
                                className="h-3.5 w-3.5 text-forest"
                                aria-hidden="true"
                              />
                            )}
                            <span>A4 Sheet (6/pg)</span>
                          </button>
                        </>
                      )}

                      {zipChunks.length === 0 && (
                        <button
                          type="button"
                          disabled={
                            Boolean(exportingKey) || effectiveExportCount === 0
                          }
                          onClick={() =>
                            void handleExport({
                              batchId: batch.batchId,
                              format: 'zip',
                            })
                          }
                          className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-paper px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-ink transition hover:border-forest hover:text-forest disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {exportingKey?.startsWith(
                            `${batch.batchId}:zip:ALL:`
                          ) ? (
                            <Loader2
                              className="h-3.5 w-3.5 animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <FileArchive
                              className="h-3.5 w-3.5 text-forest"
                              aria-hidden="true"
                            />
                          )}
                          <span>PNGs (.zip)</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={
                          Boolean(exportingKey) || effectiveExportCount === 0
                        }
                        onClick={() =>
                          void handleExport({
                            batchId: batch.batchId,
                            format: 'csv',
                            includeTokens: false,
                          })
                        }
                        title="Safe spreadsheet without raw secret QR tokens"
                        className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-paper px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-ink transition hover:border-forest hover:text-forest disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {exportingKey ===
                        `${batch.batchId}:csv:ALL::aud:0` ? (
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileSpreadsheet
                            className="h-3.5 w-3.5 text-forest"
                            aria-hidden="true"
                          />
                        )}
                        <span>Audit CSV</span>
                      </button>

                      <button
                        type="button"
                        disabled={
                          Boolean(exportingKey) || effectiveExportCount === 0
                        }
                        onClick={() =>
                          void handleExport({
                            batchId: batch.batchId,
                            format: 'csv',
                            includeTokens: true,
                          })
                        }
                        title="Includes raw cryptographic QR payload tokens for external print vendors"
                        className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-paper px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-ink transition hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {exportingKey ===
                        `${batch.batchId}:csv:ALL::tok:0` ? (
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <KeyRound
                            className="h-3.5 w-3.5 text-accent"
                            aria-hidden="true"
                          />
                        )}
                        <span>Vendor CSV</span>
                      </button>
                    </div>
                  </div>

                  {/* Safe Chunked Downloads for Large Batches (> 400 passes) */}
                  {(pdfChunks.length > 0 || zipChunks.length > 0) && (
                    <div className="mt-3 rounded-lg border border-line bg-paper-deep/40 p-3 text-xs">
                      <p className="font-semibold text-ink">
                        Large Batch Chunked Exports ({effectiveExportCount.toLocaleString()}{' '}
                        passes)
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted">
                        Split into safe server parts so large print files download
                        cleanly without timing out.
                      </p>
                      {pdfChunks.length > 0 && (
                        <div className="mt-2 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10px] font-semibold uppercase text-muted">
                              Mobile Pass PDF:
                            </span>
                            {pdfChunks.map((chunk) => (
                              <button
                                key={`mob-${chunk.offset}`}
                                type="button"
                                disabled={Boolean(exportingKey)}
                                onClick={() =>
                                  void handleExport({
                                    batchId: batch.batchId,
                                    format: 'mobile_pass',
                                    offset: chunk.offset,
                                    limit: chunk.limit,
                                  })
                                }
                                className="cursor-pointer rounded border border-forest/30 bg-forest-soft px-2 py-1 font-mono text-[11px] font-semibold text-forest hover:border-forest disabled:opacity-50"
                              >
                                {chunk.label}
                              </button>
                            ))}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10px] font-semibold uppercase text-muted">
                              A6 Lanyard PDF:
                            </span>
                            {pdfChunks.map((chunk) => (
                              <button
                                key={`lan-${chunk.offset}`}
                                type="button"
                                disabled={Boolean(exportingKey)}
                                onClick={() =>
                                  void handleExport({
                                    batchId: batch.batchId,
                                    format: 'lanyard_badge',
                                    offset: chunk.offset,
                                    limit: chunk.limit,
                                  })
                                }
                                className="cursor-pointer rounded border border-line bg-card px-2 py-1 font-mono text-[11px] font-semibold text-ink hover:border-forest disabled:opacity-50"
                              >
                                {chunk.label}
                              </button>
                            ))}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10px] font-semibold uppercase text-muted">
                              A4 Sheet (6/pg):
                            </span>
                            {pdfChunks.map((chunk) => (
                              <button
                                key={`grid-${chunk.offset}`}
                                type="button"
                                disabled={Boolean(exportingKey)}
                                onClick={() =>
                                  void handleExport({
                                    batchId: batch.batchId,
                                    format: 'grid_pdf',
                                    offset: chunk.offset,
                                    limit: chunk.limit,
                                  })
                                }
                                className="cursor-pointer rounded border border-line bg-card px-2 py-1 font-mono text-[11px] font-semibold text-ink hover:border-forest disabled:opacity-50"
                              >
                                {chunk.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {zipChunks.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] font-semibold uppercase text-muted">
                            PNG ZIP:
                          </span>
                          {zipChunks.map((chunk) => (
                            <button
                              key={`zip-${chunk.offset}`}
                              type="button"
                              disabled={Boolean(exportingKey)}
                              onClick={() =>
                                void handleExport({
                                  batchId: batch.batchId,
                                  format: 'zip',
                                  offset: chunk.offset,
                                  limit: chunk.limit,
                                })
                              }
                              className="cursor-pointer rounded border border-line bg-card px-2 py-1 font-mono text-[11px] font-semibold text-ink hover:border-forest disabled:opacity-50"
                            >
                              {chunk.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Per-Category Breakdown & Downloads */}
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {batch.categories.map((cat, catIdx) => {
                      const cStats = batch.scanStats?.byCategory?.[cat.category];
                      const cScanned = cStats?.scannedCount ?? 0;
                      const cCancelled = cStats?.cancelledCount ?? 0;
                      const cValid =
                        cStats?.validCount ??
                        (batch.status === 'cancelled' ? 0 : cat.quantity);
                      const cActive = Math.max(0, cat.quantity - cCancelled);
                      const cPct =
                        cActive > 0
                          ? Math.min(100, Math.round((cScanned / cActive) * 100))
                          : 0;
                      const cExportCount = exportValidOnly ? cValid : cat.quantity;
                      const cPdfChunks = buildChunkRanges(
                        cExportCount,
                        PDF_CHUNK_SIZE
                      );

                      return (
                        <div
                          key={`${batch.batchId}-${cat.category}-${catIdx}`}
                          className="flex flex-col justify-between gap-3 rounded-lg border border-line bg-paper-deep/30 p-3.5"
                        >
                          <div className="flex flex-col gap-2.5">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-bold text-ink">
                                  {cat.category}
                                </span>
                                <span className="rounded bg-card px-2 py-0.5 font-mono text-xs font-bold text-forest ring-1 ring-line">
                                  {cat.quantity.toLocaleString()} QR
                                </span>
                                <span
                                  className={cn(
                                    'rounded px-2 py-0.5 font-mono text-[11px] font-semibold',
                                    cScanned > 0
                                      ? 'bg-forest-soft text-forest'
                                      : 'bg-card text-muted ring-1 ring-line'
                                  )}
                                >
                                  {cScanned} scanned
                                </span>
                              </div>
                              <p className="mt-0.5 text-[11px] text-muted">
                                Ticket Code Prefix: {cat.codePrefix}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {cPdfChunks.length === 0 ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={
                                      Boolean(exportingKey) || cExportCount === 0
                                    }
                                    onClick={() =>
                                      void handleExport({
                                        batchId: batch.batchId,
                                        format: 'mobile_pass',
                                        category: cat.category,
                                      })
                                    }
                                    className={cn(
                                      'inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded px-2.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50',
                                      batchDefaultDesign === 'mobile_pass'
                                        ? 'bg-forest text-white hover:bg-accent-hover'
                                        : 'border border-forest/30 bg-forest-soft text-forest hover:border-forest'
                                    )}
                                  >
                                    <Smartphone
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    <span>Mobile</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={
                                      Boolean(exportingKey) || cExportCount === 0
                                    }
                                    onClick={() =>
                                      void handleExport({
                                        batchId: batch.batchId,
                                        format: 'lanyard_badge',
                                        category: cat.category,
                                      })
                                    }
                                    className={cn(
                                      'inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded px-2.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50',
                                      batchDefaultDesign === 'lanyard_badge'
                                        ? 'bg-forest text-white hover:bg-accent-hover'
                                        : 'border border-forest/30 bg-forest-soft text-forest hover:border-forest'
                                    )}
                                  >
                                    <IdCard
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    <span>Lanyard</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={
                                      Boolean(exportingKey) || cExportCount === 0
                                    }
                                    onClick={() =>
                                      void handleExport({
                                        batchId: batch.batchId,
                                        format: 'grid_pdf',
                                        category: cat.category,
                                      })
                                    }
                                    className="inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded border border-line bg-card px-2 py-1 text-[11px] font-semibold text-ink transition hover:border-forest hover:text-forest disabled:cursor-not-allowed disabled:opacity-50"
                                  >
                                    <Grid2x2
                                      className="h-3 w-3 text-forest"
                                      aria-hidden="true"
                                    />
                                    <span>A4</span>
                                  </button>
                                </>
                              ) : (
                                cPdfChunks.map((ch) => (
                                  <button
                                    key={`cat-pass-${ch.offset}`}
                                    type="button"
                                    disabled={Boolean(exportingKey)}
                                    onClick={() =>
                                      void handleExport({
                                        batchId: batch.batchId,
                                        format: batchDefaultDesign,
                                        category: cat.category,
                                        offset: ch.offset,
                                        limit: ch.limit,
                                      })
                                    }
                                    className="cursor-pointer rounded border border-forest/30 bg-forest-soft px-2 py-1 font-mono text-[10px] font-semibold text-forest hover:border-forest disabled:opacity-50"
                                  >
                                    {batchDefaultDesign === 'lanyard_badge'
                                      ? 'Lanyard'
                                      : 'Mobile'}{' '}
                                    {ch.label}
                                  </button>
                                ))
                              )}

                              {cExportCount <= ZIP_CHUNK_SIZE && (
                                <button
                                  type="button"
                                  disabled={
                                    Boolean(exportingKey) || cExportCount === 0
                                  }
                                  onClick={() =>
                                    void handleExport({
                                      batchId: batch.batchId,
                                      format: 'zip',
                                      category: cat.category,
                                    })
                                  }
                                  className="inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded border border-line bg-card px-2 py-1 text-[11px] font-semibold text-ink hover:border-forest hover:text-forest disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <FileArchive
                                    className="h-3 w-3 text-forest"
                                    aria-hidden="true"
                                  />
                                  <span>ZIP</span>
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="h-1 w-full overflow-hidden rounded-full bg-paper-deep">
                            <div
                              className="h-full rounded-full bg-forest transition-all duration-300"
                              style={{ width: `${cPct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Expanded Batch Pass Drill-Down */}
                  {expandedBatchId === batch.batchId && (
                    <div className="mt-4 rounded-lg border border-line bg-paper-deep/25 p-4">
                      <div className="flex flex-col justify-between gap-3 border-b border-line pb-3 sm:flex-row sm:items-center">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              { id: 'ALL', label: 'All' },
                              { id: 'used', label: 'Scanned' },
                              { id: 'valid', label: 'Remaining' },
                              { id: 'cancelled', label: 'Cancelled' },
                            ] as const
                          ).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setBatchTicketFilter(tab.id)}
                              className={cn(
                                'min-h-[32px] cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition',
                                batchTicketFilter === tab.id
                                  ? 'bg-forest text-white'
                                  : 'border border-line bg-card text-muted hover:text-ink'
                              )}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>

                        <div className="flex items-center gap-2">
                          <div className="relative">
                            <Search
                              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                              aria-hidden="true"
                            />
                            <input
                              type="text"
                              aria-label="Search passes in batch"
                              value={batchTicketSearch}
                              onChange={(e) =>
                                setBatchTicketSearch(e.target.value)
                              }
                              placeholder="Search Ticket No, guest, gate..."
                              className="w-52 rounded-lg border border-line bg-card py-1.5 pl-8 pr-2.5 text-xs text-ink placeholder:text-faint focus:border-forest focus:outline-none"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void handleToggleInspectBatch(batch.batchId, true)
                            }
                            className="inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded-lg border border-line bg-card px-2.5 py-1 text-[11px] font-semibold text-ink hover:border-forest"
                          >
                            <RefreshCw
                              className={cn(
                                'h-3 w-3',
                                loadingBatchTicketsId === batch.batchId &&
                                  'animate-spin'
                              )}
                              aria-hidden="true"
                            />
                            <span>Sync</span>
                          </button>
                        </div>
                      </div>

                      {loadingBatchTicketsId === batch.batchId &&
                      !(batchTicketsMap[batch.batchId]?.length) ? (
                        <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted">
                          <Loader2
                            className="h-4 w-4 animate-spin text-forest"
                            aria-hidden="true"
                          />
                          <span>Loading batch passes...</span>
                        </div>
                      ) : (
                        (() => {
                          const rawList = batchTicketsMap[batch.batchId] ?? [];
                          const q = batchTicketSearch.trim().toLowerCase();
                          const filtered = rawList.filter((t) => {
                            if (
                              batchTicketFilter !== 'ALL' &&
                              t.ticketStatus !== batchTicketFilter
                            ) {
                              return false;
                            }
                            if (!q) return true;
                            return (
                              t.ticketId.toLowerCase().includes(q) ||
                              t.guestName.toLowerCase().includes(q) ||
                              t.ticketCategory.toLowerCase().includes(q) ||
                              (t.gateName || t.gateId || '')
                                .toLowerCase()
                                .includes(q) ||
                              (t.checkedInByName || '').toLowerCase().includes(q)
                            );
                          });

                          if (filtered.length === 0) {
                            return (
                              <p className="py-6 text-center text-xs text-muted">
                                No passes match this filter in {batch.batchId}.
                              </p>
                            );
                          }

                          return (
                            <div className="mt-3 max-h-80 overflow-auto rounded-lg border border-line bg-card">
                              <table className="w-full text-left text-xs">
                                <thead className="sticky top-0 border-b border-line bg-paper-deep/90 text-[10px] font-semibold uppercase tracking-wider text-muted">
                                  <tr>
                                    <th className="px-3 py-2.5">Ticket Number</th>
                                    <th className="px-3 py-2.5">Guest Label</th>
                                    <th className="px-3 py-2.5">Category</th>
                                    <th className="px-3 py-2.5">Status</th>
                                    <th className="px-3 py-2.5">Gate Check-In</th>
                                    <th className="px-3 py-2.5 text-right">
                                      Actions
                                    </th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-line">
                                  {filtered.slice(0, 200).map((t) => (
                                    <tr
                                      key={t.ticketId}
                                      className="hover:bg-paper-deep/25"
                                    >
                                      <td className="px-3 py-2 font-mono font-semibold text-ink">
                                        {t.ticketId}
                                      </td>
                                      <td className="px-3 py-2 text-ink">
                                        {t.guestName}
                                      </td>
                                      <td className="px-3 py-2 text-muted">
                                        {t.ticketCategory}
                                      </td>
                                      <td className="px-3 py-2">
                                        <span
                                          className={cn(
                                            'inline-flex rounded px-2 py-0.5 text-[10px] font-bold uppercase',
                                            t.ticketStatus === 'used'
                                              ? 'bg-forest-soft text-forest'
                                              : t.ticketStatus === 'valid'
                                              ? 'bg-paper-deep text-ink-soft'
                                              : 'bg-rose-100 text-rose-800'
                                          )}
                                        >
                                          {t.ticketStatus === 'used'
                                            ? 'SCANNED'
                                            : t.ticketStatus.toUpperCase()}
                                        </span>
                                      </td>
                                      <td className="px-3 py-2 text-[11px] text-muted">
                                        {t.ticketStatus === 'used' &&
                                        t.checkedInAt ? (
                                          <span className="font-medium text-forest">
                                            {formatDateTime(t.checkedInAt)} |{' '}
                                            {t.gateName || t.gateId || 'Gate'} (
                                            {t.checkedInByName ||
                                              t.checkedInBy ||
                                              'Staff'}
                                            )
                                          </span>
                                        ) : t.ticketStatus === 'cancelled' ? (
                                          <span>Cancelled</span>
                                        ) : (
                                          <span>Not scanned yet</span>
                                        )}
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        <div className="inline-flex items-center gap-1.5">
                                            <button
                                              type="button"
                                              disabled={Boolean(exportingKey)}
                                              onClick={() =>
                                                void handleExport({
                                                  batchId: batch.batchId,
                                                  format: batchDefaultDesign,
                                                  ticketId: t.ticketId,
                                                })
                                              }
                                              title={`Download single pass (${batchDefaultDesign === 'lanyard_badge' ? 'A6 Lanyard' : 'Mobile Pass'})`}
                                              className="inline-flex cursor-pointer items-center gap-1 rounded border border-line bg-paper px-2 py-1 text-[10px] font-semibold text-ink hover:border-forest hover:text-forest disabled:opacity-50"
                                            >
                                              <Download
                                                className="h-3 w-3"
                                                aria-hidden="true"
                                              />
                                              <span>PDF</span>
                                            </button>
                                          {t.ticketStatus === 'valid' && (
                                            <button
                                              type="button"
                                              disabled={
                                                busyTicketId === t.ticketId
                                              }
                                              onClick={() =>
                                                handleCancelSingleTicket(
                                                  batch.batchId,
                                                  t
                                                )
                                              }
                                              title="Revoke this single pass"
                                              className="inline-flex cursor-pointer items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                                            >
                                              <XCircle
                                                className="h-3 w-3"
                                                aria-hidden="true"
                                              />
                                              <span>Revoke</span>
                                            </button>
                                          )}
                                        </div>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                              {filtered.length > 200 && (
                                <p className="border-t border-line bg-paper-deep/40 px-3 py-2 text-[11px] text-muted">
                                  Showing first 200 of {filtered.length} matching
                                  passes. Narrow your search or export Audit CSV
                                  for the complete list.
                                </p>
                              )}
                            </div>
                          );
                        })()
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Accessible Confirmation Dialog */}
      {confirmDialog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="qr-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-line bg-card p-6 shadow-xl">
            <h3
              id="qr-confirm-title"
              className="text-base font-bold text-ink"
            >
              {confirmDialog.title}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              {confirmDialog.description}
            </p>
            <div className="mt-6 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmDialog(null)}
                className="min-h-[40px] cursor-pointer rounded-lg border border-line bg-paper px-4 py-2 text-xs font-semibold text-ink hover:bg-paper-deep disabled:opacity-50"
              >
                Keep Unchanged
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => void executeConfirmDialog()}
                className={cn(
                  'inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50',
                  confirmDialog.tone === 'danger'
                    ? 'bg-rose-700 hover:bg-rose-800'
                    : 'bg-accent hover:bg-accent-hover'
                )}
              >
                {confirmBusy && (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                )}
                <span>{confirmDialog.confirmLabel}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
