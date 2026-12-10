'use client';

import { useEffect, useState } from 'react';
import { Download, QrCode, ShieldCheck, Share, X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface PwaInstallPromptProps {
  app: 'admin' | 'scanner';
}

export default function PwaInstallPrompt({ app }: PwaInstallPromptProps) {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [dismissed, setDismissed] = useState(true);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Register shared root Service Worker cleanly
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .catch(() => {
          // Non-fatal if browser blocks SW
        });
    }

    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;

    if (isStandalone) {
      queueMicrotask(() => setInstalled(true));
      return;
    }

    const dismissKey = `jmm_pwa_dismissed_${app}`;
    let wasDismissed = false;
    try {
      wasDismissed = localStorage.getItem(dismissKey) === '1';
    } catch {
      wasDismissed = false;
    }

    queueMicrotask(() => {
      setDismissed(wasDismissed);
    });

    const ua = navigator.userAgent || '';
    const isIos = /iPad|iPhone|iPod/.test(ua);
    const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|Chrome/.test(ua);
    if (isIos && isSafari && !wasDismissed) {
      queueMicrotask(() => setShowIosGuide(true));
    }

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
      setShowIosGuide(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [app]);

  const handleDismiss = () => {
    setDismissed(true);
    setShowIosGuide(false);
    try {
      localStorage.setItem(`jmm_pwa_dismissed_${app}`, '1');
    } catch {
      // Ignore storage error
    }
  };

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice.catch(() => ({
      outcome: 'dismissed' as const,
    }));
    if (choice.outcome === 'accepted') {
      setInstalled(true);
    }
    setDeferredPrompt(null);
  };

  if (installed || dismissed || (!deferredPrompt && !showIosGuide)) {
    return null;
  }

  const isScanner = app === 'scanner';

  return (
    <div
      role="region"
      aria-label="Install Mobile App"
      className={cn(
        'fixed inset-x-3 bottom-3 z-50 mx-auto max-w-md rounded-2xl border border-line bg-white/95 p-3.5 text-ink shadow-xl backdrop-blur-md sm:left-auto sm:right-4 sm:inset-x-auto',
        isScanner ? 'ring-1 ring-gold/25' : 'border-forest/25'
      )}
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
            isScanner
              ? 'bg-forest text-gold ring-1 ring-gold/30'
              : 'bg-forest text-white'
          )}
        >
          {isScanner ? (
            <QrCode className="h-5 w-5" />
          ) : (
            <ShieldCheck className="h-5 w-5" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold leading-tight text-ink">
            {isScanner ? 'Install JM Gate Scanner App' : 'Install JM Admin Studio App'}
          </p>

          {deferredPrompt ? (
            <p className="mt-0.5 text-[11px] leading-snug text-muted">
              Add to your home screen for full-screen gate access in 1 tap.
            </p>
          ) : (
            <p className="mt-1 flex items-center gap-1 text-[11px] leading-snug text-muted">
              <span>Tap</span>
              <Share className="inline h-3.5 w-3.5 shrink-0 text-forest" />
              <span>Share then &ldquo;Add to Home Screen&rdquo;.</span>
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {deferredPrompt && (
            <button
              type="button"
              onClick={() => void handleInstallClick()}
              className="inline-flex items-center gap-1 rounded-xl bg-forest px-3 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Install</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss install prompt"
            className="rounded-lg p-1.5 text-muted transition hover:bg-paper-deep hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
