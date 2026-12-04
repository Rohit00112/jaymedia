'use client';

import Image from 'next/image';
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  FileText,
  MapPin,
  Music2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { ConcertEventDocument } from '@/lib/ticketing/types';
import { cn } from '@/lib/utils';

interface EventDetailsProps {
  event: ConcertEventDocument;
  acceptedTerms: boolean;
  onToggleTerms: (checked: boolean) => void;
  onContinue: () => void;
}

export default function EventDetails({
  event,
  acceptedTerms,
  onToggleTerms,
  onContinue,
}: EventDetailsProps) {
  return (
    <div className="animate-fade-up space-y-6">
      {/* Main Concert Hero Card */}
      <div className="overflow-hidden rounded-3xl border border-violet-100 bg-white shadow-[0_20px_50px_-20px_rgba(109,40,217,0.16)]">
        {/* Concert Banner */}
        <div className="relative aspect-[16/9] w-full overflow-hidden bg-slate-950 sm:aspect-[21/9]">
          <Image
            src={event.bannerImage}
            alt={`${event.eventName} — ${event.organizer}`}
            fill
            priority
            sizes="(max-width: 1024px) 100vw, 1100px"
            className="object-cover object-center"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/25 to-transparent" />

          <div className="absolute left-4 top-4 flex flex-wrap items-center gap-2 sm:left-6 sm:top-6">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-600 to-purple-600 px-3.5 py-1.5 text-xs font-bold uppercase tracking-wider text-white shadow-lg shadow-purple-900/30">
              <Sparkles className="h-3.5 w-3.5" />
              {event.organizer} Official Box Office
            </span>
          </div>

          <div className="absolute bottom-4 left-4 right-4 sm:bottom-6 sm:left-8 sm:right-8">
            <p className="text-left font-mono text-xs font-medium uppercase tracking-widest text-violet-200">
              {event.tourSubtitle}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl md:text-4xl">
              {event.eventName}
            </h1>
          </div>
        </div>

        {/* Event Metadata Grid */}
        <div className="grid gap-4 border-b border-violet-100 bg-gradient-to-r from-violet-50/70 via-purple-50/40 to-indigo-50/60 p-5 sm:grid-cols-2 sm:p-7 lg:grid-cols-4">
          <div className="flex items-start gap-3.5 rounded-2xl border border-white/80 bg-white p-4 shadow-xs">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
              <Music2 className="h-5 w-5" />
            </div>
            <div>
              <span className="block font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Headlining Artist
              </span>
              <span className="mt-0.5 block text-sm font-bold text-slate-900">
                {event.artistName}
              </span>
              <span className="block text-xs text-violet-700">
                Live with Full Band
              </span>
            </div>
          </div>

          <div className="flex items-start gap-3.5 rounded-2xl border border-white/80 bg-white p-4 shadow-xs">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-purple-100 text-purple-700">
              <Calendar className="h-5 w-5" />
            </div>
            <div>
              <span className="block font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Concert Date
              </span>
              <span className="mt-0.5 block text-sm font-bold text-slate-900">
                Dec 19, 2026
              </span>
              <span className="block text-xs text-slate-500">
                Saturday (Poush 4, 2083)
              </span>
            </div>
          </div>

          <div className="flex items-start gap-3.5 rounded-2xl border border-white/80 bg-white p-4 shadow-xs">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700">
              <Clock className="h-5 w-5" />
            </div>
            <div>
              <span className="block font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Show Time
              </span>
              <span className="mt-0.5 block text-sm font-bold text-slate-900">
                {event.eventTime}
              </span>
              <span className="block text-xs text-slate-500">
                {event.doorsOpenTime}
              </span>
            </div>
          </div>

          <div className="flex items-start gap-3.5 rounded-2xl border border-white/80 bg-white p-4 shadow-xs">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
              <MapPin className="h-5 w-5" />
            </div>
            <div>
              <span className="block font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Stadium Venue
              </span>
              <span className="mt-0.5 block text-sm font-bold text-slate-900">
                {event.venue}
              </span>
              <span className="block text-xs text-slate-500">
                Koshi Province, Nepal
              </span>
            </div>
          </div>
        </div>

        {/* Description & Artist Bio */}
        <div className="grid gap-8 p-6 sm:p-8 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-7">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                About the Concert Experience
              </h2>
              <p className="mt-2.5 text-left text-sm leading-relaxed text-slate-600 sm:text-base">
                {event.description}
              </p>
            </div>

            <div className="rounded-2xl border border-violet-100 bg-violet-50/50 p-5">
              <h3 className="flex items-center gap-2 text-sm font-bold text-violet-950">
                <Music2 className="h-4 w-4 text-violet-600" />
                Artist Spotlight — {event.artistName}
              </h3>
              <p className="mt-2 text-left text-sm leading-relaxed text-slate-600">
                {event.artistBio}
              </p>
            </div>

            <div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-slate-900">
                Concert Highlights
              </h3>
              <ul className="mt-3 grid gap-2.5 sm:grid-cols-2">
                {event.highlights.map((item) => (
                  <li
                    key={item}
                    className="flex items-start gap-2.5 rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-xs font-medium text-slate-700 sm:text-sm"
                  >
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Terms & Conditions + Continue CTA */}
          <div className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-slate-50/60 p-5 sm:p-6 lg:col-span-5">
            <div>
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-100 text-violet-700">
                  <FileText className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Terms &amp; Conditions
                  </h3>
                  <p className="text-left text-xs text-slate-500">
                    Official {event.organizer} stadium entry guidelines
                  </p>
                </div>
              </div>

              <ul className="mt-4 max-h-64 space-y-2.5 overflow-y-auto pr-1 text-xs leading-relaxed text-slate-600">
                {event.termsAndConditions.map((term, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="mt-0.5 font-mono text-[11px] font-bold text-violet-600">
                      {String(idx + 1).padStart(2, '0')}.
                    </span>
                    <span>{term}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="mt-6 border-t border-slate-200 pt-5">
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-violet-200/80 bg-white p-3.5 transition-colors hover:border-violet-400">
                <input
                  type="checkbox"
                  checked={acceptedTerms}
                  onChange={(e) => onToggleTerms(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-violet-600"
                />
                <span className="text-xs leading-relaxed text-slate-700">
                  I have read and agree to the{' '}
                  <strong className="font-semibold text-slate-900">
                    JAY MEDIA Event Terms &amp; Conditions
                  </strong>{' '}
                  and entry policies for Itahari Stadium.
                </span>
              </label>

              <button
                type="button"
                disabled={!acceptedTerms || event.status !== 'published'}
                onClick={onContinue}
                className={cn(
                  'mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl px-6 py-3.5 text-sm font-semibold text-white shadow-lg transition-all duration-200',
                  acceptedTerms && event.status === 'published'
                    ? 'bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 shadow-violet-600/25 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-violet-600/35'
                    : 'cursor-not-allowed bg-slate-300 text-slate-500 shadow-none'
                )}
              >
                <span>
                  {event.status === 'published'
                    ? 'Continue to Select Ticket'
                    : 'Ticket Bookings Unavailable'}
                </span>
                <ArrowRight className="h-4 w-4" />
              </button>

              <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-[11px] text-slate-500">
                <ShieldCheck className="h-3.5 w-3.5 text-violet-600" />
                Official JAY MEDIA Box Office &bull; 1 Ticket per Mobile Number
                &amp; Email
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
