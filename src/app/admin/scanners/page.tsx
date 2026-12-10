'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  ToggleLeft,
  ToggleRight,
  Trash2,
} from 'lucide-react';
import { useAuth } from '@/lib/firebase/auth-context';
import type { ScannerDocument } from '@/lib/ticketing/types';
import { cn } from '@/lib/utils';

export default function AdminScannersPage() {
  const { user } = useAuth();
  const [scanners, setScanners] = useState<ScannerDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const [scannerName, setScannerName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [assignedGateId, setAssignedGateId] = useState('GATE-1');
  const [assignedGateName, setAssignedGateName] = useState('Gate 1');
  const [submitting, setSubmitting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [copiedScannerId, setCopiedScannerId] = useState<string | null>(null);
  const [mintingId, setMintingId] = useState<string | null>(null);

  const getAuthHeaders = useCallback(async (): Promise<HeadersInit> => {
    const token = user ? await user.getIdToken() : undefined;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [user]);

  const loadScanners = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/scanners', {
        headers,
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error || 'Unable to load gate scanners.');
        return;
      }
      setScanners((json.scanners as ScannerDocument[]) ?? []);
    } catch {
      setError('Network error loading gate scanners.');
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/admin/scanners', {
          headers,
          cache: 'no-store',
        });
        const json = await res.json();
        if (!active) return;
        if (!res.ok) {
          setError(json?.error || 'Unable to load gate scanners.');
          return;
        }
        setScanners((json.scanners as ScannerDocument[]) ?? []);
      } catch {
        if (active) {
          setError('Network error loading gate scanners.');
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
        message: `Scanner "${json.scanner.scannerName}" (${json.scanner.scannerId}) created for ${json.scanner.assignedGateName}.`,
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
          message: `Copied single-use 3-minute login link for ${scanner.scannerName} (${scanner.scannerId}). Open on phone to launch /scanner directly.`,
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

  const handleRemoveScanner = async (scanner: ScannerDocument) => {
    const confirmed = window.confirm(
      `Remove gate scanner "${scanner.scannerName}" (${scanner.scannerId} / ${scanner.email})?\n\nThis permanently revokes and deletes this staff member's login access while keeping historical gate scan logs intact.`
    );
    if (!confirmed) return;

    setTogglingId(scanner.scannerId);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/admin/scanners?scannerId=${encodeURIComponent(scanner.scannerId)}`,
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
        message: `Removed scanner staff ${scanner.scannerName} (${scanner.scannerId}). Login access permanently deleted.`,
      });
      await loadScanners();
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error removing scanner account.',
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleResetPassword = async (scanner: ScannerDocument) => {
    const newPass = window.prompt(
      `Enter new password (min 6 characters) for ${scanner.scannerName} (${scanner.scannerId} / ${scanner.email}):`
    );
    if (!newPass || newPass.trim().length < 6) {
      if (newPass !== null) {
        setFeedback({
          ok: false,
          message: 'Password must be at least 6 characters.',
        });
      }
      return;
    }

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
          password: newPass.trim(),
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
        message: `Updated password for ${scanner.scannerName} (${scanner.scannerId}).`,
      });
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error updating scanner password.',
      });
    } finally {
      setTogglingId(null);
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
            Create and manage multiple authenticated gate scanner terminals operating
            simultaneously against Firestore.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/scanner"
            target="_blank"
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper px-3.5 py-2 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>Open Scanner Terminal</span>
          </Link>
          <button
            type="button"
            onClick={() => void loadScanners()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-forest px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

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

      {/* Create New Gate Scanner Account */}
      <form
        onSubmit={handleCreateScanner}
        className="rounded-2xl border border-line bg-paper p-5 shadow-sm"
      >
        <div className="mb-4 flex items-center gap-2">
          <Plus className="h-4 w-4 text-forest" />
          <h2 className="text-base font-semibold text-ink">
            Provision New Gate Scanner Account
          </h2>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted">
              Staff / Scanner Name
            </label>
            <input
              type="text"
              required
              value={scannerName}
              onChange={(e) => setScannerName(e.target.value)}
              placeholder="Scanner Staff A"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-muted">
              Login Email
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="gate1@jaymediamanagement.com"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-muted">
              Password (6+ chars)
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Min 6 characters"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-muted">
              Gate ID
            </label>
            <input
              type="text"
              required
              value={assignedGateId}
              onChange={(e) => setAssignedGateId(e.target.value)}
              placeholder="GATE-1"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 font-mono text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-muted">
              Gate Display Name
            </label>
            <input
              type="text"
              required
              value={assignedGateName}
              onChange={(e) => setAssignedGateName(e.target.value)}
              placeholder="Gate 1 - North"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Creating Scanner...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>Create Gate Scanner</span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* Existing Scanners Table */}
      <div className="overflow-hidden rounded-2xl border border-line bg-paper shadow-sm">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-forest" />
            <span>Loading gate scanners...</span>
          </div>
        ) : error ? (
          <div className="p-6 text-center text-sm text-rose-700">{error}</div>
        ) : scanners.length === 0 ? (
          <div className="p-10 text-center text-sm text-muted">
            No gate scanners provisioned yet. Create Gate 1–4 scanner accounts above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-paper-deep/50 text-[11px] font-semibold uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-5 py-3.5">Scanner</th>
                  <th className="px-5 py-3.5">Assigned Gate</th>
                  <th className="px-5 py-3.5">Accepted / Already / Rejected</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {scanners.map((scanner) => {
                  const isBusy = togglingId === scanner.scannerId;
                  return (
                    <tr key={scanner.scannerId} className="hover:bg-paper-deep/30">
                      <td className="px-5 py-4">
                        <div className="font-semibold text-ink">{scanner.scannerName}</div>
                        <div className="font-mono text-xs text-muted">
                          {scanner.scannerId} • {scanner.email}
                        </div>
                      </td>
                      <td className="px-5 py-4">
                        <div className="font-medium text-ink">{scanner.assignedGateName}</div>
                        <div className="font-mono text-xs text-muted">{scanner.assignedGateId}</div>
                      </td>
                      <td className="px-5 py-4">
                        <span className="font-semibold text-forest">
                          {scanner.successfulEntries} ok
                        </span>{' '}
                        <span className="text-muted">/</span>{' '}
                        <span className="font-semibold text-amber-700">
                          {scanner.duplicateScans ?? 0} already
                        </span>{' '}
                        <span className="text-muted">/</span>{' '}
                        <span className="font-semibold text-rose-600">
                          {scanner.rejectedScans} rejected
                        </span>
                      </td>
                      <td className="px-5 py-4">
                        <span
                          className={cn(
                            'inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold',
                            scanner.active
                              ? 'border-forest/20 bg-forest-soft text-forest'
                              : 'border-rose-200 bg-rose-50 text-rose-700'
                          )}
                        >
                          {scanner.active ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-right">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={!scanner.active || mintingId === scanner.scannerId}
                            onClick={() => void handleMintLoginLink(scanner, 'open')}
                            title="Launch scanner already signed in"
                            className="inline-flex items-center gap-1 rounded-lg bg-forest px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-accent-hover disabled:opacity-40"
                          >
                            {mintingId === scanner.scannerId ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <ExternalLink className="h-3.5 w-3.5" />
                            )}
                            <span>Launch</span>
                          </button>

                          <button
                            type="button"
                            disabled={!scanner.active || mintingId === scanner.scannerId}
                            onClick={() => void handleMintLoginLink(scanner, 'copy')}
                            title="Copy one-click mobile login URL"
                            className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:opacity-40"
                          >
                            {copiedScannerId === scanner.scannerId ? (
                              <Check className="h-3.5 w-3.5 text-forest" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {copiedScannerId === scanner.scannerId ? 'Copied' : 'Copy Link'}
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleResetPassword(scanner)}
                            title="Set or reset password"
                            className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:opacity-50"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                            <span>Password</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleActive(scanner)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-forest hover:text-forest disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : scanner.active ? (
                              <ToggleRight className="h-4 w-4 text-forest" />
                            ) : (
                              <ToggleLeft className="h-4 w-4 text-muted" />
                            )}
                            <span>{scanner.active ? 'Disable' : 'Enable'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRemoveScanner(scanner)}
                            title="Permanently remove staff scanner account"
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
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
    </div>
  );
}
