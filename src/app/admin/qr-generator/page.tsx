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
  FileText,
  Loader2,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/lib/firebase/auth-context';
import type { PublicTicketRecord, QrBatchDocument } from '@/lib/ticketing/types';
import { cn } from '@/lib/utils';

interface CategoryRowDraft {
  id: string;
  category: string;
  categoryCustom: boolean;
  quantity: number;
  guestPrefix: string;
  prefixCustom: boolean;
}

type ExportFormat = 'ticket_pdf' | 'zip' | 'csv';

const CATEGORY_PRESETS = [
  'VIP LOUNGE',
  'TABLE ACCESS',
  'PREMIUM LOUNGE',
  'GENERAL',
  'GOLD',
  'SILVER',
  'MEDIA / PRESS',
  'STAFF / CREW',
] as const;

const GUEST_PREFIX_PRESETS = [
  'VIP Lounge Guest',
  'Table Access Guest',
  'Premium Lounge Guest',
  'General Guest',
  'VIP Guest',
  'Invited Guest',
  'Press Pass',
  'Crew Pass',
] as const;

const CATEGORY_DEFAULT_PREFIX: Record<string, string> = {
  'VIP LOUNGE': 'VIP Lounge Guest',
  'TABLE ACCESS': 'Table Access Guest',
  'PREMIUM LOUNGE': 'Premium Lounge Guest',
  GENERAL: 'General Guest',
  GOLD: 'VIP Guest',
  SILVER: 'General Guest',
  'MEDIA / PRESS': 'Press Pass',
  'STAFF / CREW': 'Crew Pass',
};

function createRowId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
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

export default function AdminQrGeneratorPage() {
  const { user } = useAuth();
  const [batches, setBatches] = useState<QrBatchDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [cancellingBatchId, setCancellingBatchId] = useState<string | null>(null);
  const [deletingBatchId, setDeletingBatchId] = useState<string | null>(null);
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);
  const [loadingBatchTicketsId, setLoadingBatchTicketsId] = useState<string | null>(null);
  const [batchTicketsMap, setBatchTicketsMap] = useState<Record<string, PublicTicketRecord[]>>({});
  const [batchTicketFilter, setBatchTicketFilter] = useState<'ALL' | 'used' | 'valid' | 'cancelled'>('ALL');
  const [batchTicketSearch, setBatchTicketSearch] = useState('');
  const [storageMode, setStorageMode] = useState<'firestore' | 'local_quota_fallback'>('firestore');
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const [batchLabel, setBatchLabel] = useState('Atif Aslam Live - Guest & Lounge Passes');
  const [batchNotes, setBatchNotes] = useState('');
  const [rows, setRows] = useState<CategoryRowDraft[]>(() => [
    {
      id: createRowId(),
      category: 'VIP LOUNGE',
      categoryCustom: false,
      quantity: 10,
      guestPrefix: 'VIP Lounge Guest',
      prefixCustom: false,
    },
  ]);

  const totalCount = useMemo(
    () => rows.reduce((sum, r) => sum + (Number.isFinite(r.quantity) ? Math.max(0, r.quantity) : 0), 0),
    [rows]
  );

  const getAuthHeaders = useCallback(async (): Promise<HeadersInit> => {
    const token = user ? await user.getIdToken() : undefined;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [user]);

  const loadBatches = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/qr-batches', {
        headers,
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({ ok: false, message: json?.error || 'Failed to load QR batches.' });
        return;
      }
      setBatches((json.batches as QrBatchDocument[]) ?? []);
      setStorageMode(
        json.storageMode === 'local_quota_fallback'
          ? 'local_quota_fallback'
          : 'firestore'
      );
    } catch {
      setFeedback({ ok: false, message: 'Network error loading generated QR batches.' });
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/admin/qr-batches', {
          headers,
          cache: 'no-store',
        });
        const json = await res.json();
        if (!active) return;
        if (res.ok) {
          setBatches((json.batches as QrBatchDocument[]) ?? []);
          setStorageMode(
            json.storageMode === 'local_quota_fallback'
              ? 'local_quota_fallback'
              : 'firestore'
          );
        } else {
          setFeedback({ ok: false, message: json?.error || 'Failed to load QR batches.' });
        }
      } catch {
        if (active) {
          setFeedback({ ok: false, message: 'Network error loading QR batches.' });
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [getAuthHeaders]);

  const handleAddRow = () => {
    setRows((prev) => [
      ...prev,
      {
        id: createRowId(),
        category: 'GENERAL',
        categoryCustom: false,
        quantity: 10,
        guestPrefix: 'General Guest',
        prefixCustom: false,
      },
    ]);
  };

  const handleRemoveRow = (id: string) => {
    setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.id !== id) : prev));
  };

  const handleUpdateRow = (id: string, patch: Partial<Omit<CategoryRowDraft, 'id'>>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const handleGenerateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const cleaned = rows.map((r) => ({
      category: r.category.trim(),
      quantity: Math.floor(Number(r.quantity) || 0),
      guestPrefix: r.guestPrefix.trim() || `${r.category.trim()} Guest`,
    }));

    if (cleaned.some((c) => c.category.length < 2 || c.quantity < 1)) {
      setFeedback({
        ok: false,
        message: 'Every category row needs a valid name (2+ characters) and quantity >= 1.',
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
          label: batchLabel.trim(),
          notes: batchNotes.trim() || undefined,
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
        message: `Generated ${json.generatedCount.toLocaleString()} unique Firestore-verified QR passes in batch ${json.batch.batchId}! All passes are immediately scannable at /scanner.`,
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

  const handleExport = async (
    batchId: string,
    format: ExportFormat,
    category?: string
  ) => {
    const key = `${batchId}:${format}:${category ?? 'ALL'}`;
    setExportingKey(key);
    setFeedback(null);

    try {
      const headers = await getAuthHeaders();
      const params = new URLSearchParams({ format });
      if (category) params.set('category', category);

      const res = await fetch(
        `/api/admin/qr-batches/${encodeURIComponent(batchId)}/export?${params.toString()}`,
        { headers }
      );

      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setFeedback({
          ok: false,
          message: json?.error || 'Export failed.',
        });
        return;
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename =
        match?.[1] ||
        `JAY-MEDIA-${batchId}-${category || 'ALL'}.${
          format === 'zip' ? 'zip' : format === 'csv' ? 'csv' : 'pdf'
        }`;

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error downloading QR export.',
      });
    } finally {
      setExportingKey(null);
    }
  };

  const handleToggleInspectBatch = async (batchId: string, forceRefresh = false) => {
    if (!forceRefresh && expandedBatchId === batchId) {
      setExpandedBatchId(null);
      return;
    }
    setExpandedBatchId(batchId);
    setBatchTicketSearch('');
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

  const handleCancelBatch = async (batch: QrBatchDocument) => {
    if (
      !window.confirm(
        `Cancel all unused QR passes in batch ${batch.batchId} (${batch.totalQuantity} total passes)? Scanners will reject them immediately.`
      )
    ) {
      return;
    }

    setCancellingBatchId(batch.batchId);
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

      setFeedback({
        ok: true,
        message: `Cancelled ${json.cancelledCount} valid QR passes in ${batch.batchId}.`,
      });
      await loadBatches();
    } catch {
      setFeedback({ ok: false, message: 'Network error cancelling batch.' });
    } finally {
      setCancellingBatchId(null);
    }
  };

  const handleDeleteBatch = async (batch: QrBatchDocument) => {
    if (
      !window.confirm(
        `Permanently delete cancelled batch ${batch.batchId} and all ${batch.totalQuantity.toLocaleString()} QR ticket records? This cannot be undone.`
      )
    ) {
      return;
    }

    setDeletingBatchId(batch.batchId);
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

      setFeedback({
        ok: true,
        message: `Deleted batch ${batch.batchId} and ${json.deletedTicketsCount.toLocaleString()} ticket records permanently.`,
      });
      await loadBatches();
    } catch {
      setFeedback({ ok: false, message: 'Network error deleting QR batch.' });
    } finally {
      setDeletingBatchId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-line pb-5 sm:flex-row sm:items-end">
        <div>
          <span className="eyebrow text-forest">Bulk Issuance &amp; Print Control</span>
          <h1 className="display mt-1 text-2xl font-bold text-ink sm:text-3xl">
            Bulk Guest QR Generator
          </h1>
          <p className="mt-1 text-sm text-muted">
            Choose categories and exact quantities to generate individual cryptographic QR passes
            saved directly to Firestore for live verification at gate scanners.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadBatches()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper px-3.5 py-2 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {storageMode === 'local_quota_fallback' && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900 sm:text-sm">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div>
            <strong>Local Testing Fallback Active:</strong> Firebase Firestore reached its Spark daily free-tier quota limit. Batches, scanners, bookings, and scans are temporarily stored locally on this server (`200 OK`) so you can continue ngrok testing until quota resets or Blaze billing is enabled.
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={cn(
            'flex items-center gap-2.5 rounded-xl border px-4 py-3 text-sm',
            feedback.ok
              ? 'border-forest/25 bg-forest-soft text-forest'
              : 'border-rose-200 bg-rose-50 text-rose-700'
          )}
        >
          {feedback.ok ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* Interactive Category & Quantity Batch Builder */}
      <form
        onSubmit={handleGenerateBatch}
        className="rounded-2xl border border-line bg-paper p-5 shadow-sm sm:p-6"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <QrCode className="h-5 w-5 text-forest" />
            <h2 className="text-base font-bold text-ink">
              Configure Categories &amp; Ticket Counts
            </h2>
          </div>
          <span className="rounded-full bg-forest-soft px-3 py-1 font-mono text-xs font-bold text-forest">
            Total to Generate: {totalCount.toLocaleString()} QR Passes
          </span>
        </div>

        <div className="mb-5 grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted">
              Batch Name / Label
            </label>
            <input
              type="text"
              required
              value={batchLabel}
              onChange={(e) => setBatchLabel(e.target.value)}
              placeholder="e.g. Atif Aslam Live - Lounge & General Batch"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted">
              Optional Notes
            </label>
            <input
              type="text"
              value={batchNotes}
              onChange={(e) => setBatchNotes(e.target.value)}
              placeholder="e.g. Printed passes for Gate 1-4 & VIP Hospitality"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>
        </div>

        {/* Dynamic Category Rows */}
        <div className="space-y-3">
          {rows.map((row, idx) => (
            <div
              key={row.id}
              className="grid items-start gap-3 rounded-xl border border-line bg-paper-deep/35 p-3.5 sm:grid-cols-12"
            >
              <div className="space-y-2 sm:col-span-4">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Category #{idx + 1}
                </label>
                <select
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
                        ...(!row.prefixCustom && CATEGORY_DEFAULT_PREFIX[val]
                          ? { guestPrefix: CATEGORY_DEFAULT_PREFIX[val] }
                          : {}),
                      });
                    }
                  }}
                  className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm font-semibold text-ink focus:border-forest focus:outline-none"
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
                    value={row.category}
                    onChange={(e) =>
                      handleUpdateRow(row.id, { category: e.target.value })
                    }
                    placeholder="Enter custom category name"
                    className="w-full rounded-lg border border-forest/50 bg-paper px-3 py-2 text-sm font-semibold text-ink focus:border-forest focus:outline-none"
                  />
                )}
              </div>

              <div className="sm:col-span-3">
                <label className="mb-2 block text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Ticket Quantity
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  max={5000}
                  value={row.quantity}
                  onChange={(e) =>
                    handleUpdateRow(row.id, {
                      quantity: Math.max(0, parseInt(e.target.value || '0', 10)),
                    })
                  }
                  className="w-full rounded-lg border border-line bg-paper px-3 py-2 font-mono text-sm font-bold text-ink focus:border-forest focus:outline-none"
                />
              </div>

              <div className="space-y-2 sm:col-span-4">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Guest Label Prefix
                </label>
                <select
                  value={row.prefixCustom ? '__CUSTOM__' : row.guestPrefix}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '__CUSTOM__') {
                      handleUpdateRow(row.id, {
                        prefixCustom: true,
                        guestPrefix: GUEST_PREFIX_PRESETS.includes(
                          row.guestPrefix as (typeof GUEST_PREFIX_PRESETS)[number]
                        )
                          ? ''
                          : row.guestPrefix,
                      });
                    } else {
                      handleUpdateRow(row.id, {
                        prefixCustom: false,
                        guestPrefix: val,
                      });
                    }
                  }}
                  className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:outline-none"
                >
                  {GUEST_PREFIX_PRESETS.map((preset) => (
                    <option key={preset} value={preset}>
                      {preset}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Custom Label Prefix...</option>
                </select>
                {row.prefixCustom && (
                  <input
                    type="text"
                    value={row.guestPrefix}
                    onChange={(e) =>
                      handleUpdateRow(row.id, { guestPrefix: e.target.value })
                    }
                    placeholder="Enter custom guest label prefix"
                    className="w-full rounded-lg border border-forest/50 bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:outline-none"
                  />
                )}
              </div>

              <div className="flex justify-end pt-6 sm:col-span-1">
                <button
                  type="button"
                  disabled={rows.length === 1}
                  onClick={() => handleRemoveRow(row.id)}
                  title="Remove Category Row"
                  className="rounded-lg border border-line bg-paper p-2 text-muted transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={handleAddRow}
            className="inline-flex items-center gap-1.5 self-start rounded-lg border border-line bg-paper px-3.5 py-2 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Category Row</span>
          </button>

          <button
            type="submit"
            disabled={generating || totalCount < 1}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-forest px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {generating ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Generating {totalCount.toLocaleString()} QR Passes...</span>
              </>
            ) : (
              <>
                <QrCode className="h-4 w-4" />
                <span>Generate {totalCount.toLocaleString()} Unique QR Passes</span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* Generated Batches History & Export Controls */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-ink">
            Generated QR Batches ({batches.length})
          </h2>
          <p className="text-xs text-muted">
            Export as Individual Pass PDF, PNG ZIP + Manifest, or CSV
          </p>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-line bg-paper py-12 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-forest" />
            <span>Loading generated QR batches...</span>
          </div>
        ) : batches.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-paper p-10 text-center text-sm text-muted">
            No bulk QR batches generated yet. Select categories and quantities above to generate
            your first batch.
          </div>
        ) : (
          <div className="space-y-4">
            {batches.map((batch) => {
              const isCancelling = cancellingBatchId === batch.batchId;
              const isDeleting = deletingBatchId === batch.batchId;

              return (
                <div
                  key={batch.batchId}
                  className="rounded-2xl border border-line bg-paper p-5 shadow-sm"
                >
                  <div className="flex flex-col justify-between gap-4 border-b border-line pb-4 lg:flex-row lg:items-center">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-ink">
                          {batch.batchId}
                        </span>
                        <span
                          className={cn(
                            'rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase',
                            batch.status === 'active'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-700'
                          )}
                        >
                          {batch.status}
                        </span>
                        <span className="rounded-full bg-forest-soft px-2.5 py-0.5 font-mono text-[11px] font-bold text-forest">
                          {batch.totalQuantity.toLocaleString()} passes
                        </span>
                        <span
                          className={cn(
                            'rounded-full px-2.5 py-0.5 font-mono text-[11px] font-bold',
                            (batch.scanStats?.scannedCount ?? 0) > 0
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-paper-deep text-muted'
                          )}
                        >
                          {batch.scanStats?.scannedCount ?? 0} / {batch.totalQuantity} scanned
                        </span>
                      </div>
                      <h3 className="mt-1 text-base font-semibold text-ink">
                        {batch.label}
                      </h3>
                      <p className="text-xs text-muted">
                        Created {formatDateTime(batch.createdAt)} by {batch.createdByEmail}
                        {batch.notes ? ` • ${batch.notes}` : ''}
                      </p>
                    </div>

                    {/* Full-Batch Export Buttons */}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleToggleInspectBatch(batch.batchId)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition',
                          expandedBatchId === batch.batchId
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border-line bg-paper text-ink hover:border-forest hover:text-forest'
                        )}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>
                          View Scanned ({batch.scanStats?.scannedCount ?? 0})
                        </span>
                        {expandedBatchId === batch.batchId ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(exportingKey)}
                        onClick={() => void handleExport(batch.batchId, 'ticket_pdf')}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-forest px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-accent-hover disabled:opacity-50"
                      >
                        {exportingKey === `${batch.batchId}:ticket_pdf:ALL` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileText className="h-3.5 w-3.5" />
                        )}
                        <span>Download Tickets PDF (All)</span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(exportingKey)}
                        onClick={() => void handleExport(batch.batchId, 'zip')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:opacity-50"
                      >
                        {exportingKey === `${batch.batchId}:zip:ALL` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileArchive className="h-3.5 w-3.5 text-forest" />
                        )}
                        <span>PNGs + CSV (.zip)</span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(exportingKey)}
                        onClick={() => void handleExport(batch.batchId, 'csv')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:opacity-50"
                      >
                        {exportingKey === `${batch.batchId}:csv:ALL` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileSpreadsheet className="h-3.5 w-3.5 text-forest" />
                        )}
                        <span>CSV</span>
                      </button>

                      {batch.status === 'active' ? (
                        <button
                          type="button"
                          disabled={isCancelling}
                          onClick={() => void handleCancelBatch(batch)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                        >
                          {isCancelling ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5" />
                          )}
                          <span>Cancel Batch</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleDeleteBatch(batch)}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50"
                        >
                          {isDeleting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                          <span>Delete Batch</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Per-Category Breakdown & Individual Category Downloads */}
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {batch.categories.map((cat) => (
                      <div
                        key={cat.category}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-line bg-paper-deep/30 p-3.5 sm:flex-row sm:items-center"
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-ink">
                              {cat.category}
                            </span>
                            <span className="rounded bg-paper px-2 py-0.5 font-mono text-xs font-bold text-forest ring-1 ring-line">
                              {cat.quantity.toLocaleString()} QR
                            </span>
                            <span
                              className={cn(
                                'rounded px-2 py-0.5 font-mono text-[11px] font-semibold',
                                (batch.scanStats?.byCategory?.[cat.category]?.scannedCount ?? 0) > 0
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-paper text-muted ring-1 ring-line'
                              )}
                            >
                              {batch.scanStats?.byCategory?.[cat.category]?.scannedCount ?? 0} scanned
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-muted">
                            Prefix: {cat.guestPrefix} ({cat.codePrefix})
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={Boolean(exportingKey)}
                            onClick={() =>
                              void handleExport(batch.batchId, 'ticket_pdf', cat.category)
                            }
                            title="Download Individual Pass PDF for this category"
                            className="inline-flex items-center gap-1 rounded-md bg-forest px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-accent-hover disabled:opacity-50"
                          >
                            {exportingKey ===
                            `${batch.batchId}:ticket_pdf:${cat.category}` ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Download className="h-3 w-3" />
                            )}
                            <span>Download PDF</span>
                          </button>

                          <button
                            type="button"
                            disabled={Boolean(exportingKey)}
                            onClick={() =>
                              void handleExport(batch.batchId, 'zip', cat.category)
                            }
                            title="Download PNG QR codes ZIP for this category"
                            className="inline-flex items-center gap-1 rounded-md border border-line bg-paper px-2 py-1 text-[11px] font-semibold text-ink hover:border-forest hover:text-forest disabled:opacity-50"
                          >
                            {exportingKey === `${batch.batchId}:zip:${cat.category}` ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <FileArchive className="h-3 w-3 text-forest" />
                            )}
                            <span>ZIP</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Expanded Batch Pass & Scan Status Drill-Down */}
                  {expandedBatchId === batch.batchId && (
                    <div className="mt-4 rounded-xl border border-line bg-paper-deep/25 p-4">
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
                                'rounded-lg px-2.5 py-1 text-[11px] font-semibold transition',
                                batchTicketFilter === tab.id
                                  ? 'bg-forest text-white'
                                  : 'border border-line bg-paper text-muted hover:text-ink'
                              )}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>

                        <div className="flex items-center gap-2">
                          <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                            <input
                              type="text"
                              value={batchTicketSearch}
                              onChange={(e) => setBatchTicketSearch(e.target.value)}
                              placeholder="Search Ticket No, guest, gate..."
                              className="w-48 rounded-lg border border-line bg-paper py-1 pl-8 pr-2.5 text-xs text-ink placeholder:text-faint focus:border-forest focus:outline-none"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleToggleInspectBatch(batch.batchId, true)}
                            className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1 text-[11px] font-semibold text-ink hover:border-forest"
                          >
                            <RefreshCw
                              className={cn(
                                'h-3 w-3',
                                loadingBatchTicketsId === batch.batchId && 'animate-spin'
                              )}
                            />
                            <span>Sync</span>
                          </button>
                        </div>
                      </div>

                      {loadingBatchTicketsId === batch.batchId &&
                      !(batchTicketsMap[batch.batchId]?.length) ? (
                        <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted">
                          <Loader2 className="h-4 w-4 animate-spin text-forest" />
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
                              (t.gateName || t.gateId || '').toLowerCase().includes(q) ||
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
                            <div className="mt-3 max-h-72 overflow-auto rounded-lg border border-line bg-paper">
                              <table className="w-full text-left text-xs">
                                <thead className="sticky top-0 border-b border-line bg-paper-deep/90 text-[10px] font-semibold uppercase tracking-wider text-muted">
                                  <tr>
                                    <th className="px-3 py-2">Ticket Number</th>
                                    <th className="px-3 py-2">Guest Label</th>
                                    <th className="px-3 py-2">Category</th>
                                    <th className="px-3 py-2">Status</th>
                                    <th className="px-3 py-2">Gate Check-In Details</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-line">
                                  {filtered.slice(0, 200).map((t) => (
                                    <tr key={t.ticketId}>
                                      <td className="px-3 py-2 font-mono font-semibold text-ink">
                                        {t.ticketId}
                                      </td>
                                      <td className="px-3 py-2 text-ink">{t.guestName}</td>
                                      <td className="px-3 py-2 text-muted">{t.ticketCategory}</td>
                                      <td className="px-3 py-2">
                                        <span
                                          className={cn(
                                            'inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase',
                                            t.ticketStatus === 'used'
                                              ? 'bg-emerald-100 text-emerald-800'
                                              : t.ticketStatus === 'valid'
                                              ? 'bg-slate-100 text-slate-700'
                                              : 'bg-rose-100 text-rose-700'
                                          )}
                                        >
                                          {t.ticketStatus === 'used'
                                            ? 'SCANNED'
                                            : t.ticketStatus.toUpperCase()}
                                        </span>
                                      </td>
                                      <td className="px-3 py-2 text-[11px] text-muted">
                                        {t.ticketStatus === 'used' && t.checkedInAt ? (
                                          <span className="font-medium text-emerald-800">
                                            {formatDateTime(t.checkedInAt)} •{' '}
                                            {t.gateName || t.gateId || 'Gate'} (
                                            {t.checkedInByName || t.checkedInBy || 'Staff'})
                                          </span>
                                        ) : t.ticketStatus === 'cancelled' ? (
                                          <span>Cancelled</span>
                                        ) : (
                                          <span>Not scanned yet</span>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                              {filtered.length > 200 && (
                                <p className="border-t border-line bg-paper-deep/40 px-3 py-2 text-[11px] text-muted">
                                  Showing first 200 of {filtered.length} matching passes. Use search or CSV export for full view.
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
    </div>
  );
}
