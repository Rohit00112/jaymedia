'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  DoorOpen,
  Download,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Ticket,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/lib/firebase/auth-context';
import { getFirebaseDb } from '@/lib/firebase/client';
import { DEFAULT_CONCERT_EVENT_ID } from '@/lib/ticketing/seed';
import {
  TICKETING_COLLECTIONS,
  type GateMonitoringStats,
  type PublicTicketRecord,
  type ScanLogDocument,
  type ScanResultType,
} from '@/lib/ticketing/types';
import { cn } from '@/lib/utils';

type LogFilter = 'ALL' | ScanResultType;

interface EventOption {
  slug: string;
  title: string;
}

const EMPTY_STATS: GateMonitoringStats = {
  totalTicketsIssued: 0,
  totalGuestsCheckedIn: 0,
  remainingGuests: 0,
  totalCancelledTickets: 0,
  totalScanAttempts: 0,
  rejectedScans: 0,
  duplicateScanAttempts: 0,
  checkInRatePercent: 0,
  recentEntries5m: 0,
  recentEntries15m: 0,
  entriesPerMinute: 0,
  timelineBuckets: [],
  entriesByGate: [],
  entriesByScanner: [],
  entriesByCategory: [],
};

function formatLogTime(iso?: string | null): string {
  if (!iso) return 'Not available';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-NP', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatRelativeTime(iso?: string | null): string {
  if (!iso) return 'No scans yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  return formatLogTime(iso);
}

function escapeCsvCell(value: string | number | null | undefined): string {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob([`${lines.join('\n')}\n`], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function getScanResultLabel(result: ScanResultType): string {
  switch (result) {
    case 'SUCCESS':
      return 'ACCEPTED';
    case 'ALREADY_USED':
      return 'ALREADY SCANNED';
    case 'WRONG_EVENT':
      return 'WRONG EVENT';
    case 'CANCELLED':
      return 'CANCELLED';
    case 'INVALID':
      return 'INVALID';
    case 'ERROR':
      return 'ERROR';
  }
}

export default function AdminMonitoringPage() {
  const { user, loading: authLoading } = useAuth();

  const [events, setEvents] = useState<EventOption[]>([
    { slug: DEFAULT_CONCERT_EVENT_ID, title: 'Atif Aslam Live in Nepal' },
  ]);
  const [selectedEventId, setSelectedEventId] = useState<string>(
    DEFAULT_CONCERT_EVENT_ID
  );

  const [stats, setStats] = useState<GateMonitoringStats>(EMPTY_STATS);
  const [scanLogs, setScanLogs] = useState<ScanLogDocument[]>([]);
  const [scannedTickets, setScannedTickets] = useState<PublicTicketRecord[]>([]);
  const [storageMode, setStorageMode] = useState<'firestore' | 'local_quota_fallback'>(
    'firestore'
  );
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string>('');
  const [livePushActive, setLivePushActive] = useState(false);
  const [syncPaused, setSyncPaused] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Scanned tickets filters
  const [ticketSearch, setTicketSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  // Audit log filters
  const [logFilter, setLogFilter] = useState<LogFilter>('ALL');
  const [logSearch, setLogSearch] = useState('');
  const [logGateFilter, setLogGateFilter] = useState('ALL');
  const [logScannerFilter, setLogScannerFilter] = useState('ALL');

  // Ticket lookup tool
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupResults, setLookupResults] = useState<{
    tickets: PublicTicketRecord[];
    scanLogs: ScanLogDocument[];
  } | null>(null);
  const [cancellingTicket, setCancellingTicket] =
    useState<PublicTicketRecord | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);

  const fetchingRef = useRef(false);

  // Load event list
  useEffect(() => {
    if (!user) return;
    let active = true;
    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/events?all=1', {
          headers: { Authorization: `Bearer ${token}` },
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
        // Keep default event
      }
    })();
    return () => {
      active = false;
    };
  }, [user]);

  // Close ticket cancel confirm modal on Escape
  useEffect(() => {
    if (!cancellingTicket) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !cancelBusy) {
        setCancellingTicket(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancellingTicket, cancelBusy]);

  const fetchSnapshot = useCallback(
    async (opts?: { manual?: boolean }) => {
      if (!user) return;
      if (fetchingRef.current && !opts?.manual) return;

      fetchingRef.current = true;
      if (opts?.manual) setSyncing(true);

      try {
        const token = await user.getIdToken();
        const qs = selectedEventId
          ? `?eventId=${encodeURIComponent(selectedEventId)}`
          : '';
        const res = await fetch(`/api/admin/ticketing/monitoring${qs}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(
            typeof json?.error === 'string'
              ? json.error
              : 'Unable to load monitoring metrics.'
          );
          return;
        }
        if (json?.stats) {
          setStats(json.stats as GateMonitoringStats);
        }
        setScanLogs((json.recentLogs as ScanLogDocument[]) ?? []);
        setScannedTickets((json.scannedTickets as PublicTicketRecord[]) ?? []);
        setStorageMode(
          json?.storageMode === 'local_quota_fallback'
            ? 'local_quota_fallback'
            : 'firestore'
        );
        setLastUpdatedAt(
          typeof json?.lastUpdatedAt === 'string'
            ? json.lastUpdatedAt
            : new Date().toISOString()
        );
        setError(null);
      } catch {
        setError('Network error loading monitoring data.');
      } finally {
        fetchingRef.current = false;
        setLoading(false);
        setSyncing(false);
      }
    },
    [user, selectedEventId]
  );

  // Adaptive polling: 15s safety net when single-doc push is active, 5s when polling-only, 0 when paused
  const effectiveLivePush = !syncPaused && livePushActive;

  useEffect(() => {
    if (authLoading || !user) return;

    queueMicrotask(() => {
      void fetchSnapshot();
    });
    if (syncPaused) return;

    const pollIntervalMs = effectiveLivePush ? 15_000 : 5_000;
    const intervalId = window.setInterval(() => {
      if (
        typeof document === 'undefined' ||
        document.visibilityState === 'visible'
      ) {
        void fetchSnapshot();
      }
    }, pollIntervalMs);

    const handleWakeup = () => {
      if (
        typeof document === 'undefined' ||
        document.visibilityState === 'visible'
      ) {
        void fetchSnapshot();
      }
    };

    window.addEventListener('focus', handleWakeup);
    document.addEventListener('visibilitychange', handleWakeup);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', handleWakeup);
      document.removeEventListener('visibilitychange', handleWakeup);
    };
  }, [authLoading, user, fetchSnapshot, effectiveLivePush, syncPaused]);

  // Single-document Firestore push listener on `monitoringStats/{eventId}` (1 read per update)
  useEffect(() => {
    if (authLoading || !user || syncPaused) {
      return;
    }

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let firstEmission = true;

    const scheduleRefresh = () => {
      setLivePushActive(true);
      if (firstEmission) {
        firstEmission = false;
        return;
      }
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void fetchSnapshot();
      }, 2500);
    };

    try {
      const db = getFirebaseDb();
      const unsub = onSnapshot(
        doc(db, TICKETING_COLLECTIONS.MONITORING_STATS, selectedEventId),
        scheduleRefresh,
        () => setLivePushActive(false)
      );

      return () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        unsub();
      };
    } catch {
      return undefined;
    }
  }, [authLoading, user, selectedEventId, syncPaused, fetchSnapshot]);

  const handleReconcileStats = async () => {
    if (!user) return;
    setReconciling(true);
    setActionMessage(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/admin/ticketing/monitoring', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'reconcile',
          eventId: selectedEventId,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionMessage({
          ok: false,
          message: json?.error || 'Failed to recalculate monitoring totals.',
        });
        return;
      }
      if (json?.stats) setStats(json.stats as GateMonitoringStats);
      setScanLogs((json.recentLogs as ScanLogDocument[]) ?? []);
      setScannedTickets((json.scannedTickets as PublicTicketRecord[]) ?? []);
      setLastUpdatedAt(
        typeof json?.lastUpdatedAt === 'string'
          ? json.lastUpdatedAt
          : new Date().toISOString()
      );
      setActionMessage({
        ok: true,
        message: 'Recalculated all event totals cleanly from source tickets and scan logs.',
      });
    } catch {
      setActionMessage({
        ok: false,
        message: 'Network error recalculating monitoring totals.',
      });
    } finally {
      setReconciling(false);
    }
  };

  const handleTicketLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = lookupQuery.trim();
    if (!q || !user) return;
    setLookupLoading(true);
    setActionMessage(null);
    try {
      const token = await user.getIdToken();
      const params = new URLSearchParams({
        eventId: selectedEventId,
        ticketLookup: q,
      });
      const res = await fetch(
        `/api/admin/ticketing/monitoring?${params.toString()}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionMessage({
          ok: false,
          message: json?.error || 'Ticket lookup failed.',
        });
        return;
      }
      setLookupResults({
        tickets: (json.tickets as PublicTicketRecord[]) ?? [],
        scanLogs: (json.scanLogs as ScanLogDocument[]) ?? [],
      });
    } catch {
      setActionMessage({
        ok: false,
        message: 'Network error looking up ticket.',
      });
    } finally {
      setLookupLoading(false);
    }
  };

  const handleConfirmCancelTicket = async () => {
    if (!cancellingTicket || !user) return;
    setCancelBusy(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/admin/ticketing/monitoring', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'cancel_ticket',
          ticketId: cancellingTicket.ticketId,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionMessage({
          ok: false,
          message: json?.error || 'Failed to cancel pass.',
        });
        return;
      }
      setActionMessage({
        ok: true,
        message: `Revoked pass ${cancellingTicket.ticketId}. Scanners will now deny entry.`,
      });
      setLookupResults((prev) =>
        prev
          ? {
              ...prev,
              tickets: prev.tickets.map((t) =>
                t.ticketId === cancellingTicket.ticketId
                  ? (json.ticket as PublicTicketRecord)
                  : t
              ),
            }
          : prev
      );
      setCancellingTicket(null);
      await fetchSnapshot({ manual: true });
    } catch {
      setActionMessage({
        ok: false,
        message: 'Network error cancelling pass.',
      });
    } finally {
      setCancelBusy(false);
    }
  };

  const scannedCategories = useMemo(() => {
    const cats = new Set<string>();
    for (const t of scannedTickets) {
      if (t.ticketCategory) cats.add(t.ticketCategory);
    }
    return ['ALL', ...Array.from(cats).sort()];
  }, [scannedTickets]);

  const filteredScannedTickets = useMemo(() => {
    const q = ticketSearch.trim().toLowerCase();
    return scannedTickets.filter((t) => {
      if (categoryFilter !== 'ALL' && t.ticketCategory !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        t.ticketId.toLowerCase().includes(q) ||
        t.guestName.toLowerCase().includes(q) ||
        t.bookingId.toLowerCase().includes(q) ||
        (t.batchId || '').toLowerCase().includes(q) ||
        (t.gateName || t.gateId || '').toLowerCase().includes(q) ||
        (t.checkedInByName || t.checkedInBy || '').toLowerCase().includes(q) ||
        t.customerName.toLowerCase().includes(q)
      );
    });
  }, [scannedTickets, ticketSearch, categoryFilter]);

  const logGateOptions = useMemo(() => {
    const set = new Set<string>();
    for (const g of stats.entriesByGate) set.add(g.gateId);
    for (const l of scanLogs) if (l.gateId) set.add(l.gateId);
    return ['ALL', ...Array.from(set).sort()];
  }, [stats.entriesByGate, scanLogs]);

  const logScannerOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of stats.entriesByScanner) {
      map.set(s.scannerId, `${s.scannerName} (${s.scannerId})`);
    }
    for (const l of scanLogs) {
      if (l.scannerId && !map.has(l.scannerId)) {
        map.set(l.scannerId, `${l.scannerName || l.scannerId} (${l.scannerId})`);
      }
    }
    return Array.from(map.entries());
  }, [stats.entriesByScanner, scanLogs]);

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return scanLogs.filter((l) => {
      if (logFilter !== 'ALL' && l.scanResult !== logFilter) return false;
      if (logGateFilter !== 'ALL' && l.gateId !== logGateFilter) return false;
      if (logScannerFilter !== 'ALL' && l.scannerId !== logScannerFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (l.ticketId || '').toLowerCase().includes(q) ||
        (l.guestName || '').toLowerCase().includes(q) ||
        (l.gateName || l.gateId || '').toLowerCase().includes(q) ||
        (l.scannerName || l.scannerId || '').toLowerCase().includes(q) ||
        (l.rejectionReason || '').toLowerCase().includes(q)
      );
    });
  }, [scanLogs, logFilter, logGateFilter, logScannerFilter, logSearch]);

  // Recent anomaly detection (duplicates or cancelled attempts in last 15 minutes from last sync)
  const recentAnomalies = useMemo(() => {
    const anchorMs = lastUpdatedAt ? Date.parse(lastUpdatedAt) : 0;
    if (!anchorMs || Number.isNaN(anchorMs)) {
      return { dupCount: 0, cancelledCount: 0, total: 0 };
    }
    const cutoff = anchorMs - 15 * 60 * 1000;
    let dupCount = 0;
    let cancelledCount = 0;
    for (const l of scanLogs) {
      const ts = Date.parse(l.timestamp);
      if (Number.isNaN(ts) || ts < cutoff) continue;
      if (l.scanResult === 'ALREADY_USED') dupCount += 1;
      else if (l.scanResult === 'CANCELLED') cancelledCount += 1;
    }
    return { dupCount, cancelledCount, total: dupCount + cancelledCount };
  }, [scanLogs, lastUpdatedAt]);

  const activeIssued = Math.max(
    0,
    stats.totalTicketsIssued - stats.totalCancelledTickets
  );
  const checkInPct =
    stats.checkInRatePercent ??
    (activeIssued > 0
      ? Math.round((stats.totalGuestsCheckedIn / activeIssued) * 1000) / 10
      : 0);

  const timelineBuckets = stats.timelineBuckets ?? [];
  const maxBucketTotal = Math.max(
    1,
    ...timelineBuckets.map((b) => b.accepted + b.duplicate + b.rejected)
  );
  const hasTimelineActivity = timelineBuckets.some(
    (b) => b.accepted + b.duplicate + b.rejected > 0
  );

  const handleExportAttendanceCsv = () => {
    downloadCsvFile(
      `JAY-MEDIA-${selectedEventId}-Attendance.csv`,
      [
        'Checked In At',
        'Ticket ID',
        'Guest Name',
        'Category',
        'Source ID',
        'Source Label',
        'Gate',
        'Scanner Staff',
      ],
      filteredScannedTickets.map((t) => [
        t.checkedInAt || '',
        t.ticketId,
        t.guestName,
        t.ticketCategory,
        t.batchId || t.bookingId,
        t.customerName,
        t.gateName || t.gateId || '',
        t.checkedInByName || t.checkedInBy || '',
      ])
    );
  };

  const handleExportAuditLogsCsv = () => {
    downloadCsvFile(
      `JAY-MEDIA-${selectedEventId}-ScanAuditLog.csv`,
      [
        'Timestamp',
        'Result',
        'Ticket ID',
        'Guest Name',
        'Category',
        'Gate ID',
        'Gate Name',
        'Scanner ID',
        'Scanner Name',
        'Details',
      ],
      filteredLogs.map((l) => [
        l.timestamp,
        getScanResultLabel(l.scanResult),
        l.ticketId || '',
        l.guestName || '',
        l.ticketCategory || '',
        l.gateId,
        l.gateName,
        l.scannerId,
        l.scannerName,
        l.rejectionReason || 'Entry authorized cleanly.',
      ])
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-line pb-5 lg:flex-row lg:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="eyebrow text-forest">Live Entry Telemetry</span>
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded px-2.5 py-0.5 text-[10px] font-bold uppercase',
                syncPaused
                  ? 'bg-paper-deep text-muted'
                  : 'bg-forest-soft text-forest'
              )}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  syncPaused ? 'bg-muted' : 'animate-pulse bg-forest'
                )}
              />
              <Activity className="h-3 w-3" aria-hidden="true" />
              {syncPaused
                ? 'Sync Paused'
                : effectiveLivePush
                ? 'Live Push (1-Doc)'
                : 'Live Sync (5s)'}
            </span>
            <span className="rounded bg-paper-deep px-2 py-0.5 font-mono text-[10px] font-semibold text-muted">
              {storageMode === 'local_quota_fallback'
                ? 'Local Fallback'
                : 'Firestore'}
            </span>
            {lastUpdatedAt && (
              <span className="font-mono text-[10px] text-muted">
                Updated {formatLogTime(lastUpdatedAt)}
              </span>
            )}
          </div>
          <h1 className="display mt-1 text-2xl font-bold text-ink sm:text-3xl">
            Real-Time Gate Monitoring
          </h1>
          <p className="mt-1 text-sm text-muted">
            Track stadium attendance velocity, per-gate throughput, scanner
            health, duplicate entry attempts, and pass lookup across all entry
            lanes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="monitoring-event-select">
            Select Event
          </label>
          <select
            id="monitoring-event-select"
            value={selectedEventId}
            onChange={(e) => {
              setSelectedEventId(e.target.value);
              setLookupResults(null);
            }}
            className="min-h-[38px] cursor-pointer rounded-lg border border-line bg-card px-3 py-1.5 text-xs font-semibold text-ink focus:border-forest focus:outline-none"
          >
            {events.map((ev) => (
              <option key={ev.slug} value={ev.slug}>
                {ev.title}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setSyncPaused((p) => !p)}
            className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest"
          >
            {syncPaused ? (
              <>
                <Play className="h-3.5 w-3.5 text-forest" aria-hidden="true" />
                <span>Resume</span>
              </>
            ) : (
              <>
                <Pause className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                <span>Pause</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={reconciling}
            onClick={() => void handleReconcileStats()}
            title="Rebuild summary counts directly from source tickets and logs"
            className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:opacity-50"
          >
            <RotateCcw
              className={cn('h-3.5 w-3.5', reconciling && 'animate-spin')}
              aria-hidden="true"
            />
            <span>Recalculate</span>
          </button>

          <button
            type="button"
            onClick={() => void fetchSnapshot({ manual: true })}
            className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-accent-hover"
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5', (loading || syncing) && 'animate-spin')}
              aria-hidden="true"
            />
            <span>Sync Now</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {actionMessage && (
        <div
          role={actionMessage.ok ? 'status' : 'alert'}
          className={cn(
            'flex items-center justify-between gap-2 rounded-lg border px-4 py-3 text-sm',
            actionMessage.ok
              ? 'border-forest/25 bg-forest-soft text-forest'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          )}
        >
          <span>{actionMessage.message}</span>
          <button
            type="button"
            onClick={() => setActionMessage(null)}
            aria-label="Dismiss message"
            className="cursor-pointer rounded p-1 hover:bg-black/5"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Anomaly Alert Strip */}
      {recentAnomalies.total >= 2 && (
        <div
          role="status"
          className="flex flex-col justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 sm:flex-row sm:items-center"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle
              className="h-4 w-4 shrink-0 text-amber-700"
              aria-hidden="true"
            />
            <span>
              <strong>Gate Alert (last 15 min):</strong>{' '}
              {recentAnomalies.dupCount > 0 &&
                `${recentAnomalies.dupCount} duplicate scan attempt${recentAnomalies.dupCount > 1 ? 's' : ''}`}
              {recentAnomalies.dupCount > 0 &&
                recentAnomalies.cancelledCount > 0 &&
                ' and '}
              {recentAnomalies.cancelledCount > 0 &&
                `${recentAnomalies.cancelledCount} cancelled pass attempt${recentAnomalies.cancelledCount > 1 ? 's' : ''}`}{' '}
              blocked at entry gates.
            </span>
          </div>
          <button
            type="button"
            onClick={() =>
              setLogFilter(
                recentAnomalies.dupCount >= recentAnomalies.cancelledCount
                  ? 'ALREADY_USED'
                  : 'CANCELLED'
              )
            }
            className="shrink-0 cursor-pointer self-start rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-950 hover:bg-amber-100 sm:self-auto"
          >
            Inspect in Audit Log
          </button>
        </div>
      )}

      {/* Attendance Progress + Live Velocity Bar */}
      <div className="rounded-lg border border-line bg-card p-5 shadow-2xs">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Overall Stadium Check-In Progress
            </span>
            <div className="mt-1 flex items-baseline gap-3">
              <span className="display text-3xl font-bold text-ink">
                {checkInPct.toFixed(1)}%
              </span>
              <span className="font-mono text-xs text-muted">
                {stats.totalGuestsCheckedIn.toLocaleString()} of{' '}
                {activeIssued.toLocaleString()} active passes entered
                {stats.totalCancelledTickets > 0
                  ? ` (${stats.totalCancelledTickets.toLocaleString()} cancelled)`
                  : ''}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-4 font-mono text-xs">
            <div>
              <span className="block text-[10px] uppercase text-muted">
                Entry Pace
              </span>
              <span className="font-bold text-forest">
                {(stats.entriesPerMinute ?? 0).toFixed(1)} / min
              </span>
            </div>
            <div>
              <span className="block text-[10px] uppercase text-muted">
                Last 5m
              </span>
              <span className="font-bold text-ink">
                {stats.recentEntries5m ?? 0}
              </span>
            </div>
            <div>
              <span className="block text-[10px] uppercase text-muted">
                Last 15m
              </span>
              <span className="font-bold text-ink">
                {stats.recentEntries15m ?? 0}
              </span>
            </div>
          </div>
        </div>

        <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-paper-deep">
          <div
            className="h-full rounded-full bg-forest transition-all duration-500"
            style={{ width: `${Math.min(100, checkInPct)}%` }}
          />
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg border border-line bg-card p-4">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Total Passes Issued</span>
            <Ticket className="h-4 w-4 text-forest" aria-hidden="true" />
          </div>
          <p className="mono mt-2 text-2xl font-bold text-ink">
            {stats.totalTicketsIssued.toLocaleString()}
          </p>
        </div>

        <div className="rounded-lg border border-forest/25 bg-forest-soft/50 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-forest">
            <span>Guests Checked In</span>
            <CheckCircle2 className="h-4 w-4 text-forest" aria-hidden="true" />
          </div>
          <p className="mono mt-2 text-2xl font-bold text-forest">
            {stats.totalGuestsCheckedIn.toLocaleString()}
          </p>
        </div>

        <div className="rounded-lg border border-line bg-card p-4">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Remaining Valid</span>
            <Users className="h-4 w-4 text-forest" aria-hidden="true" />
          </div>
          <p className="mono mt-2 text-2xl font-bold text-ink">
            {stats.remainingGuests.toLocaleString()}
          </p>
        </div>

        <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-amber-900">
            <span>Already Scanned</span>
            <AlertTriangle className="h-4 w-4 text-amber-700" aria-hidden="true" />
          </div>
          <p className="mono mt-2 text-2xl font-bold text-amber-900">
            {stats.duplicateScanAttempts.toLocaleString()}
          </p>
        </div>

        <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-rose-900">
            <span>Rejected Scans</span>
            <ShieldAlert className="h-4 w-4 text-rose-700" aria-hidden="true" />
          </div>
          <p className="mono mt-2 text-2xl font-bold text-rose-800">
            {stats.rejectedScans.toLocaleString()}
          </p>
        </div>
      </div>

      {/* Arrival Velocity Timeline (15-min intervals) */}
      <div className="rounded-lg border border-line bg-card p-5 shadow-2xs">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-ink">
              Gate Arrival Timeline (15-Minute Intervals, NPT)
            </h2>
          </div>
          <div className="flex items-center gap-3 font-mono text-[10px] text-muted">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-xs bg-forest" /> Accepted
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-xs bg-amber-500" /> Already Scanned
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-xs bg-rose-600" /> Rejected
            </span>
          </div>
        </div>

        {!hasTimelineActivity ? (
          <p className="py-6 text-center text-xs text-muted">
            Arrival bars populate automatically as guests check in across entry
            gates.
          </p>
        ) : (
          <div className="grid h-36 grid-cols-12 items-end gap-1.5 pt-4">
            {timelineBuckets.map((b) => {
              const total = b.accepted + b.duplicate + b.rejected;
              const acceptedH = Math.round((b.accepted / maxBucketTotal) * 100);
              const dupH = Math.round((b.duplicate / maxBucketTotal) * 100);
              const rejH = Math.round((b.rejected / maxBucketTotal) * 100);
              return (
                <div
                  key={b.isoStart}
                  title={`${b.label} NPT: ${b.accepted} accepted, ${b.duplicate} already scanned, ${b.rejected} rejected`}
                  className="flex h-full flex-col items-center justify-end gap-1"
                >
                  <span className="font-mono text-[9px] text-muted">
                    {total > 0 ? total : ''}
                  </span>
                  <div className="flex h-24 w-full flex-col justify-end overflow-hidden rounded-t bg-paper-deep/60">
                    {b.rejected > 0 && (
                      <div
                        className="w-full bg-rose-600"
                        style={{ height: `${Math.max(4, rejH)}%` }}
                      />
                    )}
                    {b.duplicate > 0 && (
                      <div
                        className="w-full bg-amber-500"
                        style={{ height: `${Math.max(4, dupH)}%` }}
                      />
                    )}
                    {b.accepted > 0 && (
                      <div
                        className="w-full bg-forest"
                        style={{ height: `${Math.max(4, acceptedH)}%` }}
                      />
                    )}
                  </div>
                  <span className="font-mono text-[9px] text-faint">
                    {b.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Breakdown by Gate, Scanner & Category */}
      <div className="grid gap-5 lg:grid-cols-3">
        {/* Entries by Gate */}
        <div className="rounded-lg border border-line bg-card p-5">
          <div className="mb-3 flex items-center gap-2">
            <DoorOpen className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-ink">Entries by Gate</h2>
          </div>
          {stats.entriesByGate.length === 0 ? (
            <p className="text-xs text-muted">No gate activity recorded yet.</p>
          ) : (
            <div className="space-y-2.5">
              {stats.entriesByGate.map((g) => {
                const sharePct =
                  stats.totalGuestsCheckedIn > 0
                    ? Math.round(
                        (g.successfulEntries / stats.totalGuestsCheckedIn) * 100
                      )
                    : 0;
                return (
                  <div
                    key={g.gateId}
                    className="rounded-lg border border-line bg-paper-deep/30 px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-ink">
                          {g.gateName}
                        </p>
                        <p className="font-mono text-[11px] text-muted">
                          {g.gateId} ({sharePct}%)
                        </p>
                      </div>
                      <div className="text-right font-mono text-[11px] font-semibold">
                        <span className="text-forest">
                          {g.successfulEntries} ok
                        </span>
                        <span className="mx-1 text-muted">/</span>
                        <span className="text-amber-800">
                          {g.duplicateAttempts} already
                        </span>
                        <span className="mx-1 text-muted">/</span>
                        <span className="text-rose-700">
                          {g.rejectedScans} rej
                        </span>
                      </div>
                    </div>
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-paper-deep">
                      <div
                        className="h-full rounded-full bg-forest"
                        style={{ width: `${sharePct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Entries by Scanner */}
        <div className="rounded-lg border border-line bg-card p-5">
          <div className="mb-3 flex items-center gap-2">
            <Activity className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-ink">
              Entries by Scanner
            </h2>
          </div>
          {stats.entriesByScanner.length === 0 ? (
            <p className="text-xs text-muted">
              No scanner activity recorded yet.
            </p>
          ) : (
            <div className="space-y-2.5">
              {stats.entriesByScanner.map((s) => (
                <div
                  key={s.scannerId}
                  className="rounded-lg border border-line bg-paper-deep/30 px-3.5 py-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-sm font-semibold text-ink">
                          {s.scannerName}
                        </p>
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.5 text-[9px] font-bold uppercase',
                            s.removed
                              ? 'bg-paper-deep text-muted'
                              : s.active
                              ? 'bg-forest-soft text-forest'
                              : 'bg-rose-100 text-rose-800'
                          )}
                        >
                          {s.removed
                            ? 'Removed'
                            : s.active
                            ? 'Active'
                            : 'Disabled'}
                        </span>
                      </div>
                      <p className="truncate font-mono text-[11px] text-muted">
                        {s.scannerId} | {s.assignedGateName}
                      </p>
                      <p className="font-mono text-[10px] text-faint">
                        {formatRelativeTime(s.lastScanAt)}
                      </p>
                    </div>
                    <div className="shrink-0 text-right font-mono text-[11px] font-semibold">
                      <span className="text-forest">
                        {s.successfulEntries} ok
                      </span>
                      <span className="mx-1 text-muted">/</span>
                      <span className="text-amber-800">
                        {s.duplicateAttempts ?? 0} already
                      </span>
                      <span className="mx-1 text-muted">/</span>
                      <span className="text-rose-700">
                        {s.rejectedScans} rej
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Ticket Category Stats */}
        <div className="rounded-lg border border-line bg-card p-5">
          <div className="mb-3 flex items-center gap-2">
            <Ticket className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-ink">
              Stats by Ticket Category
            </h2>
          </div>
          {stats.entriesByCategory.length === 0 ? (
            <p className="text-xs text-muted">No tickets issued yet.</p>
          ) : (
            <div className="space-y-2.5">
              {stats.entriesByCategory.map((cat) => {
                const activeCat = Math.max(0, cat.issued - cat.cancelled);
                const catPct =
                  activeCat > 0
                    ? Math.min(100, Math.round((cat.checkedIn / activeCat) * 100))
                    : 0;
                return (
                  <div
                    key={cat.category}
                    className="rounded-lg border border-line bg-paper-deep/30 px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-ink">
                        {cat.category}
                      </span>
                      <span className="font-mono text-xs text-muted">
                        {cat.checkedIn} / {activeCat} ({catPct}%)
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-paper-deep">
                      <div
                        className="h-full rounded-full bg-forest"
                        style={{ width: `${catPct}%` }}
                      />
                    </div>
                    <div className="mt-1.5 flex gap-3 font-mono text-[10px] text-muted">
                      <span>Remaining: {cat.remaining}</span>
                      <span>Cancelled: {cat.cancelled}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Quick Gate Ticket Lookup Tool */}
      <section className="rounded-lg border border-line bg-card p-5 shadow-2xs">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-sm font-semibold text-ink">
              Gate Ticket Lookup &amp; Revocation
            </h2>
            <p className="text-xs text-muted">
              Verify any individual Ticket ID (TKT-...), Booking ID (JMM-...),
              or Batch ID (BATCH-...) and inspect its scan trail.
            </p>
          </div>

          <form
            onSubmit={handleTicketLookup}
            className="flex w-full gap-2 sm:w-auto"
          >
            <input
              type="text"
              aria-label="Lookup ticket by Ticket ID, Booking ID, or Batch ID"
              value={lookupQuery}
              onChange={(e) => setLookupQuery(e.target.value)}
              placeholder="TKT-VIP-..., JMM-AA26-..., BATCH-..."
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 font-mono text-xs text-ink placeholder:text-faint focus:border-forest focus:bg-card focus:outline-none sm:w-64"
            />
            <button
              type="submit"
              disabled={lookupLoading || !lookupQuery.trim()}
              className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {lookupLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Lookup</span>
            </button>
          </form>
        </div>

        {lookupResults && (
          <div className="mt-4 border-t border-line pt-4">
            {lookupResults.tickets.length === 0 ? (
              <p className="text-xs text-muted">
                No tickets found matching &ldquo;{lookupQuery}&rdquo; in this
                event.
              </p>
            ) : (
              <div className="space-y-3">
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {lookupResults.tickets.map((t) => (
                    <div
                      key={t.ticketId}
                      className="flex items-start justify-between gap-3 rounded-lg border border-line bg-paper-deep/35 p-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-bold text-ink">
                            {t.ticketId}
                          </span>
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[10px] font-bold uppercase',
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
                        </div>
                        <p className="mt-1 font-medium text-ink">
                          {t.guestName} ({t.ticketCategory})
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted">
                          {t.ticketStatus === 'used' && t.checkedInAt
                            ? `Entered ${formatLogTime(t.checkedInAt)} at ${t.gateName || t.gateId || 'Gate'} by ${t.checkedInByName || t.checkedInBy || 'Staff'}`
                            : t.ticketStatus === 'cancelled'
                            ? `Cancelled ${formatLogTime(t.cancelledAt)}`
                            : `Source: ${t.batchId || t.bookingId} (${t.customerName})`}
                        </p>
                      </div>
                      {t.ticketStatus === 'valid' && (
                        <button
                          type="button"
                          onClick={() => setCancellingTicket(t)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
                        >
                          <XCircle className="h-3 w-3" aria-hidden="true" />
                          <span>Revoke</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {lookupResults.scanLogs.length > 0 && (
                  <div className="rounded-lg border border-line bg-paper p-3 text-xs">
                    <p className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
                      Scan History ({lookupResults.scanLogs.length})
                    </p>
                    <div className="space-y-1.5">
                      {lookupResults.scanLogs.slice(0, 10).map((log) => (
                        <div
                          key={log.scanId}
                          className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                        >
                          <span className="font-mono text-muted">
                            {formatLogTime(log.timestamp)}
                          </span>
                          <span className="font-semibold text-ink">
                            {getScanResultLabel(log.scanResult)}
                          </span>
                          <span className="text-muted">
                            {log.gateName || log.gateId} ({log.scannerName})
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Scanned Tickets Registry */}
      <div className="overflow-hidden rounded-lg border border-forest/25 bg-card shadow-2xs">
        <div className="flex flex-col justify-between gap-3 border-b border-line bg-forest-soft/35 px-5 py-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2">
              <CheckCircle2
                className="h-4 w-4 text-forest"
                aria-hidden="true"
              />
              <h2 className="text-base font-semibold text-ink">
                Scanned Tickets ({scannedTickets.length.toLocaleString()})
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-muted">
              Every checked-in pass scanned across gates, with source booking or
              batch and gate staff details.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="Search scanned tickets"
                value={ticketSearch}
                onChange={(e) => setTicketSearch(e.target.value)}
                placeholder="Search Ticket ID, guest, gate..."
                className="w-52 rounded-lg border border-line bg-card py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-faint focus:border-forest focus:outline-none"
              />
            </div>

            {scannedCategories.length > 1 && (
              <select
                aria-label="Filter scanned tickets by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="cursor-pointer rounded-lg border border-line bg-card px-2.5 py-1.5 text-xs font-medium text-ink focus:border-forest focus:outline-none"
              >
                {scannedCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat === 'ALL' ? 'All Categories' : cat}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              disabled={filteredScannedTickets.length === 0}
              onClick={handleExportAttendanceCsv}
              className="inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded-lg border border-line bg-card px-2.5 py-1.5 text-xs font-semibold text-ink hover:border-forest hover:text-forest disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {loading && scannedTickets.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
            <Loader2
              className="h-4 w-4 animate-spin text-forest"
              aria-hidden="true"
            />
            <span>Loading scanned tickets...</span>
          </div>
        ) : filteredScannedTickets.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted">
            {scannedTickets.length === 0
              ? 'No tickets have been scanned at the gates yet.'
              : 'No scanned tickets match your current search or category filter.'}
          </div>
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-line bg-paper-deep/90 text-[11px] font-semibold uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-4 py-3">Checked In</th>
                  <th className="px-4 py-3">Ticket Number</th>
                  <th className="px-4 py-3">Guest &amp; Category</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3">Gate &amp; Scanner Staff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredScannedTickets.slice(0, 300).map((ticket) => (
                  <tr key={ticket.ticketId} className="hover:bg-paper-deep/25">
                    <td className="whitespace-nowrap px-4 py-3 text-muted">
                      {formatLogTime(ticket.checkedInAt)}
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-mono font-bold text-ink">
                        {ticket.ticketId}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-ink">
                        {ticket.guestName}
                      </div>
                      <span className="mt-0.5 inline-block rounded bg-forest-soft px-1.5 py-0.5 text-[10px] font-bold uppercase text-forest">
                        {ticket.ticketCategory}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {ticket.batchId ? (
                        <div>
                          <span className="rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink">
                            {ticket.batchId}
                          </span>
                          <div className="mt-0.5 text-[11px] text-muted">
                            {ticket.customerName}
                          </div>
                        </div>
                      ) : (
                        <div>
                          <span className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent">
                            {ticket.bookingId}
                          </span>
                          <div className="mt-0.5 text-[11px] text-muted">
                            {ticket.customerName}
                          </div>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">
                        {ticket.gateName || ticket.gateId || 'Gate'}
                      </div>
                      <div className="font-mono text-[11px] text-muted">
                        {ticket.checkedInByName ||
                          ticket.checkedInBy ||
                          'Scanner'}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredScannedTickets.length > 300 && (
              <p className="border-t border-line bg-paper-deep/40 px-4 py-2 text-[11px] text-muted">
                Showing first 300 of {filteredScannedTickets.length.toLocaleString()}{' '}
                scanned tickets. Use search or Export CSV for the complete attendance
                roster.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Live Scan Audit Logs */}
      <div className="overflow-hidden rounded-lg border border-line bg-card shadow-2xs">
        <div className="space-y-3 border-b border-line px-5 py-4">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-base font-semibold text-ink">
                Real-Time Scan Audit Log ({filteredLogs.length})
              </h2>
              <p className="text-xs text-muted">
                Every accepted, duplicate, and rejected scan attempt recorded
                atomically across gates.
              </p>
            </div>
            <button
              type="button"
              disabled={filteredLogs.length === 0}
              onClick={handleExportAuditLogsCsv}
              className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 self-start rounded-lg border border-line bg-paper px-3 py-1.5 text-xs font-semibold text-ink hover:border-forest hover:text-forest disabled:opacity-40 sm:self-auto"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export Audit CSV</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  'ALL',
                  'SUCCESS',
                  'ALREADY_USED',
                  'CANCELLED',
                  'WRONG_EVENT',
                  'INVALID',
                  'ERROR',
                ] as LogFilter[]
              ).map((filterKey) => (
                <button
                  key={filterKey}
                  type="button"
                  onClick={() => setLogFilter(filterKey)}
                  className={cn(
                    'min-h-[30px] cursor-pointer rounded px-2.5 py-1 text-[11px] font-semibold transition',
                    logFilter === filterKey
                      ? 'bg-forest text-white'
                      : 'border border-line bg-paper text-muted hover:text-ink'
                  )}
                >
                  {filterKey === 'ALL' ? 'ALL' : getScanResultLabel(filterKey)}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="Search scan audit logs"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Search ticket, guest, reason..."
                  className="w-48 rounded-lg border border-line bg-paper py-1.5 pl-8 pr-2.5 text-xs text-ink placeholder:text-faint focus:border-forest focus:bg-card focus:outline-none"
                />
              </div>

              {logGateOptions.length > 1 && (
                <select
                  aria-label="Filter logs by gate"
                  value={logGateFilter}
                  onChange={(e) => setLogGateFilter(e.target.value)}
                  className="cursor-pointer rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-medium text-ink focus:border-forest focus:outline-none"
                >
                  {logGateOptions.map((g) => (
                    <option key={g} value={g}>
                      {g === 'ALL' ? 'All Gates' : g}
                    </option>
                  ))}
                </select>
              )}

              {logScannerOptions.length > 1 && (
                <select
                  aria-label="Filter logs by scanner"
                  value={logScannerFilter}
                  onChange={(e) => setLogScannerFilter(e.target.value)}
                  className="cursor-pointer rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-medium text-ink focus:border-forest focus:outline-none"
                >
                  <option value="ALL">All Scanners</option>
                  {logScannerOptions.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        </div>

        {loading && scanLogs.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
            <Loader2
              className="h-4 w-4 animate-spin text-forest"
              aria-hidden="true"
            />
            <span>Connecting to scan logs...</span>
          </div>
        ) : filteredLogs.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted">
            No scan log entries match the active filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-paper-deep/50 text-[11px] font-semibold uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Result</th>
                  <th className="px-4 py-3">Ticket / Guest</th>
                  <th className="px-4 py-3">Gate &amp; Scanner</th>
                  <th className="px-4 py-3">Details / Rejection Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredLogs.map((log) => (
                  <tr key={log.scanId} className="hover:bg-paper-deep/25">
                    <td className="whitespace-nowrap px-4 py-3 text-muted">
                      {formatLogTime(log.timestamp)}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          'inline-flex rounded px-2 py-0.5 text-[10px] font-bold uppercase',
                          log.scanResult === 'SUCCESS'
                            ? 'bg-forest-soft text-forest'
                            : log.scanResult === 'ALREADY_USED'
                            ? 'bg-amber-100 text-amber-900'
                            : 'bg-rose-100 text-rose-800'
                        )}
                      >
                        {getScanResultLabel(log.scanResult)}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono font-semibold text-ink">
                        {log.ticketId ?? 'UNKNOWN'}
                      </div>
                      {log.guestName && (
                        <div className="text-muted">{log.guestName}</div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">
                        {log.gateName || log.gateId}
                      </div>
                      <div className="font-mono text-[11px] text-muted">
                        {log.scannerName || log.scannerId}
                      </div>
                    </td>
                    <td className="max-w-xs px-4 py-3 text-muted">
                      {log.rejectionReason ?? 'Entry authorized cleanly.'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Revoke Single Ticket Confirmation Dialog */}
      {cancellingTicket && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="monitoring-revoke-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-line bg-card p-6 shadow-xl">
            <h3
              id="monitoring-revoke-title"
              className="text-base font-bold text-ink"
            >
              Revoke Pass {cancellingTicket.ticketId}?
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              This immediately cancels {cancellingTicket.guestName} (
              {cancellingTicket.ticketCategory}). All gate scanners will deny
              entry if this QR code is presented.
            </p>
            <div className="mt-6 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={cancelBusy}
                onClick={() => setCancellingTicket(null)}
                className="min-h-[40px] cursor-pointer rounded-lg border border-line bg-paper px-4 py-2 text-xs font-semibold text-ink hover:bg-paper-deep"
              >
                Keep Valid
              </button>
              <button
                type="button"
                disabled={cancelBusy}
                onClick={() => void handleConfirmCancelTicket()}
                className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {cancelBusy && (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                )}
                <span>Revoke Pass</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
