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
  Volume2,
  VolumeX,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { getFirebaseAuth } from '@/lib/firebase/client';
import { useAuth } from '@/lib/firebase/auth-context';
import { siteConfig } from '@/config/site';
import { cn } from '@/lib/utils';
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
    categorySequence?: number;
    totalGuestsInBooking: number;
    guestName: string;
    ticketCategory: string;
    checkedInAt: string | null;
    gateId: string | null;
    gateName: string | null;
    scannerId: string;
    scannerName: string;
  };
  previousCheckIn?: PreviousCheckInDetails | null;
  logEntry?: ScanLogDocument;
  updatedCounters?: {
    totalScans: number;
    successfulEntries: number;
    duplicateScans: number;
    rejectedScans: number;
    lastScanAt: string;
  };
}

type ScanUiStatus =
  | 'READY'
  | 'CAMERA_ACTIVE'
  | 'VERIFYING'
  | 'SUCCESS'
  | 'ALREADY_SCANNED'
  | 'REJECTED'
  | 'NETWORK_ERROR';

interface NetworkFailureState {
  tokenAttempted: string;
  message: string;
}

function formatDateTime(iso?: string | null): string {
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

/**
 * Synthesizes crisp gate feedback tones using the Web Audio API (zero external audio files).
 */
function playScanFeedback(
  kind: 'success' | 'duplicate' | 'error',
  soundEnabled: boolean
) {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      if (kind === 'success') navigator.vibrate(80);
      else if (kind === 'duplicate') navigator.vibrate([120, 70, 120]);
      else navigator.vibrate([220, 80, 220]);
    } catch {
      // Vibration blocked
    }
  }

  if (!soundEnabled || typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const tone = (
      freq: number,
      startOffset: number,
      duration: number,
      type: OscillatorType = 'sine',
      gainLevel = 0.22
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(gainLevel, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(
        0.001,
        now + startOffset + duration
      );
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    if (kind === 'success') {
      tone(880, 0, 0.1, 'sine', 0.22);
      tone(1320, 0.09, 0.18, 'sine', 0.22);
    } else if (kind === 'duplicate') {
      tone(520, 0, 0.13, 'triangle', 0.26);
      tone(420, 0.16, 0.18, 'triangle', 0.26);
    } else {
      tone(240, 0, 0.22, 'sawtooth', 0.18);
      tone(180, 0.24, 0.26, 'sawtooth', 0.18);
    }

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Ignore audio context autoplay restrictions
  }
}

export default function GateScannerPage() {
  const router = useRouter();
  const { user, loading: authLoading, logout } = useAuth();

  const [scanner, setScanner] = useState<ScannerDocument | null>(null);
  const [recentLogs, setRecentLogs] = useState<ScanLogDocument[]>([]);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileError, setProfileError] = useState('');

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<
    'inactive' | 'starting' | 'streaming' | 'error'
  >('inactive');
  const [manualToken, setManualToken] = useState('');
  const [handheldMode, setHandheldMode] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [isOnline, setIsOnline] = useState(true);

  const [verifying, setVerifying] = useState(false);
  const [scanResult, setScanResult] = useState<VerifyTicketScanResponse | null>(
    null
  );
  const [networkError, setNetworkError] = useState<NetworkFailureState | null>(
    null
  );
  const [autoResetSeconds, setAutoResetSeconds] = useState<number>(0);

  const verifyingRef = useRef(false);
  const manualInputRef = useRef<HTMLInputElement | null>(null);

  // Persist sound toggle & monitor online status
  useEffect(() => {
    if (typeof window === 'undefined') return;
    queueMicrotask(() => {
      const savedSound = window.localStorage.getItem('jmm_scanner_sound');
      if (savedSound === '0') setSoundEnabled(false);
      setIsOnline(navigator.onLine);
    });

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const toggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('jmm_scanner_sound', next ? '1' : '0');
      }
      return next;
    });
  };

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
      setProfileError(
        'Unable to reach scanner server. Check gate network connectivity.'
      );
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
      queueMicrotask(() => {
        void fetchScannerProfile();
      });
    }
  }, [authLoading, user, router, fetchScannerProfile]);

  const dismissOverlay = useCallback(() => {
    setScanResult(null);
    setNetworkError(null);
    setAutoResetSeconds(0);
    if (handheldMode) {
      window.setTimeout(() => {
        manualInputRef.current?.focus();
      }, 40);
    }
  }, [handheldMode]);

  // Keyboard shortcuts (Escape / Enter / Space) dismiss the result overlay immediately
  useEffect(() => {
    if (!scanResult && !networkError) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        dismissOverlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [scanResult, networkError, dismissOverlay]);

  // Keep manual input focused in Handheld USB/Bluetooth Barcode Scanner Mode
  useEffect(() => {
    if (handheldMode && !cameraActive && !scanResult && !networkError && !verifying) {
      manualInputRef.current?.focus();
    }
  }, [handheldMode, cameraActive, scanResult, networkError, verifying]);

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
          if (handheldMode) {
            window.setTimeout(() => manualInputRef.current?.focus(), 40);
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(countdownInterval);
    };
  }, [scanResult, handheldMode]);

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

        const data = (await res
          .json()
          .catch(() => null)) as VerifyTicketScanResponse | null;
        if (!data || typeof data.scanResult !== 'string') {
          playScanFeedback('error', soundEnabled);
          setNetworkError({
            tokenAttempted: trimmed,
            message: `Unexpected server response (${res.status}). Do NOT allow entry. Retry verification.`,
          });
          return;
        }

        if (data.scanResult === 'SUCCESS') {
          playScanFeedback('success', soundEnabled);
          setAutoResetSeconds(4);
        } else if (data.scanResult === 'ALREADY_USED') {
          playScanFeedback('duplicate', soundEnabled);
        } else {
          playScanFeedback('error', soundEnabled);
        }

        setScanResult(data);
        setManualToken('');

        // Update local counters and recent feed directly without an extra /api/scanner/me round-trip
        if (data.updatedCounters) {
          const counters = data.updatedCounters;
          setScanner((prev) =>
            prev
              ? {
                  ...prev,
                  totalScans: counters.totalScans,
                  successfulEntries: counters.successfulEntries,
                  duplicateScans: counters.duplicateScans,
                  rejectedScans: counters.rejectedScans,
                  lastScanAt: counters.lastScanAt,
                }
              : prev
          );
        }
        if (data.logEntry) {
          const entry = data.logEntry;
          setRecentLogs((prev) =>
            [entry, ...prev.filter((l) => l.scanId !== entry.scanId)].slice(
              0,
              30
            )
          );
        }
      } catch {
        playScanFeedback('error', soundEnabled);
        setNetworkError({
          tokenAttempted: trimmed,
          message:
            'Network request failed before server confirmation. Do NOT allow entry. Check gate Wi-Fi/LTE and retry.',
        });
      } finally {
        verifyingRef.current = false;
        setVerifying(false);
      }
    },
    [router, soundEnabled]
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
  } else if (scanResult?.scanResult === 'ALREADY_USED') {
    currentUiStatus = 'ALREADY_SCANNED';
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
        <Loader2
          className="h-5 w-5 animate-spin text-forest"
          aria-hidden="true"
        />
        <span>Connecting to JAY MEDIA Gate Control...</span>
      </div>
    );
  }

  if (profileError && !scanner) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper-deep px-4 text-ink">
        <div className="w-full max-w-md rounded-xl border border-rose-200 bg-card p-6 text-center shadow-sm">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-700">
            <XCircle className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="display text-lg font-bold text-ink">
            Scanner Session Blocked
          </h1>
          <p className="mt-2 text-center text-sm leading-relaxed text-muted">
            {profileError}
          </p>
          <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={() => void fetchScannerProfile()}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg border border-line bg-paper-deep px-4 py-2.5 text-sm font-medium text-ink transition hover:bg-sand"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Retry
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg bg-rose-700 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-800"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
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
  const isDuplicateOverlay =
    !networkError && scanResult?.scanResult === 'ALREADY_USED';
  const isSuccessOverlay =
    !networkError && scanResult?.scanResult === 'SUCCESS';

  return (
    <div className="min-h-screen bg-paper-deep pb-16 text-ink">
      {/* Sticky Top Gate Header */}
      <header className="sticky top-0 z-30 border-b border-line bg-card/95 px-4 py-3 backdrop-blur-md">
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
            <div
              className="hidden h-7 w-px bg-line sm:block"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded border border-forest/20 bg-forest-soft px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-forest">
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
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

          <div className="flex shrink-0 items-center gap-1.5">
            <span
              className={`rounded border px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider ${
                currentUiStatus === 'CAMERA_ACTIVE'
                  ? 'border-forest/25 bg-forest-soft text-forest'
                  : currentUiStatus === 'VERIFYING' ||
                    currentUiStatus === 'ALREADY_SCANNED'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : currentUiStatus === 'NETWORK_ERROR' ||
                    currentUiStatus === 'REJECTED'
                  ? 'border-rose-200 bg-rose-50 text-rose-800'
                  : 'border-line bg-paper-deep text-muted'
              }`}
            >
              {currentUiStatus.replace('_', ' ')}
            </span>

            <button
              type="button"
              onClick={toggleSound}
              aria-label={
                soundEnabled
                  ? 'Mute gate audio feedback'
                  : 'Enable gate audio feedback'
              }
              aria-pressed={soundEnabled}
              title={soundEnabled ? 'Sound On' : 'Sound Muted'}
              className="inline-flex min-h-[38px] min-w-[38px] cursor-pointer items-center justify-center rounded-lg border border-line bg-card text-muted transition hover:border-forest hover:text-forest"
            >
              {soundEnabled ? (
                <Volume2 className="h-4 w-4 text-forest" aria-hidden="true" />
              ) : (
                <VolumeX className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleSignOut()}
              title="Sign Out"
              aria-label="Sign Out"
              className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 py-2 text-xs font-medium text-muted transition hover:border-line-strong hover:bg-paper-deep hover:text-ink"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-5 px-4 pt-5">
        {/* Offline Network Alert */}
        {!isOnline && (
          <div
            role="alert"
            className="flex items-center gap-2.5 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-900"
          >
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Device is offline. QR verification requires an active connection
              to prevent duplicate entry.
            </span>
          </div>
        )}

        {/* Scanner Telemetry Counters */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-line bg-card p-4">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                Accepted
              </p>
              <span
                className="h-2 w-2 rounded-full bg-forest"
                aria-hidden="true"
              />
            </div>
            <p className="mono mt-2 text-2xl font-bold text-forest">
              {scanner.successfulEntries}
            </p>
          </div>

          <div className="rounded-lg border border-line bg-card p-4">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                Already Scanned
              </p>
              <span
                className="h-2 w-2 rounded-full bg-amber-600"
                aria-hidden="true"
              />
            </div>
            <p className="mono mt-2 text-2xl font-bold text-amber-800">
              {scanner.duplicateScans ?? 0}
            </p>
          </div>

          <div className="rounded-lg border border-line bg-card p-4">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                Rejected
              </p>
              <span
                className="h-2 w-2 rounded-full bg-rose-700"
                aria-hidden="true"
              />
            </div>
            <p className="mono mt-2 text-2xl font-bold text-rose-800">
              {scanner.rejectedScans}
            </p>
          </div>

          <div className="rounded-lg border border-forest bg-forest p-4 text-cream">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-gold">
              Assigned Gate
            </p>
            <p className="mono mt-1.5 truncate text-base font-bold text-white">
              {scanner.assignedGateId}
            </p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-cream/80">
              {scanner.totalScans} total scans
            </p>
          </div>
        </section>

        {/* Live Camera QR Scanner */}
        <section className="rounded-lg border border-line bg-card p-4 sm:p-5">
          <div className="mb-3.5 flex items-center justify-between gap-2">
            <div>
              <span className="eyebrow text-[10px] text-accent">
                Entry Verification
              </span>
              <div className="mt-0.5 flex items-center gap-2">
                <ScanLine className="h-4 w-4 text-forest" aria-hidden="true" />
                <h2 className="text-sm font-bold text-ink">
                  Live QR Ticket Scanner
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setCameraActive((prev) => {
                  const next = !prev;
                  if (next) setHandheldMode(false);
                  return next;
                });
              }}
              className={`inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition ${
                cameraActive
                  ? 'border border-line bg-paper-deep text-ink hover:bg-sand'
                  : 'bg-forest text-white hover:bg-accent-hover'
              }`}
            >
              {cameraActive ? (
                <>
                  <CameraOff className="h-3.5 w-3.5" aria-hidden="true" />
                  Stop Camera
                </>
              ) : (
                <>
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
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

        {/* Manual / Handheld Barcode Scanner Verification */}
        <section className="rounded-lg border border-line bg-card p-4 sm:p-5">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-forest" aria-hidden="true" />
              <h2 className="text-sm font-bold text-ink">
                Manual &amp; Handheld Barcode Entry
              </h2>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted">
              <input
                type="checkbox"
                checked={handheldMode}
                onChange={(e) => {
                  const next = e.target.checked;
                  setHandheldMode(next);
                  if (next) {
                    setCameraActive(false);
                    window.setTimeout(() => manualInputRef.current?.focus(), 30);
                  }
                }}
                className="h-3.5 w-3.5 cursor-pointer accent-forest"
              />
              <span>Auto-focus handheld mode</span>
            </label>
          </div>
          <p className="mb-3 text-left text-xs leading-relaxed text-muted">
            Paste scanned QR token (
            <code className="font-mono text-forest">JMM2_...</code>), QR URL, or
            trigger a USB/Bluetooth barcode scanner.
          </p>
          <form onSubmit={handleManualSubmit} className="flex gap-2">
            <input
              ref={manualInputRef}
              type="text"
              aria-label="Manual QR token input"
              value={manualToken}
              onChange={(e) => setManualToken(e.target.value)}
              placeholder="JMM2_..."
              disabled={verifying}
              className="min-w-0 flex-1 rounded-lg border border-line bg-paper-deep px-3.5 py-2.5 font-mono text-xs text-ink placeholder:text-faint focus:border-forest focus:bg-card focus:outline-none focus:ring-2 focus:ring-forest/15"
            />
            <button
              type="submit"
              disabled={verifying || !manualToken.trim() || !isOnline}
              className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-forest px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {verifying ? (
                <>
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                  Checking
                </>
              ) : (
                'Verify'
              )}
            </button>
          </form>
        </section>

        {/* Recent Gate Activity Feed */}
        <section className="rounded-lg border border-line bg-card p-4 sm:p-5">
          <div className="mb-3.5 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-forest" aria-hidden="true" />
              <h2 className="text-sm font-bold text-ink">Recent Gate Scans</h2>
            </div>
            <button
              type="button"
              onClick={() => void fetchScannerProfile()}
              className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-paper-deep px-2.5 py-1.5 text-xs font-medium text-ink transition hover:border-line-strong hover:bg-sand"
            >
              <RefreshCw
                className={cn(
                  'h-3 w-3 text-forest',
                  profileLoading && 'animate-spin'
                )}
                aria-hidden="true"
              />
              Sync
            </button>
          </div>

          {recentLogs.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line bg-paper-deep py-7 text-center text-xs text-muted">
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
                    className="flex items-start justify-between gap-3 rounded-lg border border-line bg-paper-deep/60 p-3 transition-colors hover:bg-paper-deep"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                            isOk
                              ? 'border-forest/20 bg-forest-soft text-forest'
                              : isAlreadyScanned
                              ? 'border-amber-200 bg-amber-50 text-amber-900'
                              : 'border-rose-200 bg-rose-50 text-rose-800'
                          }`}
                        >
                          {isAlreadyScanned
                            ? 'ALREADY SCANNED'
                            : log.scanResult === 'WRONG_EVENT'
                            ? 'WRONG EVENT'
                            : log.scanResult}
                        </span>
                        <span className="truncate font-mono text-xs font-semibold text-ink">
                          {log.ticketId ?? 'UNKNOWN-TICKET'}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-left text-xs text-muted">
                        {log.guestName ? `${log.guestName} | ` : ''}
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
          onClick={(e) => {
            if (e.target === e.currentTarget && !networkError) {
              dismissOverlay();
            }
          }}
          className={`fixed inset-0 z-50 flex flex-col justify-between p-6 ${
            isSuccessOverlay
              ? 'bg-forest text-cream'
              : isDuplicateOverlay
              ? 'bg-amber-800 text-white'
              : 'bg-rose-800 text-white'
          }`}
        >
          <div className="mx-auto flex w-full max-w-md items-center justify-between font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-white/85">
            <span>{scanner.assignedGateName}</span>
            <span>{scanner.scannerId}</span>
          </div>

          <div className="mx-auto my-auto w-full max-w-md text-center">
            {networkError ? (
              <>
                <WifiOff
                  className="mx-auto mb-4 h-16 w-16 text-white"
                  aria-hidden="true"
                />
                <h2 className="display-tight text-3xl font-bold text-white">
                  NETWORK ERROR
                </h2>
                <p className="mt-3 rounded-xl border border-white/20 bg-black/20 p-4 text-center text-sm font-medium leading-relaxed text-rose-50">
                  {networkError.message}
                </p>
                <div className="mt-6 flex flex-col gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      void verifySubmittedToken(networkError.tokenAttempted)
                    }
                    className="min-h-[52px] w-full cursor-pointer rounded-xl bg-white px-6 py-4 text-base font-bold text-rose-900 shadow-lg transition hover:bg-rose-50"
                  >
                    Retry Verification
                  </button>
                  <button
                    type="button"
                    onClick={dismissOverlay}
                    className="min-h-[48px] w-full cursor-pointer rounded-xl border border-white/30 bg-black/15 px-6 py-3.5 text-sm font-semibold text-white transition hover:bg-black/25"
                  >
                    Dismiss Without Entry
                  </button>
                </div>
              </>
            ) : isSuccessOverlay ? (
              <>
                <CheckCircle2
                  className="mx-auto mb-3 h-16 w-16 text-gold"
                  aria-hidden="true"
                />
                <p className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-gold">
                  Verified Atomic Entry
                </p>
                <h2 className="display-tight mt-1 text-4xl font-bold text-white">
                  ENTRY ALLOWED
                </h2>

                <div className="mt-6 space-y-3 rounded-xl border border-white/15 bg-white p-5 text-left text-ink shadow-xl">
                  <div>
                    <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                      Guest Name
                    </p>
                    <p className="mt-0.5 text-xl font-bold text-ink">
                      {scanResult?.ticket?.guestName ?? 'Guest'}
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-3 border-t border-line pt-3">
                    <div>
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                        Category
                      </p>
                      <p className="mt-0.5 text-sm font-semibold text-forest">
                        {scanResult?.ticket?.ticketCategory ?? 'General'}
                        {scanResult?.ticket?.categorySequence
                          ? ` #${String(scanResult.ticket.categorySequence).padStart(4, '0')}`
                          : ` (${scanResult?.ticket?.guestNumber ?? 1}/${scanResult?.ticket?.totalGuestsInBooking ?? 1})`}
                      </p>
                    </div>
                    <div>
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                        Ticket ID
                      </p>
                      <p className="mono mt-0.5 break-all text-xs font-bold text-ink">
                        {scanResult?.ticket?.ticketId}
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
                        {formatDateTime(
                          scanResult?.ticket?.checkedInAt ??
                            scanResult?.timestamp
                        )}
                      </p>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={dismissOverlay}
                  className="mt-6 min-h-[52px] w-full cursor-pointer rounded-xl bg-white px-6 py-4 text-base font-bold text-forest shadow-lg transition hover:bg-cream/95"
                >
                  Scan Next Guest{' '}
                  {autoResetSeconds > 0 ? `(${autoResetSeconds}s)` : ''}
                </button>
              </>
            ) : (
              <>
                <AlertTriangle
                  className="mx-auto mb-3 h-16 w-16 text-white"
                  aria-hidden="true"
                />
                <p
                  className={`font-mono text-xs font-bold uppercase tracking-[0.2em] ${
                    isDuplicateOverlay ? 'text-amber-100' : 'text-rose-200'
                  }`}
                >
                  Do Not Allow Entry
                </p>
                <h2 className="display-tight mt-1 text-3xl font-bold text-white">
                  {scanResult?.scanResult === 'ALREADY_USED'
                    ? 'ALREADY SCANNED'
                    : scanResult?.scanResult === 'CANCELLED'
                    ? 'TICKET CANCELLED'
                    : scanResult?.scanResult === 'WRONG_EVENT'
                    ? 'WRONG EVENT'
                    : 'INVALID TICKET'}
                </h2>
                <p className="mt-3 rounded-xl border border-white/20 bg-black/20 p-4 text-center text-sm font-medium leading-relaxed text-white">
                  {scanResult?.rejectionReason ??
                    scanResult?.message ??
                    'Ticket could not be verified.'}
                </p>

                {(scanResult?.ticket || scanResult?.previousCheckIn) && (
                  <div className="mt-4 space-y-2 rounded-xl border border-white/15 bg-white p-4 text-left text-xs text-ink shadow-xl">
                    {scanResult.ticket && (
                      <>
                        <div className="flex justify-between gap-2">
                          <span className="text-muted">Guest</span>
                          <span className="text-right font-semibold text-ink">
                            {scanResult.ticket.guestName} (
                            {scanResult.ticket.ticketCategory})
                          </span>
                        </div>
                        <div className="flex justify-between gap-2 border-t border-line pt-2">
                          <span className="text-muted">Ticket ID</span>
                          <span className="mono text-right font-semibold text-ink">
                            {scanResult.ticket.ticketId}
                          </span>
                        </div>
                      </>
                    )}
                    {scanResult.previousCheckIn?.checkedInAt && (
                      <div className="flex justify-between gap-2 border-t border-line pt-2">
                        <span className="text-muted">First Checked In</span>
                        <span className="mono font-semibold text-ink">
                          {formatDateTime(
                            scanResult.previousCheckIn.checkedInAt
                          )}
                        </span>
                      </div>
                    )}
                    {(scanResult.previousCheckIn?.gateName ||
                      scanResult.previousCheckIn?.gateId) && (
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
                  className={`mt-6 min-h-[52px] w-full cursor-pointer rounded-xl bg-white px-6 py-4 text-base font-bold shadow-lg transition ${
                    isDuplicateOverlay
                      ? 'text-amber-900 hover:bg-amber-50'
                      : 'text-rose-900 hover:bg-rose-50'
                  }`}
                >
                  Dismiss &amp; Scan Next
                </button>
              </>
            )}
          </div>

          <div className="mx-auto w-full max-w-md text-center font-mono text-[11px] uppercase tracking-[0.14em] text-white/80">
            JAY MEDIA Gate Control | Tap outside or press Space to continue
          </div>
        </div>
      )}
    </div>
  );
}
