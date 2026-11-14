'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { X, ArrowRight, Ticket } from 'lucide-react';

const DISMISS_KEY = 'jmm_concert_banner_dismissed';
const emptySubscribe = () => () => {};

interface BannerState {
  enabled: boolean;
  title: string;
  subtitle: string;
  note: string;
  ctaLabel: string;
  ctaUrl: string;
}

const DEFAULT_BANNER: BannerState = {
  enabled: true,
  title: 'Atif Aslam Live in Nepal',
  subtitle: 'Saturday, Dec 19, 2026 at Itahari Stadium',
  note: 'Official Digital Tickets on Khalti',
  ctaLabel: 'Book Now',
  ctaUrl: 'https://events.khalti.com/events/ET26BJD3F93W',
};

export function ConcertAnnouncementBar() {
  const [banner, setBanner] = useState<BannerState>(DEFAULT_BANNER);
  const [dismissedTitle, setDismissedTitle] = useState<string | null>(null);

  const dismissStorageKey = `${DISMISS_KEY}_${banner.title.trim()}`;

  const isStorageDismissed = useSyncExternalStore(
    emptySubscribe,
    () => {
      try {
        return sessionStorage.getItem(dismissStorageKey) === 'true';
      } catch {
        return false;
      }
    },
    () => true // SSR fallback to prevent hydration mismatch before client checks storage
  );

  useEffect(() => {
    let active = true;
    fetch('/api/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data?.settings) return;
        const s = data.settings;
        setBanner((prev) => ({
          enabled: s.announcementEnabled ?? prev.enabled,
          title: s.announcementTitle ?? prev.title,
          subtitle: s.announcementSubtitle ?? prev.subtitle,
          note: s.announcementNote ?? prev.note,
          ctaLabel: s.announcementCtaLabel ?? prev.ctaLabel,
          ctaUrl: s.announcementCtaUrl ?? prev.ctaUrl,
        }));
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  const handleDismiss = () => {
    setDismissedTitle(banner.title);
    try {
      sessionStorage.setItem(dismissStorageKey, 'true');
    } catch {
      // Ignore storage errors
    }
  };

  const title = banner.title.trim();
  const subtitle = banner.subtitle.trim();
  const note = banner.note.trim();
  const ctaLabel = banner.ctaLabel.trim();
  const ctaUrl = banner.ctaUrl.trim();

  if (
    !banner.enabled ||
    !title ||
    isStorageDismissed ||
    dismissedTitle === banner.title
  ) {
    return null;
  }

  const isExternalCta = /^https?:\/\//i.test(ctaUrl);

  return (
    <div className="relative border-b border-emerald-900/20 bg-forest text-white">
      <div className="container-ed flex items-center justify-between py-2 text-xs">
        <div className="flex flex-1 items-center justify-center gap-2 pr-6 text-center sm:pr-0">
          <Ticket className="hidden h-3.5 w-3.5 shrink-0 text-emerald-300 sm:inline" />
          <p className="font-medium text-white/95">
            <strong className="font-semibold text-white">{title}</strong>
            {subtitle && (
              <>
                <span className="mx-1.5 hidden sm:inline">&mdash;</span>
                <span className="hidden sm:inline">{subtitle}</span>
              </>
            )}
            {note && (
              <>
                <span className="mx-1.5 text-white/60">•</span>
                <span>{note}</span>
              </>
            )}
          </p>
          {ctaLabel &&
            ctaUrl &&
            (isExternalCta ? (
              <a
                href={ctaUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1 font-semibold text-white underline decoration-white/60 underline-offset-2 transition-colors hover:decoration-white"
              >
                <span>{ctaLabel}</span>
                <ArrowRight className="h-3 w-3" />
              </a>
            ) : (
              <Link
                href={ctaUrl}
                className="inline-flex shrink-0 items-center gap-1 font-semibold text-white underline decoration-white/60 underline-offset-2 transition-colors hover:decoration-white"
              >
                <span>{ctaLabel}</span>
                <ArrowRight className="h-3 w-3" />
              </Link>
            ))}
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss banner"
          className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-white/70 transition-colors hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
