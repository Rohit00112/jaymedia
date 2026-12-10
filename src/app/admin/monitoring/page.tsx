'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  onSnapshot,
  query,
} from 'firebase/firestore';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  DoorOpen,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Ticket,
  Users,
} from 'lucide-react';
import { useAuth } from '@/lib/firebase/auth-context';
import { getFirebaseDb } from '@/lib/firebase/client';
import {
  TICKETING_COLLECTIONS,
  type GateMonitoringStats,
  type PublicTicketRecord,
  type ScanLogDocument,
  type ScanResultType,
} from '@/lib/ticketing/types';
import { cn } from '@/lib/utils';

type LogFilter = 'ALL' | ScanResultType;

const EMPTY_STATS: GateMonitoringStats = {
  totalTicketsIssued: 0,
  totalGuestsCheckedIn: 0,
  remainingGuests: 0,
  totalCancelledTickets: 0,
  totalScanAttempts: 0,
  rejectedScans: 0,
  duplicateScanAttempts: 0,
  entriesByGate: [],
  entriesByScanner: [],
  entriesByCategory: [],
};

function formatLogTime(iso?: string): string {
  if (!iso) return '—';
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

export default function AdminMonitoringPage() {
  const { user, loading: authLoading } = useAuth();
  const [stats, setStats] = useState<GateMonitoringStats>(EMPTY_STATS);
  const [scanLogs, setScanLogs] = useState<ScanLogDocument[]>([]);
  const [scannedTickets, setScannedTickets] = useState<PublicTicketRecord[]>([]);
  const [storageMode, setStorageMode] = useState<'firestore' | 'local_quota_fallback'>('firestore');
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string>('');
  const [livePushActive, setLivePushActive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logFilter, setLogFilter] = useState<LogFilter>('ALL');
  const [ticketSearch, setTicketSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  const fetchingRef = useRef(false);

  const fetchSnapshot = useCallback(
    async (opts?: { manual?: boolean }) => {
      if (!user) return;
      if (fetchingRef.current && !opts?.manual) return;

      fetchingRef.current = true;
      if (opts?.manual) setSyncing(true);

      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/admin/ticketing/monitoring', {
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
        if (json?.storageMode === 'local_quota_fallback') {
          setStorageMode('local_quota_fallback');
        } else {
          setStorageMode('firestore');
        }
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
    [user]
  );

  // Initial load + continuous real-time polling (2.5s when visible) + tab focus refresh
  useEffect(() => {
    if (authLoading || !user) return;

    queueMicrotask(() => {
      void fetchSnapshot();
    });

    const intervalId = setInterval(() => {
      if (
        typeof document === 'undefined' ||
        document.visibilityState === 'visible'
      ) {
        queueMicrotask(() => {
      void fetchSnapshot();
    });
      }
    }, 2500);

    const handleWakeup = () => {
      if (
        typeof document === 'undefined' ||
        document.visibilityState === 'visible'
      ) {
        queueMicrotask(() => {
      void fetchSnapshot();
    });
      }
    };

    window.addEventListener('focus', handleWakeup);
    document.addEventListener('visibilitychange', handleWakeup);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', handleWakeup);
      document.removeEventListener('visibilitychange', handleWakeup);
    };
  }, [authLoading, user, fetchSnapshot]);

  // Firestore onSnapshot acts purely as an instant push signal to trigger authoritative server fetch
  useEffect(() => {
    if (authLoading || !user) return;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleRefresh = () => {
      setLivePushActive(true);
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        queueMicrotask(() => {
      void fetchSnapshot();
    });
      }, 250);
    };

    try {
      const db = getFirebaseDb();
      const unsubTickets = onSnapshot(
        query(collection(db, TICKETING_COLLECTIONS.TICKETS)),
        scheduleRefresh,
        () => setLivePushActive(false)
      );
      const unsubLogs = onSnapshot(
        query(collection(db, TICKETING_COLLECTIONS.SCAN_LOGS)),
        scheduleRefresh,
        () => setLivePushActive(false)
      );

      return () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        unsubTickets();
        unsubLogs();
      };
    } catch {
      return undefined;
    }
  }, [authLoading, user, fetchSnapshot]);

  const scannedCategories = useMemo(() => {
    const cats = new Set<string>();
    for (const t of scannedTickets) {
      if (t.ticketCategory) cats.add(t.ticketCategory);
    }
    return ['ALL', ...Array.from(cats)];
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

  const filteredLogs = useMemo(() => {
    if (logFilter === 'ALL') return scanLogs;
    return scanLogs.filter((l) => l.scanResult === logFilter);
  }, [scanLogs, logFilter]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-line pb-5 sm:flex-row sm:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="eyebrow text-forest">Live Entry Telemetry</span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold uppercase text-emerald-800">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-600" />
              <Activity className="h-3 w-3" />
              {livePushActive ? 'Real-Time Push + Sync' : 'Real-Time Sync (2.5s)'}
            </span>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
              {storageMode === 'local_quota_fallback' ? 'Local Fallback' : 'Firestore'}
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
            Monitor live guest check-ins, remaining capacity, per-gate throughput, duplicate entry
            blocks, and audit logs across all entry gates.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchSnapshot({ manual: true })}
          className="inline-flex items-center gap-1.5 self-start rounded-lg bg-forest px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover sm:self-auto"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', (loading || syncing) && 'animate-spin')} />
          <span>Sync Now</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-2xl border border-line bg-paper p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Total Tickets Issued</span>
            <Ticket className="h-4 w-4 text-forest" />
          </div>
          <p className="mt-2 text-2xl font-bold text-ink">{stats.totalTicketsIssued}</p>
        </div>

        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-emerald-800">
            <span>Guests Checked In</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-emerald-700">
            {stats.totalGuestsCheckedIn}
          </p>
        </div>

        <div className="rounded-2xl border border-line bg-paper p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Remaining Guests</span>
            <Users className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-ink">{stats.remainingGuests}</p>
        </div>

        <div className="rounded-2xl border border-rose-200 bg-rose-50/50 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-rose-800">
            <span>Rejected Scans</span>
            <ShieldAlert className="h-4 w-4 text-rose-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-rose-700">{stats.rejectedScans}</p>
        </div>

        <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-amber-800">
            <span>Already Scanned</span>
            <AlertTriangle className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-amber-700">
            {stats.duplicateScanAttempts}
          </p>
        </div>
      </div>

      {/* Breakdown by Gate, Scanner & Category */}
      <div className="grid gap-5 lg:grid-cols-3">
        {/* Entries by Gate */}
        <div className="rounded-2xl border border-line bg-paper p-5 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <DoorOpen className="h-4 w-4 text-forest" />
            <h2 className="text-sm font-semibold text-ink">Entries by Gate</h2>
          </div>
          {stats.entriesByGate.length === 0 ? (
            <p className="text-xs text-muted">No gate entries recorded yet.</p>
          ) : (
            <div className="space-y-2.5">
              {stats.entriesByGate.map((g) => (
                <div
                  key={g.gateId}
                  className="flex items-center justify-between rounded-xl border border-line bg-paper-deep/30 px-3.5 py-2.5"
                >
                  <div>
                    <p className="text-sm font-semibold text-ink">{g.gateName}</p>
                    <p className="font-mono text-[11px] text-muted">{g.gateId}</p>
                  </div>
                  <span className="rounded-full bg-forest-soft px-2.5 py-0.5 font-mono text-xs font-bold text-forest">
                    {g.successfulEntries}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Entries by Scanner */}
        <div className="rounded-2xl border border-line bg-paper p-5 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <Activity className="h-4 w-4 text-forest" />
            <h2 className="text-sm font-semibold text-ink">Entries by Scanner</h2>
          </div>
          {stats.entriesByScanner.length === 0 ? (
            <p className="text-xs text-muted">No scanner activity recorded yet.</p>
          ) : (
            <div className="space-y-2.5">
              {stats.entriesByScanner.map((s) => (
                <div
                  key={s.scannerId}
                  className="flex items-center justify-between rounded-xl border border-line bg-paper-deep/30 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-ink">{s.scannerName}</p>
                    <p className="truncate font-mono text-[11px] text-muted">
                      {s.scannerId} • {s.assignedGateName}
                    </p>
                  </div>
                  <div className="shrink-0 text-right text-xs font-semibold">
                    <span className="text-forest">{s.successfulEntries} ok</span>
                    <span className="mx-1 text-muted">/</span>
                    <span className="text-amber-700">{s.duplicateAttempts ?? 0} dup</span>
                    <span className="mx-1 text-muted">/</span>
                    <span className="text-rose-600">{s.rejectedScans} rej</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Ticket Category Stats */}
        <div className="rounded-2xl border border-line bg-paper p-5 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <Ticket className="h-4 w-4 text-forest" />
            <h2 className="text-sm font-semibold text-ink">Stats by Ticket Category</h2>
          </div>
          {stats.entriesByCategory.length === 0 ? (
            <p className="text-xs text-muted">No tickets issued yet.</p>
          ) : (
            <div className="space-y-2.5">
              {stats.entriesByCategory.map((cat) => (
                <div
                  key={cat.category}
                  className="rounded-xl border border-line bg-paper-deep/30 px-3.5 py-2.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-ink">{cat.category}</span>
                    <span className="font-mono text-xs text-muted">
                      {cat.checkedIn} / {cat.issued} entered
                    </span>
                  </div>
                  <div className="mt-1.5 flex gap-3 text-[11px] text-muted">
                    <span>Remaining: {cat.remaining}</span>
                    <span>Cancelled: {cat.cancelled}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Scanned Tickets Registry */}
      <div className="overflow-hidden rounded-2xl border border-emerald-200/80 bg-paper shadow-sm">
        <div className="flex flex-col justify-between gap-3 border-b border-line bg-emerald-50/35 px-5 py-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              <h2 className="text-base font-semibold text-ink">
                Scanned Tickets ({scannedTickets.length})
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-muted">
              Every checked-in pass scanned at any gate, showing ticket number, guest, batch/booking source, gate, and staff member.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                type="text"
                value={ticketSearch}
                onChange={(e) => setTicketSearch(e.target.value)}
                placeholder="Search Ticket ID, guest, gate..."
                className="w-56 rounded-lg border border-line bg-paper py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-faint focus:border-forest focus:outline-none"
              />
            </div>

            {scannedCategories.length > 1 && (
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-medium text-ink focus:border-forest focus:outline-none"
              >
                {scannedCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat === 'ALL' ? 'All Categories' : cat}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {loading && scannedTickets.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-forest" />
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
                {filteredScannedTickets.map((ticket) => (
                  <tr key={ticket.ticketId} className="hover:bg-paper-deep/25">
                    <td className="whitespace-nowrap px-4 py-3 text-muted">
                      {formatLogTime(ticket.checkedInAt || undefined)}
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-mono font-bold text-ink">
                        {ticket.ticketId}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-ink">{ticket.guestName}</div>
                      <span className="mt-0.5 inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-800">
                        {ticket.ticketCategory}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {ticket.batchId ? (
                        <div>
                          <span className="rounded bg-purple-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-purple-800">
                            {ticket.batchId}
                          </span>
                          <div className="mt-0.5 text-[11px] text-muted">
                            {ticket.customerName}
                          </div>
                        </div>
                      ) : (
                        <div>
                          <span className="rounded bg-sky-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800">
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
                        {ticket.checkedInByName || ticket.checkedInBy || 'Scanner'}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Live Scan Audit Logs */}
      <div className="overflow-hidden rounded-2xl border border-line bg-paper shadow-sm">
        <div className="flex flex-col justify-between gap-3 border-b border-line px-5 py-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-semibold text-ink">Real-Time Scan Audit Log</h2>
            <p className="text-xs text-muted">
              Every accepted and rejected scan attempt recorded atomically across gates.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(['ALL', 'SUCCESS', 'ALREADY_USED', 'CANCELLED', 'INVALID'] as LogFilter[]).map(
              (filterKey) => (
                <button
                  key={filterKey}
                  type="button"
                  onClick={() => setLogFilter(filterKey)}
                  className={cn(
                    'rounded-lg px-2.5 py-1 text-[11px] font-semibold transition',
                    logFilter === filterKey
                      ? 'bg-forest text-white'
                      : 'border border-line bg-paper text-muted hover:text-ink'
                  )}
                >
                  {filterKey === 'ALREADY_USED' ? 'ALREADY SCANNED' : filterKey}
                </button>
              )
            )}
          </div>
        </div>

        {loading && scanLogs.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-forest" />
            <span>Connecting to scan logs...</span>
          </div>
        ) : filteredLogs.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted">
            No scan log entries match this filter yet.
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
                          'inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase',
                          log.scanResult === 'SUCCESS'
                            ? 'bg-emerald-100 text-emerald-800'
                            : log.scanResult === 'ALREADY_USED'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-rose-100 text-rose-700'
                        )}
                      >
                        {log.scanResult}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono font-semibold text-ink">
                        {log.ticketId ?? 'UNKNOWN'}
                      </div>
                      {log.guestName && <div className="text-muted">{log.guestName}</div>}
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
    </div>
  );
}
