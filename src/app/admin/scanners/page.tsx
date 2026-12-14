'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  ToggleLeft,
  ToggleRight,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '@/lib/firebase/auth-context';
import { DEFAULT_CONCERT_EVENT_ID } from '@/lib/ticketing/seed';
import {
  DEFAULT_TEAM_ACCESS_CATEGORIES,
  TEAM_SCANNER_LOCATION_PRESETS,
  type ScannerDocument,
} from '@/lib/ticketing/types';
import { cn } from '@/lib/utils';

interface EventOption {
  slug: string;
  title: string;
}

const GATE_PRESETS: Array<{
  id: string;
  name: string;
  defaultCategories?: string[];
}> = [
  { id: 'GATE-1', name: 'Gate 1 - Main North' },
  { id: 'GATE-2', name: 'Gate 2 - East Entry' },
  { id: 'GATE-3', name: 'Gate 3 - South Entry' },
  { id: 'GATE-4', name: 'Gate 4 - West Entry' },
  ...TEAM_SCANNER_LOCATION_PRESETS.map((p) => ({
    id: p.id,
    name: p.name,
    defaultCategories: [...p.defaultCategories],
  })),
];

function formatLastScan(iso?: string | null): string {
  if (!iso) return 'No scans yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return 'Active just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  return d.toLocaleString('en-NP', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function generateStrongPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#';
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

export default function AdminScannersPage() {
  const { user } = useAuth();
  const [events, setEvents] = useState<EventOption[]>([
    { slug: DEFAULT_CONCERT_EVENT_ID, title: 'Atif Aslam Live in Nepal' },
  ]);
  const [selectedEventId, setSelectedEventId] = useState<string>(
    DEFAULT_CONCERT_EVENT_ID
  );
  const [scanners, setScanners] = useState<ScannerDocument[]>([]);
  const [storageMode, setStorageMode] = useState<'firestore' | 'local_quota_fallback'>(
    'firestore'
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  // Create form state
  const [scannerName, setScannerName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [assignedGateId, setAssignedGateId] = useState('GATE-1');
  const [assignedGateName, setAssignedGateName] = useState('Gate 1 - Main North');
  const [allowedCategories, setAllowedCategories] = useState<string[]>([
    ...DEFAULT_TEAM_ACCESS_CATEGORIES,
  ]);
  const [teamAvailableCategories, setTeamAvailableCategories] = useState<string[]>(
    []
  );
  const [customCategoryDraft, setCustomCategoryDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Table filter & per-row busy states
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [copiedScannerId, setCopiedScannerId] = useState<string | null>(null);
  const [mintingId, setMintingId] = useState<string | null>(null);

  // Edit scanner modal state
  const [editingScanner, setEditingScanner] = useState<ScannerDocument | null>(null);
  const [editName, setEditName] = useState('');
  const [editGateId, setEditGateId] = useState('');
  const [editGateName, setEditGateName] = useState('');
  const [editAllowedCategories, setEditAllowedCategories] = useState<string[]>(
    []
  );
  const [editCustomCategoryDraft, setEditCustomCategoryDraft] = useState('');
  const [editEventId, setEditEventId] = useState(DEFAULT_CONCERT_EVENT_ID);
  const [savingEdit, setSavingEdit] = useState(false);

  // Password reset modal state
  const [passwordModalScanner, setPasswordModalScanner] =
    useState<ScannerDocument | null>(null);
  const [newPasswordDraft, setNewPasswordDraft] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [copiedNewPass, setCopiedNewPass] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);

  // Delete confirm modal state
  const [removingScanner, setRemovingScanner] = useState<ScannerDocument | null>(null);
  const [deleting, setDeleting] = useState(false);

  const getAuthHeaders = useCallback(async (): Promise<HeadersInit> => {
    const token = user ? await user.getIdToken() : undefined;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [user]);

  // Escape key closes open modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editingScanner && !savingEdit) setEditingScanner(null);
      if (passwordModalScanner && !savingPassword) setPasswordModalScanner(null);
      if (removingScanner && !deleting) setRemovingScanner(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    editingScanner,
    savingEdit,
    passwordModalScanner,
    savingPassword,
    removingScanner,
    deleting,
  ]);

  // Load event catalog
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
        // Keep default event
      }
    })();
    return () => {
      active = false;
    };
  }, [getAuthHeaders]);

  const loadScanners = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const qs = selectedEventId
        ? `?eventId=${encodeURIComponent(selectedEventId)}`
        : '';
      const [res, teamRes] = await Promise.all([
        fetch(`/api/admin/scanners${qs}`, {
          headers,
          cache: 'no-store',
        }),
        fetch(`/api/admin/team-access${qs}`, {
          headers,
          cache: 'no-store',
        }).catch(() => null),
      ]);
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error || 'Unable to load gate scanners.');
        return;
      }
      setScanners((json.scanners as ScannerDocument[]) ?? []);
      if (teamRes && teamRes.ok) {
        const teamJson = await teamRes.json().catch(() => ({}));
        if (Array.isArray(teamJson?.stats?.availableCategories)) {
          setTeamAvailableCategories(
            teamJson.stats.availableCategories as string[]
          );
        }
      }
      setStorageMode(
        json.storageMode === 'local_quota_fallback'
          ? 'local_quota_fallback'
          : 'firestore'
      );
    } catch {
      setError('Network error loading gate scanners.');
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders, selectedEventId]);

  useEffect(() => {
    queueMicrotask(() => {
      void loadScanners();
    });
  }, [loadScanners]);

  const filteredScanners = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scanners.filter((s) => {
      if (statusFilter === 'active' && !s.active) return false;
      if (statusFilter === 'disabled' && s.active) return false;
      if (!q) return true;
      return (
        s.scannerName.toLowerCase().includes(q) ||
        s.scannerId.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        s.assignedGateId.toLowerCase().includes(q) ||
        s.assignedGateName.toLowerCase().includes(q)
      );
    });
  }, [scanners, searchQuery, statusFilter]);

  const handleGatePresetPick = (presetId: string) => {
    const preset = GATE_PRESETS.find((g) => g.id === presetId);
    if (!preset) return;
    setAssignedGateId(preset.id);
    setAssignedGateName(preset.name);
    if (preset.defaultCategories && preset.defaultCategories.length > 0) {
      setAllowedCategories([...preset.defaultCategories]);
    } else {
      setAllowedCategories([...DEFAULT_TEAM_ACCESS_CATEGORIES]);
    }
  };

  const toggleCategorySelection = (
    cat: string,
    current: string[],
    setter: (next: string[]) => void
  ) => {
    const exists = current.some((c) => c.toLowerCase() === cat.toLowerCase());
    if (exists) {
      setter(current.filter((c) => c.toLowerCase() !== cat.toLowerCase()));
    } else {
      setter([...current, cat]);
    }
  };

  const handleCreateScanner = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);

    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/scanners', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scannerName: scannerName.trim(),
          email: email.trim(),
          password: password || undefined,
          assignedGateId: assignedGateId.trim(),
          assignedGateName: assignedGateName.trim(),
          allowedAccessCategories: allowedCategories,
          eventId: selectedEventId,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to create scanner account.',
        });
        return;
      }

      setFeedback({
        ok: true,
        message: `Scanner "${json.scanner.scannerName}" (${json.scanner.scannerId}) provisioned for ${json.scanner.assignedGateName}.`,
      });
      setScannerName('');
      setEmail('');
      setPassword('');
      await loadScanners();
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error creating scanner account.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (scanner: ScannerDocument) => {
    setEditingScanner(scanner);
    setEditName(scanner.scannerName);
    setEditGateId(scanner.assignedGateId);
    setEditGateName(scanner.assignedGateName);
    setEditAllowedCategories(
      scanner.allowedAccessCategories && scanner.allowedAccessCategories.length > 0
        ? [...scanner.allowedAccessCategories]
        : [...DEFAULT_TEAM_ACCESS_CATEGORIES]
    );
    setEditCustomCategoryDraft('');
    setEditEventId(scanner.eventId || DEFAULT_CONCERT_EVENT_ID);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingScanner) return;
    setSavingEdit(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/scanners', {
        method: 'PATCH',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scannerId: editingScanner.scannerId,
          scannerName: editName.trim(),
          assignedGateId: editGateId.trim(),
          assignedGateName: editGateName.trim(),
          allowedAccessCategories: editAllowedCategories,
          eventId: editEventId,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to update scanner details.',
        });
        return;
      }
      setFeedback({
        ok: true,
        message: `Updated ${json.scanner.scannerName} (${json.scanner.scannerId}) to ${json.scanner.assignedGateName}.`,
      });
      setEditingScanner(null);
      await loadScanners();
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error updating scanner details.',
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleActive = async (scanner: ScannerDocument) => {
    setTogglingId(scanner.scannerId);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/scanners', {
        method: 'PATCH',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scannerId: scanner.scannerId,
          active: !scanner.active,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to update scanner status.',
        });
        return;
      }
      setFeedback({
        ok: true,
        message: `${scanner.scannerName} is now ${!scanner.active ? 'Active' : 'Disabled'}.`,
      });
      await loadScanners();
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error updating scanner status.',
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleMintLoginLink = async (
    scanner: ScannerDocument,
    mode: 'open' | 'copy'
  ) => {
    setMintingId(scanner.scannerId);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/scanners', {
        method: 'PATCH',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scannerId: scanner.scannerId,
          action: 'mint_login_token',
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.launchCode) {
        setFeedback({
          ok: false,
          message: json?.error || 'Unable to generate scanner login link.',
        });
        return;
      }

      const origin =
        typeof window !== 'undefined' ? window.location.origin : '';
      const url = `${origin}/scanner/login?code=${encodeURIComponent(
        String(json.launchCode)
      )}`;

      if (mode === 'open') {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        await navigator.clipboard.writeText(url);
        setCopiedScannerId(scanner.scannerId);
        setTimeout(() => {
          setCopiedScannerId((prev) =>
            prev === scanner.scannerId ? null : prev
          );
        }, 2000);
        setFeedback({
          ok: true,
          message: `Copied single-use 3-minute launch link for ${scanner.scannerName} (${scanner.scannerId}). Open on gate phone to sign in directly.`,
        });
      }
    } catch {
      setFeedback({
        ok: false,
        message: 'Failed to generate scanner login link.',
      });
    } finally {
      setMintingId(null);
    }
  };

  const openPasswordModal = (scanner: ScannerDocument) => {
    setPasswordModalScanner(scanner);
    setNewPasswordDraft('');
    setShowResetPassword(false);
    setCopiedNewPass(false);
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordModalScanner) return;
    if (newPasswordDraft.trim().length < 6) {
      setFeedback({
        ok: false,
        message: 'Password must be at least 6 characters.',
      });
      return;
    }

    setSavingPassword(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/scanners', {
        method: 'PATCH',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scannerId: passwordModalScanner.scannerId,
          password: newPasswordDraft.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to update scanner password.',
        });
        return;
      }
      setFeedback({
        ok: true,
        message: `Password updated for ${passwordModalScanner.scannerName} (${passwordModalScanner.scannerId}).`,
      });
      setPasswordModalScanner(null);
      setNewPasswordDraft('');
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error updating scanner password.',
      });
    } finally {
      setSavingPassword(false);
    }
  };

  const handleConfirmRemoveScanner = async () => {
    if (!removingScanner) return;
    setDeleting(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/admin/scanners?scannerId=${encodeURIComponent(removingScanner.scannerId)}`,
        {
          method: 'DELETE',
          headers,
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to remove scanner account.',
        });
        return;
      }
      setFeedback({
        ok: true,
        message: `Removed scanner ${removingScanner.scannerName} (${removingScanner.scannerId}). Login access revoked permanently.`,
      });
      setRemovingScanner(null);
      await loadScanners();
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error removing scanner account.',
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-line pb-5 sm:flex-row sm:items-end">
        <div>
          <span className="eyebrow text-forest">Gate Staff Control</span>
          <h1 className="display mt-1 text-2xl font-bold text-ink sm:text-3xl">
            Gate Scanners Management
          </h1>
          <p className="mt-1 text-sm text-muted">
            Provision staff terminals, assign gates, issue single-use mobile
            launch links, and monitor live scanner activity.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="sr-only" htmlFor="scanner-event-filter">
            Filter scanners by event
          </label>
          <select
            id="scanner-event-filter"
            value={selectedEventId}
            onChange={(e) => setSelectedEventId(e.target.value)}
            className="min-h-[40px] cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs font-semibold text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/20"
          >
            {events.map((ev) => (
              <option key={ev.slug} value={ev.slug}>
                {ev.title}
              </option>
            ))}
          </select>

          <Link
            href="/scanner"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-line bg-card px-3.5 py-2 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open Terminal</span>
          </Link>

          <button
            type="button"
            onClick={() => void loadScanners()}
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover"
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
            <strong>Local Fallback Active:</strong> Firestore quota was reached.
            Scanner records and scans are temporarily running against the local
            fallback store.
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

      {/* Provision New Gate Scanner Account */}
      <form
        onSubmit={handleCreateScanner}
        className="rounded-lg border border-line bg-card p-5 shadow-2xs"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="text-base font-semibold text-ink">
              Provision Gate Scanner Account
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
              Quick Gate:
            </span>
            {GATE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleGatePresetPick(preset.id)}
                className={cn(
                  'cursor-pointer rounded border px-2 py-1 font-mono text-[10px] font-semibold transition',
                  assignedGateId.toUpperCase() === preset.id
                    ? 'border-forest bg-forest-soft text-forest'
                    : 'border-line bg-paper text-muted hover:border-forest hover:text-ink'
                )}
              >
                {preset.id}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label
              htmlFor="create-scanner-name"
              className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
            >
              Staff / Scanner Name
            </label>
            <input
              id="create-scanner-name"
              type="text"
              required
              value={scannerName}
              onChange={(e) => setScannerName(e.target.value)}
              placeholder="Gate 1 Staff A"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none focus:ring-2 focus:ring-forest/15"
            />
          </div>

          <div>
            <label
              htmlFor="create-scanner-email"
              className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
            >
              Login Email
            </label>
            <input
              id="create-scanner-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="gate1@jaymediamanagement.com"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none focus:ring-2 focus:ring-forest/15"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label
                htmlFor="create-scanner-password"
                className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
              >
                Password (6+ chars)
              </label>
              <button
                type="button"
                onClick={() => {
                  setPassword(generateStrongPassword());
                  setShowCreatePassword(true);
                }}
                className="cursor-pointer font-mono text-[10px] font-semibold text-forest hover:underline"
              >
                Generate
              </button>
            </div>
            <div className="relative">
              <input
                id="create-scanner-password"
                type={showCreatePassword ? 'text' : 'password'}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min 6 characters"
                className="w-full rounded-lg border border-line bg-paper py-2 pl-3 pr-9 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none focus:ring-2 focus:ring-forest/15"
              />
              <button
                type="button"
                onClick={() => setShowCreatePassword((p) => !p)}
                aria-label={
                  showCreatePassword ? 'Hide password' : 'Show password'
                }
                className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer text-muted hover:text-ink"
              >
                {showCreatePassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="create-gate-id"
              className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
            >
              Gate ID
            </label>
            <input
              id="create-gate-id"
              type="text"
              required
              value={assignedGateId}
              onChange={(e) => {
                const raw = e.target.value;
                setAssignedGateId(raw);
                const matched = GATE_PRESETS.find(
                  (g) => g.id === raw.trim().toUpperCase()
                );
                if (matched) setAssignedGateName(matched.name);
              }}
              placeholder="GATE-1"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 font-mono text-sm text-ink focus:border-forest focus:bg-card focus:outline-none focus:ring-2 focus:ring-forest/15"
            />
          </div>

          <div>
            <label
              htmlFor="create-gate-name"
              className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
            >
              Gate Display Name
            </label>
            <input
              id="create-gate-name"
              type="text"
              required
              value={assignedGateName}
              onChange={(e) => setAssignedGateName(e.target.value)}
              placeholder="Gate 1 - Main North"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none focus:ring-2 focus:ring-forest/15"
            />
          </div>
        </div>

        <div className="mt-4 rounded-lg border border-line bg-paper-deep/60 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Authorized Team ID Access Categories at This Location
            </span>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={customCategoryDraft}
                onChange={(e) => setCustomCategoryDraft(e.target.value)}
                placeholder="+ Custom category"
                className="w-36 rounded border border-line bg-card px-2 py-1 text-xs text-ink focus:border-forest focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  const clean = customCategoryDraft.trim();
                  if (!clean) return;
                  if (
                    !allowedCategories.some(
                      (c) => c.toLowerCase() === clean.toLowerCase()
                    )
                  ) {
                    setAllowedCategories((prev) => [...prev, clean]);
                  }
                  setCustomCategoryDraft('');
                }}
                className="cursor-pointer rounded border border-forest/30 bg-forest-soft px-2 py-1 text-[11px] font-semibold text-forest hover:border-forest"
              >
                Add
              </button>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {Array.from(
              new Set([
                ...DEFAULT_TEAM_ACCESS_CATEGORIES,
                ...teamAvailableCategories,
                ...allowedCategories,
              ])
            ).map((cat) => {
              const selected = allowedCategories.some(
                (c) => c.toLowerCase() === cat.toLowerCase()
              );
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() =>
                    toggleCategorySelection(
                      cat,
                      allowedCategories,
                      setAllowedCategories
                    )
                  }
                  className={cn(
                    'cursor-pointer rounded-md border px-2.5 py-1 text-xs font-semibold transition',
                    selected
                      ? 'border-forest bg-forest text-white'
                      : 'border-line bg-card text-muted hover:border-forest hover:text-ink'
                  )}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Creating Scanner...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Create Gate Scanner</span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* Scanners List & Filter Bar */}
      <div className="overflow-hidden rounded-lg border border-line bg-card shadow-2xs">
        <div className="flex flex-col justify-between gap-3 border-b border-line px-5 py-3.5 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-ink">
              Provisioned Gate Scanners ({filteredScanners.length})
            </h2>
            <div className="flex items-center gap-1">
              {(['all', 'active', 'disabled'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={cn(
                    'cursor-pointer rounded px-2 py-1 text-[11px] font-semibold capitalize transition',
                    statusFilter === st
                      ? 'bg-forest text-white'
                      : 'border border-line bg-paper text-muted hover:text-ink'
                  )}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label="Search scanners by name, ID, email, or gate"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search scanner, email, gate..."
              className="w-full rounded-lg border border-line bg-paper py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-faint focus:border-forest focus:bg-card focus:outline-none sm:w-60"
            />
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-forest" aria-hidden="true" />
            <span>Loading gate scanners...</span>
          </div>
        ) : error ? (
          <div className="p-6 text-center text-sm text-rose-800">{error}</div>
        ) : filteredScanners.length === 0 ? (
          <div className="p-10 text-center text-sm text-muted">
            {scanners.length === 0
              ? 'No gate scanners provisioned for this event yet. Create Gate 1 to 4 accounts above.'
              : 'No scanners match your search or status filter.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-paper-deep/50 text-[11px] font-semibold uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-5 py-3.5">Scanner &amp; Activity</th>
                  <th className="px-5 py-3.5">Assigned Gate</th>
                  <th className="px-5 py-3.5">
                    Accepted / Already Scanned / Rejected
                  </th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredScanners.map((scanner) => {
                  const isBusy = togglingId === scanner.scannerId;
                  return (
                    <tr
                      key={scanner.scannerId}
                      className="hover:bg-paper-deep/30"
                    >
                      <td className="px-5 py-4">
                        <div className="font-semibold text-ink">
                          {scanner.scannerName}
                        </div>
                        <div className="font-mono text-xs text-muted">
                          {scanner.scannerId} | {scanner.email}
                        </div>
                        <div className="mt-1 inline-flex items-center gap-1 font-mono text-[11px] text-faint">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          <span>{formatLastScan(scanner.lastScanAt)}</span>
                        </div>
                      </td>
                      <td className="px-5 py-4">
                        <div className="font-medium text-ink">
                          {scanner.assignedGateName}
                        </div>
                        <div className="font-mono text-xs text-muted">
                          {scanner.assignedGateId}
                        </div>
                        {scanner.allowedAccessCategories &&
                          scanner.allowedAccessCategories.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {scanner.allowedAccessCategories
                                .slice(0, 4)
                                .map((cat) => (
                                  <span
                                    key={cat}
                                    className="rounded border border-forest/20 bg-forest-soft px-1.5 py-0.5 text-[10px] font-semibold text-forest"
                                  >
                                    {cat}
                                  </span>
                                ))}
                              {scanner.allowedAccessCategories.length > 4 && (
                                <span className="rounded border border-line bg-paper px-1.5 py-0.5 text-[10px] font-semibold text-muted">
                                  +{scanner.allowedAccessCategories.length - 4}
                                </span>
                              )}
                            </div>
                          )}
                      </td>
                      <td className="px-5 py-4 font-mono text-xs">
                        <span className="font-semibold text-forest">
                          {scanner.successfulEntries} accepted
                        </span>{' '}
                        <span className="text-muted">/</span>{' '}
                        <span className="font-semibold text-amber-800">
                          {scanner.duplicateScans ?? 0} already
                        </span>{' '}
                        <span className="text-muted">/</span>{' '}
                        <span className="font-semibold text-rose-700">
                          {scanner.rejectedScans} rejected
                        </span>
                      </td>
                      <td className="px-5 py-4">
                        <span
                          className={cn(
                            'inline-flex items-center rounded border px-2.5 py-0.5 text-[11px] font-semibold',
                            scanner.active
                              ? 'border-forest/20 bg-forest-soft text-forest'
                              : 'border-rose-200 bg-rose-50 text-rose-800'
                          )}
                        >
                          {scanner.active ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-right">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={
                              !scanner.active || mintingId === scanner.scannerId
                            }
                            onClick={() =>
                              void handleMintLoginLink(scanner, 'open')
                            }
                            title="Launch scanner already signed in"
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-lg bg-forest px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {mintingId === scanner.scannerId ? (
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <ExternalLink
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                            )}
                            <span>Launch</span>
                          </button>

                          <button
                            type="button"
                            disabled={
                              !scanner.active || mintingId === scanner.scannerId
                            }
                            onClick={() =>
                              void handleMintLoginLink(scanner, 'copy')
                            }
                            title="Copy single-use mobile login URL"
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {copiedScannerId === scanner.scannerId ? (
                              <Check
                                className="h-3.5 w-3.5 text-forest"
                                aria-hidden="true"
                              />
                            ) : (
                              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>
                              {copiedScannerId === scanner.scannerId
                                ? 'Copied'
                                : 'Copy Link'}
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openEditModal(scanner)}
                            title="Edit scanner name, gate, or event"
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:opacity-50"
                          >
                            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openPasswordModal(scanner)}
                            title="Set or reset password"
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:opacity-50"
                          >
                            <KeyRound
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            <span>Password</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleActive(scanner)}
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin"
                                aria-hidden="true"
                              />
                            ) : scanner.active ? (
                              <ToggleRight
                                className="h-4 w-4 text-forest"
                                aria-hidden="true"
                              />
                            ) : (
                              <ToggleLeft
                                className="h-4 w-4 text-muted"
                                aria-hidden="true"
                              />
                            )}
                            <span>
                              {scanner.active ? 'Disable' : 'Enable'}
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setRemovingScanner(scanner)}
                            title="Permanently remove scanner account"
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-800 transition hover:bg-rose-100 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Remove</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Edit Scanner Modal */}
      {editingScanner && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-scanner-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-md rounded-lg border border-line bg-card p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div>
                <h3
                  id="edit-scanner-title"
                  className="text-base font-bold text-ink"
                >
                  Edit Scanner Assignment
                </h3>
                <p className="font-mono text-xs text-muted">
                  {editingScanner.scannerId} | {editingScanner.email}
                </p>
              </div>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => setEditingScanner(null)}
                aria-label="Close modal"
                className="cursor-pointer rounded p-1 text-muted hover:bg-paper-deep hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div>
                <label
                  htmlFor="edit-scanner-name"
                  className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
                >
                  Staff / Scanner Name
                </label>
                <input
                  id="edit-scanner-name"
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="edit-gate-id"
                    className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
                  >
                    Gate ID
                  </label>
                  <input
                    id="edit-gate-id"
                    type="text"
                    required
                    value={editGateId}
                    onChange={(e) => setEditGateId(e.target.value)}
                    className="w-full rounded-lg border border-line bg-paper px-3 py-2 font-mono text-sm text-ink focus:border-forest focus:bg-card focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="edit-gate-name"
                    className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
                  >
                    Gate Display Name
                  </label>
                  <input
                    id="edit-gate-name"
                    type="text"
                    required
                    value={editGateName}
                    onChange={(e) => setEditGateName(e.target.value)}
                    className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                  Authorized Team Access Categories
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {Array.from(
                    new Set([
                      ...DEFAULT_TEAM_ACCESS_CATEGORIES,
                      ...teamAvailableCategories,
                      ...editAllowedCategories,
                    ])
                  ).map((cat) => {
                    const selected = editAllowedCategories.some(
                      (c) => c.toLowerCase() === cat.toLowerCase()
                    );
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() =>
                          toggleCategorySelection(
                            cat,
                            editAllowedCategories,
                            setEditAllowedCategories
                          )
                        }
                        className={cn(
                          'cursor-pointer rounded border px-2 py-1 text-xs font-semibold transition',
                          selected
                            ? 'border-forest bg-forest text-white'
                            : 'border-line bg-paper text-muted hover:border-forest'
                        )}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2 flex gap-1.5">
                  <input
                    type="text"
                    value={editCustomCategoryDraft}
                    onChange={(e) => setEditCustomCategoryDraft(e.target.value)}
                    placeholder="Add custom category..."
                    className="flex-1 rounded border border-line bg-paper px-2.5 py-1.5 text-xs text-ink focus:border-forest focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const clean = editCustomCategoryDraft.trim();
                      if (!clean) return;
                      if (
                        !editAllowedCategories.some(
                          (c) => c.toLowerCase() === clean.toLowerCase()
                        )
                      ) {
                        setEditAllowedCategories((prev) => [...prev, clean]);
                      }
                      setEditCustomCategoryDraft('');
                    }}
                    className="cursor-pointer rounded border border-forest/30 bg-forest-soft px-2.5 py-1 text-xs font-semibold text-forest hover:border-forest"
                  >
                    + Add
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="edit-event-id"
                  className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
                >
                  Assigned Event
                </label>
                <select
                  id="edit-event-id"
                  value={editEventId}
                  onChange={(e) => setEditEventId(e.target.value)}
                  className="w-full cursor-pointer rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none"
                >
                  {events.map((ev) => (
                    <option key={ev.slug} value={ev.slug}>
                      {ev.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => setEditingScanner(null)}
                className="min-h-[40px] cursor-pointer rounded-lg border border-line bg-paper px-4 py-2 text-xs font-semibold text-ink hover:bg-paper-deep"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {savingEdit && (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                )}
                <span>Save Assignment</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reset Password Modal */}
      {passwordModalScanner && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-pass-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
        >
          <form
            onSubmit={handleConfirmResetPassword}
            className="w-full max-w-md rounded-lg border border-line bg-card p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div>
                <h3
                  id="reset-pass-title"
                  className="text-base font-bold text-ink"
                >
                  Reset Scanner Password
                </h3>
                <p className="font-mono text-xs text-muted">
                  {passwordModalScanner.scannerName} ({passwordModalScanner.scannerId})
                </p>
              </div>
              <button
                type="button"
                disabled={savingPassword}
                onClick={() => setPasswordModalScanner(null)}
                aria-label="Close modal"
                className="cursor-pointer rounded p-1 text-muted hover:bg-paper-deep hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4">
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="reset-pass-input"
                  className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted"
                >
                  New Password (min 6 characters)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setNewPasswordDraft(generateStrongPassword());
                    setShowResetPassword(true);
                  }}
                  className="cursor-pointer font-mono text-[10px] font-semibold text-forest hover:underline"
                >
                  Generate Strong Password
                </button>
              </div>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    id="reset-pass-input"
                    type={showResetPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={newPasswordDraft}
                    onChange={(e) => setNewPasswordDraft(e.target.value)}
                    placeholder="Enter new password"
                    className="w-full rounded-lg border border-line bg-paper py-2.5 pl-3 pr-9 font-mono text-sm text-ink focus:border-forest focus:bg-card focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetPassword((p) => !p)}
                    aria-label={
                      showResetPassword ? 'Hide password' : 'Show password'
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer text-muted hover:text-ink"
                  >
                    {showResetPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  disabled={!newPasswordDraft}
                  onClick={async () => {
                    await navigator.clipboard.writeText(newPasswordDraft);
                    setCopiedNewPass(true);
                    setTimeout(() => setCopiedNewPass(false), 1800);
                  }}
                  className="inline-flex min-h-[42px] cursor-pointer items-center gap-1 rounded-lg border border-line bg-paper px-3 text-xs font-semibold text-ink hover:border-forest disabled:opacity-40"
                >
                  {copiedNewPass ? (
                    <Check className="h-3.5 w-3.5 text-forest" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedNewPass ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={savingPassword}
                onClick={() => setPasswordModalScanner(null)}
                className="min-h-[40px] cursor-pointer rounded-lg border border-line bg-paper px-4 py-2 text-xs font-semibold text-ink hover:bg-paper-deep"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPassword || newPasswordDraft.trim().length < 6}
                className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {savingPassword && (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                )}
                <span>Update Password</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Remove Scanner Confirmation Modal */}
      {removingScanner && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="remove-scanner-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-line bg-card p-6 shadow-xl">
            <h3
              id="remove-scanner-title"
              className="text-base font-bold text-ink"
            >
              Remove Scanner {removingScanner.scannerName}?
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              This permanently revokes login access for{' '}
              <span className="font-mono font-semibold text-ink">
                {removingScanner.scannerId}
              </span>{' '}
              ({removingScanner.email}). Historical gate scan logs will remain
              intact for audit records.
            </p>
            <div className="mt-6 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setRemovingScanner(null)}
                className="min-h-[40px] cursor-pointer rounded-lg border border-line bg-paper px-4 py-2 text-xs font-semibold text-ink hover:bg-paper-deep"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmRemoveScanner()}
                className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {deleting && (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                )}
                <span>Remove Scanner</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
