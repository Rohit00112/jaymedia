'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { getFirebaseAuth } from '@/lib/firebase/client';
import { useAuth } from '@/lib/firebase/auth-context';
import { siteConfig } from '@/config/site';
import type {
  PreviousCheckInDetails,
  ScanLogDocument,
  ScanResultType,
  ScannerDocument,
} from '@/lib/ticketing/types';
import QrCameraScanner from './components/QrCameraScanner';

interface VerifyTicketScanResponse {
  valid: boolean;
  statusCode: number;
  scanResult: ScanResultType;
  message: string;
  rejectionReason: string | null;
  scanId: string;
  timestamp: string;
  ticket?: {
    ticketId: string;
    bookingId: string;
    guestNumber: number;
    totalGuestsInBooking: number;
    guestName: string;
    ticketCategory: string;
    checkedInAt: string;
    gateId: string;
    gateName: string;
    scannerId: string;
    scannerName: string;
  };
  previousCheckIn?: PreviousCheckInDetails | null;
}

type ScanUiStatus =
  | 'READY'
  | 'CAMERA_ACTIVE'
  | 'VERIFYING'
  | 'SUCCESS'
  | 'REJECTED'
  | 'NETWORK_ERROR';

interface NetworkFailureState {
  tokenAttempted: string;
  message: string;
}

function formatDateTime(iso?: string): string {
  if (!iso) return 'Just now';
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

export default function GateScannerPage() {
  const router = useRouter();
  const { user, loading: authLoading, logout } = useAuth();

  const [scanner, setScanner] = useState<ScannerDocument | null>(null);
  const [recentLogs, setRecentLogs] = useState<ScanLogDocument[]>([]);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileError, setProfileError] = useState('');

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<'inactive' | 'starting' | 'streaming' | 'error'>(
    'inactive'
  );
  const [manualToken, setManualToken] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [scanResult, setScanResult] = useState<VerifyTicketScanResponse | null>(null);
  const [networkError, setNetworkError] = useState<NetworkFailureState | null>(null);
  const [autoResetSeconds, setAutoResetSeconds] = useState<number>(0);

  const verifyingRef = useRef(false);

  const fetchScannerProfile = useCallback(async () => {
    const auth = getFirebaseAuth();
    const currentUser = auth.currentUser;
    if (!currentUser) return;

    setProfileLoading(true);
    setProfileError('');

    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch('/api/scanner/me', {
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
        cache: 'no-store',
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setScanner(null);
        setProfileError(
          typeof data?.error === 'string'
            ? data.error
            : 'Unauthorized or deactivated scanner account.'
        );
        return;
      }

      setScanner(data.scanner as ScannerDocument);
      setRecentLogs((data.recentLogs as ScanLogDocument[]) ?? []);
    } catch {
      setProfileError('Unable to reach scanner server. Check gate network connectivity.');
    } finally {
      setProfileLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace('/scanner/login');
      return;
    }
    if (!authLoading && user) {
      let active = true;
      (async () => {
        const auth = getFirebaseAuth();
        const currentUser = auth.currentUser;
        if (!currentUser) return;
        try {
          const idToken = await currentUser.getIdToken();
          const res = await fetch('/api/scanner/me', {
            headers: {
              Authorization: `Bearer ${idToken}`,
            },
            cache: 'no-store',
          });
          const data = await res.json().catch(() => ({}));
          if (!active) return;
          if (!res.ok) {
            setScanner(null);
            setProfileError(
              typeof data?.error === 'string'
                ? data.error
                : 'Unauthorized or deactivated scanner account.'
            );
            return;
          }
          setScanner(data.scanner as ScannerDocument);
          setRecentLogs((data.recentLogs as ScanLogDocument[]) ?? []);
          setProfileError('');
        } catch {
          if (active) {
            setProfileError('Unable to reach scanner server. Check gate network connectivity.');
          }
        } finally {
          if (active) {
            setProfileLoading(false);
          }
        }
      })();
      return () => {
        active = false;
      };
    }
  }, [authLoading, user, router]);

  const dismissOverlay = useCallback(() => {
    setScanResult(null);
    setNetworkError(null);
    setAutoResetSeconds(0);
  }, []);

  // Automatically prepare for the next scan after a green SUCCESS screen
  useEffect(() => {
    if (!scanResult || scanResult.scanResult !== 'SUCCESS') {
      return;
    }

    const countdownInterval = window.setInterval(() => {
      setAutoResetSeconds((prev) => {
        if (prev <= 1) {
          window.clearInterval(countdownInterval);
          setScanResult(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(countdownInterval);
    };
  }, [scanResult]);

  const verifySubmittedToken = useCallback(
    async (rawInput: string) => {
      const trimmed = rawInput.trim();
      if (!trimmed || verifyingRef.current) return;

      const auth = getFirebaseAuth();
      const currentUser = auth.currentUser;
      if (!currentUser) {
        router.replace('/scanner/login');
        return;
      }

      verifyingRef.current = true;
      setVerifying(true);
      setNetworkError(null);
      setScanResult(null);
      setAutoResetSeconds(0);

      try {
        const idToken = await currentUser.getIdToken();
        const res = await fetch('/api/scanner/verify', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ token: trimmed }),
        });

        const data = (await res.json().catch(() => null)) as VerifyTicketScanResponse | null;
        if (!data || typeof data.scanResult !== 'string') {
          setNetworkError({
            tokenAttempted: trimmed,
            message: `Unexpected server response (${res.status}). Do NOT allow entry — retry verification.`,
          });
          return;
        }

        if (data.scanResult === 'SUCCESS') {
          setAutoResetSeconds(4);
        }
        setScanResult(data);
        setManualToken('');

        // Refresh scanner counters and recent activity feed in background
        void fetchScannerProfile();
      } catch {
        setNetworkError({
          tokenAttempted: trimmed,
          message:
            'Network request failed before server confirmation. Do NOT allow entry — verify gate Wi-Fi/LTE and retry.',
        });
      } finally {
        verifyingRef.current = false;
        setVerifying(false);
      }
    },
    [fetchScannerProfile, router]
  );

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void verifySubmittedToken(manualToken);
  };

  const handleSignOut = async () => {
    setCameraActive(false);
    await logout();
    router.replace('/scanner/login');
  };

  let currentUiStatus: ScanUiStatus = 'READY';
  if (networkError) {
    currentUiStatus = 'NETWORK_ERROR';
  } else if (scanResult?.scanResult === 'SUCCESS') {
    currentUiStatus = 'SUCCESS';
  } else if (scanResult) {
    currentUiStatus = 'REJECTED';
  } else if (verifying) {
    currentUiStatus = 'VERIFYING';
  } else if (cameraActive && cameraStatus === 'streaming') {
    currentUiStatus = 'CAMERA_ACTIVE';
  }

  if (authLoading || (user && profileLoading && !scanner && !profileError)) {
    return (
      <div className="flex min-h-screen items-center justify-center gap-2.5 bg-paper font-sans text-sm text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-forest" />
        <span>Connecting to JAY MEDIA Gate Control...</span>
      </div>
    );
  }

  if (profileError && !scanner) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper-deep px-4 text-ink">
        <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
            <XCircle className="h-6 w-6" />
          </div>
          <h1 className="display text-lg font-bold text-ink">Scanner Session Blocked</h1>
          <p className="mt-2 text-center text-sm leading-relaxed text-muted">{profileError}</p>
          <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={() => void fetchScannerProfile()}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-line bg-paper-deep px-4 py-2.5 text-sm font-medium text-ink transition hover:bg-sand"
            >
              <RefreshCw className="h-4 w-4" />
              Retry
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-700"
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!scanner) {
    return null;
  }

  const overlayPaused = Boolean(verifying || scanResult || networkError);

  return (
    <div className="min-h-screen bg-paper-deep pb-16 text-ink">
      {/* Sticky Top Gate Header */}
      <header className="sticky top-0 z-30 border-b border-line bg-white/95 px-4 py-3 backdrop-blur-md">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Image
              src={siteConfig.logo}
              alt="Jay Media Management"
              width={92}
              height={32}
              className="hidden h-7 w-auto shrink-0 object-contain sm:block"
              priority
            />
            <div className="hidden h-7 w-px bg-line sm:block" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full border border-forest/15 bg-accent-soft px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-forest">
                  <ShieldCheck className="h-3 w-3" />
                  {scanner.assignedGateName}
                </span>
                <span className="truncate font-mono text-[11px] font-medium text-muted">
                  {scanner.scannerId}
                </span>
              </div>
              <h1 className="mt-0.5 truncate text-sm font-bold text-ink sm:text-base">
                {scanner.scannerName}
              </h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span
              className={`rounded-full border px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider ${
                currentUiStatus === 'CAMERA_ACTIVE'
                  ? 'border-forest/25 bg-accent-soft text-forest'
                  : currentUiStatus === 'VERIFYING'
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : currentUiStatus === 'NETWORK_ERROR' || currentUiStatus === 'REJECTED'
                  ? 'border-rose-200 bg-rose-50 text-rose-700'
                  : 'border-line bg-paper-deep text-muted'
              }`}
            >
              {currentUiStatus.replace('_', ' ')}
            </span>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              title="Sign Out"
              aria-label="Sign Out"
              className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-white px-2.5 py-2 text-xs font-medium text-muted transition hover:border-line-strong hover:bg-paper-deep hover:text-ink"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-5 px-4 pt-5">
        {/* Scanner Telemetry Counters */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-line bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                Accepted
              </p>
              <span className="h-2 w-2 rounded-full bg-forest" aria-hidden="true" />
            </div>
            <p className="mono mt-2 text-2xl font-bold text-forest">
              {scanner.successfulEntries}
            </p>
          </div>

          <div className="rounded-2xl border border-line bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                Already Scanned
              </p>
              <span className="h-2 w-2 rounded-full bg-gold" aria-hidden="true" />
            </div>
            <p className="mono mt-2 text-2xl font-bold text-amber-700">
              {scanner.duplicateScans ?? 0}
            </p>
          </div>

          <div className="rounded-2xl border border-line bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                Rejected
              </p>
              <span className="h-2 w-2 rounded-full bg-rose-600" aria-hidden="true" />
            </div>
            <p className="mono mt-2 text-2xl font-bold text-rose-700">
              {scanner.rejectedScans}
            </p>
          </div>

          <div className="rounded-2xl border border-forest bg-forest p-4 text-cream shadow-xs">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-gold">
              Assigned Gate
            </p>
            <p className="mono mt-1.5 truncate text-base font-bold text-white">
              {scanner.assignedGateId}
            </p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-cream/70">
              {scanner.totalScans} total scans
            </p>
          </div>
        </section>

        {/* Live Camera QR Scanner */}
        <section className="rounded-2xl border border-line bg-white p-4 shadow-xs sm:p-5">
          <div className="mb-3.5 flex items-center justify-between gap-2">
            <div>
              <span className="eyebrow text-[10px] text-accent">Entry Verification</span>
              <div className="mt-0.5 flex items-center gap-2">
                <ScanLine className="h-4 w-4 text-forest" />
                <h2 className="text-sm font-bold text-ink">Live QR Ticket Scanner</h2>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCameraActive((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                cameraActive
                  ? 'border border-line bg-paper-deep text-ink hover:bg-sand'
                  : 'bg-forest text-white shadow-xs hover:bg-accent-hover'
              }`}
            >
              {cameraActive ? (
                <>
                  <CameraOff className="h-3.5 w-3.5" />
                  Stop Camera
                </>
              ) : (
                <>
                  <Camera className="h-3.5 w-3.5" />
                  Start Camera
                </>
              )}
            </button>
          </div>

          <QrCameraScanner
            active={cameraActive}
            paused={overlayPaused}
            onScan={(decoded) => void verifySubmittedToken(decoded)}
            onStatusChange={setCameraStatus}
          />
        </section>

        {/* Manual Token Verification Fallback */}
        <section className="rounded-2xl border border-line bg-white p-4 shadow-xs sm:p-5">
          <div className="mb-1.5 flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-forest" />
            <h2 className="text-sm font-bold text-ink">Manual QR Token Entry</h2>
          </div>
          <p className="mb-3 text-left text-xs leading-relaxed text-muted">
            Paste scanned QR token (<code className="font-mono text-forest">JMM2_...</code>), QR URL, or handheld barcode scanner input.
          </p>
          <form onSubmit={handleManualSubmit} className="flex gap-2">
            <input
              type="text"
              value={manualToken}
              onChange={(e) => setManualToken(e.target.value)}
              placeholder="JMM2_..."
              disabled={verifying}
              className="min-w-0 flex-1 rounded-xl border border-line bg-paper-deep px-3.5 py-2.5 font-mono text-xs text-ink placeholder:text-faint focus:border-forest focus:bg-white focus:outline-none focus:ring-2 focus:ring-forest/15"
            />
            <button
              type="submit"
              disabled={verifying || !manualToken.trim()}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-forest px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {verifying ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Checking
                </>
              ) : (
                'Verify'
              )}
            </button>
          </form>
        </section>

        {/* Recent Gate Activity Feed */}
        <section className="rounded-2xl border border-line bg-white p-4 shadow-xs sm:p-5">
          <div className="mb-3.5 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-forest" />
              <h2 className="text-sm font-bold text-ink">Recent Gate Scans</h2>
            </div>
            <button
              type="button"
              onClick={() => void fetchScannerProfile()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper-deep px-2.5 py-1.5 text-xs font-medium text-ink transition hover:border-line-strong hover:bg-sand"
            >
              <RefreshCw className="h-3 w-3 text-forest" />
              Refresh
            </button>
          </div>

          {recentLogs.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line bg-paper-deep py-7 text-center text-xs text-muted">
              No scan attempts recorded yet by this terminal.
            </p>
          ) : (
            <div className="space-y-2">
              {recentLogs.slice(0, 15).map((log) => {
                const isOk = log.scanResult === 'SUCCESS';
                const isAlreadyScanned = log.scanResult === 'ALREADY_USED';
                return (
                  <div
                    key={log.scanId}
                    className="flex items-start justify-between gap-3 rounded-xl border border-line bg-paper-deep/60 p-3 transition-colors hover:bg-paper-deep"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                            isOk
                              ? 'border-forest/20 bg-accent-soft text-forest'
                              : isAlreadyScanned
                              ? 'border-amber-200 bg-amber-50 text-amber-800'
                              : 'border-rose-200 bg-rose-50 text-rose-700'
                          }`}
                        >
                          {isAlreadyScanned ? 'ALREADY SCANNED' : log.scanResult}
                        </span>
                        <span className="truncate font-mono text-xs font-semibold text-ink">
                          {log.ticketId ?? 'UNKNOWN-TICKET'}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-left text-xs text-muted">
                        {log.guestName ? `${log.guestName} • ` : ''}
                        {log.rejectionReason ?? 'Checked in successfully'}
                      </p>
                    </div>
                    <span className="mono shrink-0 text-[11px] text-faint">
                      {formatDateTime(log.timestamp)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>

      {/* FULL-SCREEN PROMINENT RESULT / NETWORK ERROR OVERLAY */}
      {(scanResult || networkError) && (
        <div
          role="dialog"
          aria-modal="true"
          className={`fixed inset-0 z-50 flex flex-col justify-between p-6 ${
            networkError || scanResult?.scanResult !== 'SUCCESS'
              ? 'bg-rose-800 text-white'
              : 'bg-forest text-cream'
          }`}
        >
          <div className="mx-auto flex w-full max-w-md items-center justify-between font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-white/80">
            <span>{scanner.assignedGateName}</span>
            <span>{scanner.scannerId}</span>
          </div>

          <div className="mx-auto my-auto w-full max-w-md text-center">
            {networkError ? (
              <>
                <WifiOff className="mx-auto mb-4 h-16 w-16 text-white" />
                <h2 className="display-tight text-3xl font-bold text-white">
                  NETWORK ERROR
                </h2>
                <p className="mt-3 rounded-2xl border border-white/20 bg-black/20 p-4 text-center text-sm font-medium leading-relaxed text-rose-50">
                  {networkError.message}
                </p>
                <div className="mt-6 flex flex-col gap-3">
                  <button
                    type="button"
                    onClick={() => void verifySubmittedToken(networkError.tokenAttempted)}
                    className="w-full rounded-xl bg-white px-6 py-4 text-base font-bold text-rose-800 shadow-lg transition hover:bg-rose-50"
                  >
                    Retry Verification
                  </button>
                  <button
                    type="button"
                    onClick={dismissOverlay}
                    className="w-full rounded-xl border border-white/30 bg-black/15 px-6 py-3.5 text-sm font-semibold text-white transition hover:bg-black/25"
                  >
                    Dismiss Without Entry
                  </button>
                </div>
              </>
            ) : scanResult?.scanResult === 'SUCCESS' ? (
              <>
                <CheckCircle2 className="mx-auto mb-3 h-16 w-16 text-gold" />
                <p className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-gold">
                  Verified Atomic Entry
                </p>
                <h2 className="display-tight mt-1 text-4xl font-bold text-white">
                  ENTRY ALLOWED
                </h2>

                <div className="mt-6 space-y-3 rounded-2xl border border-white/15 bg-white p-5 text-left text-ink shadow-xl">
                  <div>
                    <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                      Guest Name
                    </p>
                    <p className="mt-0.5 text-xl font-bold text-ink">
                      {scanResult.ticket?.guestName ?? 'Guest'}
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-3 border-t border-line pt-3">
                    <div>
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                        Category
                      </p>
                      <p className="mt-0.5 text-sm font-semibold text-forest">
                        {scanResult.ticket?.ticketCategory ?? 'General'} ({scanResult.ticket?.guestNumber ?? 1}/
                        {scanResult.ticket?.totalGuestsInBooking ?? 1})
                      </p>
                    </div>
                    <div>
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                        Ticket ID
                      </p>
                      <p className="mono mt-0.5 text-sm font-bold text-ink">
                        {scanResult.ticket?.ticketId}
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 border-t border-line pt-3">
                    <div>
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                        Gate
                      </p>
                      <p className="mt-0.5 text-sm font-semibold text-ink">
                        {scanner.assignedGateName}
                      </p>
                    </div>
                    <div>
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                        Entry Time
                      </p>
                      <p className="mono mt-0.5 text-sm font-semibold text-ink">
                        {formatDateTime(scanResult.ticket?.checkedInAt ?? scanResult.timestamp)}
                      </p>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={dismissOverlay}
                  className="mt-6 w-full rounded-xl bg-white px-6 py-4 text-base font-bold text-forest shadow-lg transition hover:bg-cream/95"
                >
                  Scan Next Guest {autoResetSeconds > 0 ? `(${autoResetSeconds}s)` : ''}
                </button>
              </>
            ) : (
              <>
                <AlertTriangle className="mx-auto mb-3 h-16 w-16 text-white" />
                <p className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-rose-200">
                  Do Not Allow Entry
                </p>
                <h2 className="display-tight mt-1 text-3xl font-bold text-white">
                  {scanResult?.scanResult === 'ALREADY_USED'
                    ? 'ALREADY USED'
                    : scanResult?.scanResult === 'CANCELLED'
                    ? 'TICKET CANCELLED'
                    : 'INVALID TICKET'}
                </h2>
                <p className="mt-3 rounded-2xl border border-white/20 bg-black/20 p-4 text-center text-sm font-medium leading-relaxed text-rose-50">
                  {scanResult?.rejectionReason ??
                    scanResult?.message ??
                    'Ticket could not be verified.'}
                </p>

                {(scanResult?.ticket || scanResult?.previousCheckIn) && (
                  <div className="mt-4 space-y-2 rounded-2xl border border-white/15 bg-white p-4 text-left text-xs text-ink shadow-xl">
                    {scanResult.ticket && (
                      <div className="flex justify-between gap-2">
                        <span className="text-muted">Ticket / Guest</span>
                        <span className="font-semibold text-ink">
                          {scanResult.ticket.ticketId} • {scanResult.ticket.guestName}
                        </span>
                      </div>
                    )}
                    {scanResult.previousCheckIn?.checkedInAt && (
                      <div className="flex justify-between gap-2 border-t border-line pt-2">
                        <span className="text-muted">First Checked In</span>
                        <span className="mono font-semibold text-ink">
                          {formatDateTime(scanResult.previousCheckIn.checkedInAt)}
                        </span>
                      </div>
                    )}
                    {(scanResult.previousCheckIn?.gateName || scanResult.previousCheckIn?.gateId) && (
                      <div className="flex justify-between gap-2 border-t border-line pt-2">
                        <span className="text-muted">First Gate</span>
                        <span className="font-semibold text-ink">
                          {scanResult.previousCheckIn.gateName ??
                            scanResult.previousCheckIn.gateId}
                        </span>
                      </div>
                    )}
                    {(scanResult.previousCheckIn?.checkedInByName ||
                      scanResult.previousCheckIn?.checkedInBy) && (
                      <div className="flex justify-between gap-2 border-t border-line pt-2">
                        <span className="text-muted">Scanned By</span>
                        <span className="font-semibold text-ink">
                          {scanResult.previousCheckIn.checkedInByName ??
                            scanResult.previousCheckIn.checkedInBy}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={dismissOverlay}
                  className="mt-6 w-full rounded-xl bg-white px-6 py-4 text-base font-bold text-rose-800 shadow-lg transition hover:bg-rose-50"
                >
                  Dismiss &amp; Scan Next
                </button>
              </>
            )}
          </div>

          <div className="mx-auto w-full max-w-md text-center font-mono text-[11px] uppercase tracking-[0.14em] text-white/75">
            JAY MEDIA Gate Control • Real-Time Verification
          </div>
        </div>
      )}
    </div>
  );
}
