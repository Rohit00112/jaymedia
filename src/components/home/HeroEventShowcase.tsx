import Image from 'next/image';
import Link from 'next/link';
import { ArrowUpRight, Calendar, MapPin, PhoneCall } from 'lucide-react';
import Reveal from '@/components/motion/Reveal';
import ConcertCountdown from '@/components/shared/ConcertCountdown';
import type { EventDetailData } from '@/config/events-data';
import type { SettingsDocument } from '@/lib/backend/schemas';
import { formatConcertDateLabel, phoneTelHref } from '@/lib/utils';

interface HeroEventShowcaseProps {
  event: EventDetailData;
  settings?: Partial<SettingsDocument>;
}

export default function HeroEventShowcase({
  event,
  settings,
}: HeroEventShowcaseProps) {
  const heroImage = event.heroStageImage || event.image;
  const concertTitle = settings?.concertName || event.title;
  const concertVenue =
    settings?.concertVenue || event.coverageLabel || event.location;
  const concertDateIso =
    settings?.concertDateIso || '2026-12-19T18:00:00+05:45';
  const concertDateDisplay = settings?.concertDateIso
    ? formatConcertDateLabel(settings.concertDateIso)
    : event.seasonOrYear;
  const ticketUrl = settings?.concertTicketUrl || event.ticketUrl;
  const hotlinePhone = settings?.phone || '9851143338';

  return (
    <div className="container-ed">
      <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
        {/* Left Column */}
        <div className="lg:col-span-6">
          <Reveal y={14}>
            <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl lg:text-5xl">
              {concertTitle}
            </h1>

            <p className="mt-2 text-base font-medium text-forest sm:text-lg">
              Atif Aslam Live in Concert &mdash; {concertVenue.split(',')[0]}
            </p>

            <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted sm:text-base">
              {event.summary}
            </p>
          </Reveal>

          {/* Event Facts */}
          <Reveal
            y={14}
            delay={0.06}
            className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2.5 text-sm text-ink-soft"
          >
            <div className="flex items-center gap-2">
              <Calendar className="h-4 w-4 shrink-0 text-forest" />
              <span>{concertDateDisplay}</span>
            </div>
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 shrink-0 text-forest" />
              <span>{concertVenue}</span>
            </div>
          </Reveal>

          {/* Live Concert Countdown */}
          <Reveal y={14} delay={0.11} className="mt-6 max-w-lg">
            <ConcertCountdown targetDate={concertDateIso} />
          </Reveal>

          {/* Primary Actions */}
          <Reveal
            y={14}
            delay={0.16}
            className="mt-6 flex flex-wrap items-center gap-3"
          >
            {ticketUrl && (
              <a
                href={ticketUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary"
              >
                <span>Buy Tickets on {event.ticketPartner || 'Khalti'}</span>
                <ArrowUpRight className="h-4 w-4" />
              </a>
            )}

            <Link href={`/events/${event.slug}`} className="btn btn-outline">
              Event Details
            </Link>

            <a
              href={phoneTelHref(hotlinePhone)}
              className="inline-flex items-center gap-2 rounded-lg border border-forest/25 bg-forest-soft px-4 py-2.5 text-sm font-semibold text-forest shadow-xs transition-all duration-200 hover:border-forest hover:bg-forest hover:text-white hover:shadow-md"
            >
              <PhoneCall className="h-4 w-4 shrink-0 transition-colors" />
              <span>Call for Sponsors</span>
            </a>
          </Reveal>
        </div>

        {/* Right Column */}
        <Reveal y={18} delay={0.1} className="lg:col-span-6">
          <Link
            href={`/events/${event.slug}`}
            className="card-hover group block overflow-hidden rounded-xl border border-line bg-paper-deep"
          >
            <div className="relative aspect-[5/4] w-full overflow-hidden">
              <Image
                src={heroImage}
                alt={concertTitle}
                fill
                priority
                sizes="(max-width: 1024px) 100vw, 50vw"
                className="img-zoom object-cover"
              />
            </div>
          </Link>
        </Reveal>
      </div>
    </div>
  );
}
