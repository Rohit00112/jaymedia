'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Loader2,
  Lock,
  ScanLine,
  UserCheck,
} from 'lucide-react';
import { getFirebaseAuth } from '@/lib/firebase/client';
import { useAuth } from '@/lib/firebase/auth-context';
import { siteConfig } from '@/config/site';

export default function ScannerLoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, loading: authLoading, loginWithCustomToken, logout } = useAuth();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const codeParam = searchParams.get('code')?.trim() || '';
  const consumedCodeRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Auto-redirect already authenticated scanner staff directly to /scanner
  useEffect(() => {
    if (authLoading || !user || codeParam || consumedCodeRef.current) return;
    let active = true;

    (async () => {
      try {
        const idToken = await user.getIdToken();
        const res = await fetch('/api/scanner/me', {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: 'no-store',
        });
        if (active && res.ok) {
          router.replace('/scanner');
        }
      } catch {
        // Stay on login screen if session is not a valid scanner
      }
    })();

    return () => {
      active = false;
    };
  }, [authLoading, user, codeParam, router]);

  // Support one-click Admin-minted single-use mobile login links (/scanner/login?code=...)
  // Uses consumedCodeRef so stripping ?code= via history.replaceState never cancels the in-flight exchange.
  useEffect(() => {
    if (!codeParam || consumedCodeRef.current === codeParam) return;
    consumedCodeRef.current = codeParam;
    const lockedCode = codeParam;

    if (typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState({}, '', '/scanner/login');
    }

    (async () => {
      setLoading(true);
      setError('');
      try {
        const exchangeRes = await fetch('/api/scanner/exchange-link', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: lockedCode }),
        });
        const exchangeData = await exchangeRes.json().catch(() => ({}));
        if (!exchangeRes.ok || !exchangeData?.customToken) {
          throw new Error(
            typeof exchangeData?.error === 'string'
              ? exchangeData.error
              : 'Scanner login link expired or already used.'
          );
        }

        await loginWithCustomToken(String(exchangeData.customToken));
        const auth = getFirebaseAuth();
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) {
          throw new Error('Unable to acquire scanner session.');
        }

        const verifyRes = await fetch('/api/scanner/me', {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: 'no-store',
        });
        if (!verifyRes.ok) {
          const data = await verifyRes.json().catch(() => ({}));
          await logout();
          if (mountedRef.current) {
            setError(
              typeof data?.error === 'string'
                ? data.error
                : 'Scanner account disabled or removed.'
            );
          }
          return;
        }

        if (mountedRef.current) {
          router.replace('/scanner');
        }
      } catch (err: unknown) {
        if (mountedRef.current) {
          setError(
            err instanceof Error
              ? err.message
              : 'Scanner quick-login link could not be verified.'
          );
        }
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    })();
  }, [codeParam, loginWithCustomToken, logout, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const loginRes = await fetch('/api/scanner/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: identifier.trim(),
          password,
        }),
      });

      const loginData = await loginRes.json().catch(() => ({}));
      if (!loginRes.ok || !loginData?.customToken) {
        setError(
          typeof loginData?.error === 'string'
            ? loginData.error
            : 'Invalid Scanner ID / Email or Password.'
        );
        return;
      }

      await loginWithCustomToken(String(loginData.customToken));
      const auth = getFirebaseAuth();
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        throw new Error('Unable to acquire scanner session.');
      }

      const verifyRes = await fetch('/api/scanner/me', {
        headers: { Authorization: `Bearer ${idToken}` },
        cache: 'no-store',
      });
      if (!verifyRes.ok) {
        const data = await verifyRes.json().catch(() => ({}));
        await logout();
        setError(
          typeof data?.error === 'string'
            ? data.error
            : 'This account is not authorized as an active gate scanner.'
        );
        return;
      }

      router.replace('/scanner');
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Sign in failed. Please check your Scanner ID / Email and password.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid min-h-screen bg-paper text-ink lg:grid-cols-2">
      {/* Editorial Forest Panel (Desktop) */}
      <div className="relative hidden flex-col justify-between overflow-hidden bg-forest p-12 text-cream lg:flex">
        <div
          className="pointer-events-none absolute -right-24 -top-24 h-[26rem] w-[26rem] rounded-full bg-gold/10 blur-[100px]"
          aria-hidden="true"
        />
        <span
          className="pointer-events-none absolute -bottom-16 -left-6 display text-[15rem] leading-none text-cream/[0.045]"
          aria-hidden="true"
        >
          JM
        </span>

        <Link href="/" className="relative inline-flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-[0.3rem] bg-cream text-ink">
            <span className="display text-[1.3rem] leading-none">J</span>
          </span>
          <span className="flex flex-col">
            <span className="display text-[1.4rem] leading-none tracking-[-0.03em]">
              Jay Media
            </span>
            <span className="mt-1 font-mono text-[8px] uppercase leading-none tracking-[0.24em] text-cream/60">
              Gate Operations
            </span>
          </span>
        </Link>

        <div className="relative max-w-md">
          <span className="eyebrow inline-flex items-center gap-2 text-gold">
            <ScanLine className="h-3.5 w-3.5" aria-hidden="true" />
            Live Gate Control
          </span>
          <p className="display mt-5 text-left text-[clamp(2.2rem,3.5vw,3.1rem)] leading-[1.04] text-cream">
            Every pass verified{' '}
            <span className="text-gold">at the gate.</span>
          </p>
          <p className="mt-5 text-left text-sm leading-relaxed text-cream/75">
            Atomic QR check-in across all entry lanes so duplicate or cancelled
            passes are stopped in real time.
          </p>
        </div>

        <div className="relative flex items-center justify-between border-t border-cream/15 pt-5 font-mono text-[10px] uppercase tracking-[0.16em] text-cream/65">
          <span>Itahari Stadium | Jay Media</span>
          <span>Real-Time Firestore Sync</span>
        </div>
      </div>

      {/* Staff Form Column */}
      <div className="flex flex-col justify-center bg-paper px-5 py-10 sm:px-12">
        <div className="mx-auto w-full max-w-sm">
          {/* Mobile Brand Header */}
          <div className="mb-8 flex items-center justify-between border-b border-line pb-4 lg:hidden">
            <Link href="/" className="inline-flex items-center gap-2.5">
              <Image
                src={siteConfig.logo}
                alt="Jay Media Management"
                width={108}
                height={38}
                className="h-8 w-auto object-contain"
                priority
              />
            </Link>
            <span className="rounded border border-forest/20 bg-accent-soft px-2.5 py-1 font-mono text-[9px] font-semibold uppercase tracking-[0.14em] text-forest">
              Gate Staff
            </span>
          </div>

          <span className="eyebrow flex items-center gap-2.5 text-accent">
            <span className="h-px w-6 bg-accent" aria-hidden="true" />
            Entry Gate Terminal
          </span>
          <h1 className="display mt-4 text-[clamp(1.95rem,4vw,2.65rem)] text-ink">
            Staff scanner sign in.
          </h1>
          <p className="mt-2.5 text-left text-sm leading-relaxed text-muted">
            Sign in with your{' '}
            <strong className="font-semibold text-ink">Scanner ID</strong> (
            <code className="rounded bg-paper-deep px-1.5 py-0.5 font-mono text-xs text-forest">
              SCN-...
            </code>
            ), staff email, or an Admin mobile launch link.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-5 flex items-start gap-3 rounded-lg border border-rose-200 bg-rose-50 p-3.5 text-xs leading-relaxed text-rose-800"
            >
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
                aria-hidden="true"
              />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-7 space-y-5">
            <div>
              <label
                htmlFor="scanner-identifier"
                className="mb-2 block font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-muted"
              >
                Scanner ID or Staff Email
              </label>
              <div className="relative">
                <UserCheck
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-faint"
                  aria-hidden="true"
                />
                <input
                  id="scanner-identifier"
                  type="text"
                  required
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="SCN-3BABEB or gate1@jaymedia.com"
                  className="w-full rounded-lg border border-line bg-card py-3 pl-10 pr-4 text-sm text-ink transition-colors placeholder:text-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="scanner-password"
                className="mb-2 block font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-muted"
              >
                Password
              </label>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-faint"
                  aria-hidden="true"
                />
                <input
                  id="scanner-password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full rounded-lg border border-line bg-card py-3 pl-10 pr-4 text-sm text-ink transition-colors placeholder:text-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="btn btn-primary w-full cursor-pointer rounded-lg py-3 text-sm font-semibold shadow-sm disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Signing in to gate terminal...
                </>
              ) : (
                <>
                  Open Gate Scanner
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </>
              )}
            </button>
          </form>

          <Link
            href="/"
            className="mt-7 inline-flex items-center gap-2 text-xs font-medium text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Return to Jay Media website
          </Link>
        </div>
      </div>
    </div>
  );
}
