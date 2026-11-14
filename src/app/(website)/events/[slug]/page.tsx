import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ArrowUpRight, Play } from 'lucide-react';
import PageHero from '@/components/shared/PageHero';
import SectionHeading from '@/components/shared/SectionHeading';
import CtaBand from '@/components/shared/CtaBand';
import ConcertCountdown from '@/components/shared/ConcertCountdown';
import Reveal from '@/components/motion/Reveal';
import AnimeStaggerContainer from '@/components/motion/AnimeStaggerContainer';
import EventShareAndCalendar from '@/components/events/EventShareAndCalendar';
import EventStickyTicketBar from '@/components/events/EventStickyTicketBar';
import ConcertFaqSection from '@/components/events/ConcertFaqSection';
import { EVENTS_DATA } from '@/config/events-data';
import {
  getEventRepo,
  getSettingsRepo,
  listEventsRepo,
} from '@/lib/backend/repository';
import { generatePageMetadata, generateBreadcrumbSchema } from '@/lib/seo';
import { siteConfig } from '@/config/site';
import { formatConcertDateLabel } from '@/lib/utils';

interface Props {
  params: Promise<{ slug: string }>;
}

export const instant = false;

export async function generateStaticParams() {
  return EVENTS_DATA.map((event) => ({
    slug: event.slug,
  }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const event =
    (await getEventRepo(slug)) || EVENTS_DATA.find((e) => e.slug === slug);
  if (!event) return {};

  return generatePageMetadata({
    title: `${event.title} | Events | Jay Media Management`,
    description: event.summary,
  });
}

export default async function EventDetailPage({ params }: Props) {
  const { slug } = await params;
  const [allEvents, repoEvent, settings] = await Promise.all([
    listEventsRepo(),
    getEventRepo(slug),
    getSettingsRepo(),
  ]);
  const event = repoEvent || EVENTS_DATA.find((e) => e.slug === slug);

  if (!event) {
    notFound();
  }

  const currentIndex = allEvents.findIndex((e) => e.slug === event.slug);
  const nextEvent =
    allEvents[(Math.max(0, currentIndex) + 1) % Math.max(1, allEvents.length)];

  const isConcert = event.slug === 'atif-aslam-live-in-nepal';
  const effectiveTitle = isConcert
    ? settings.concertName || event.title
    : event.title;
  const effectiveTicketUrl = isConcert
    ? settings.concertTicketUrl || event.ticketUrl
    : event.ticketUrl;
  const effectiveVenue = isConcert
    ? settings.concertVenue || event.location
    : event.location;
  const effectiveDateIso = isConcert
    ? settings.concertDateIso || '2026-12-19T18:00:00+05:45'
    : undefined;
  const effectiveEndIso = (() => {
    if (!effectiveDateIso) return undefined;
    const ms = new Date(effectiveDateIso).getTime();
    if (Number.isNaN(ms)) return '2026-12-19T23:00:00+05:45';
    return new Date(ms + 5 * 60 * 60 * 1000).toISOString();
  })();
  const effectiveSeasonOrYear =
    isConcert && settings.concertDateIso
      ? formatConcertDateLabel(settings.concertDateIso)
      : event.seasonOrYear;

  const eventJsonLd = {
    '@context': 'https://schema.org',
    '@type': isConcert ? 'MusicEvent' : 'Event',
    name: isConcert
      ? `${effectiveTitle} — Atif Aslam Live in Nepal`
      : effectiveTitle,
    description: event.summary,
    startDate: effectiveDateIso,
    endDate: effectiveEndIso,
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    location: {
      '@type': 'Place',
      name: effectiveVenue,
      address: {
        '@type': 'PostalAddress',
        addressLocality: isConcert ? 'Itahari' : settings.city,
        addressRegion: settings.province,
        addressCountry: 'NP',
      },
    },
    image: [event.image, event.heroStageImage, event.coverBanner].filter(Boolean),
    organizer: {
      '@type': 'Organization',
      name: settings.companyName,
      url: siteConfig.url,
    },
    ...(isConcert
      ? {
          performer: {
            '@type': 'Person',
            name: 'Atif Aslam',
          },
        }
      : {}),
    ...(effectiveTicketUrl
      ? {
          offers: {
            '@type': 'Offer',
            url: effectiveTicketUrl,
            priceCurrency: 'NPR',
            availability: 'https://schema.org/InStock',
            validFrom: '2025-01-01T00:00:00+05:45',
          },
        }
      : {}),
  };

  const breadcrumbJsonLd = generateBreadcrumbSchema([
    { name: 'Home', url: '/' },
    { name: 'Events', url: '/events' },
    { name: effectiveTitle, url: `/events/${event.slug}` },
  ]);

  return (
    <div className="min-h-screen bg-paper text-ink">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(eventJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }}
      />

      <PageHero
        breadcrumb={{ label: 'All productions', href: '/events' }}
        eyebrow={`${event.category} • ${effectiveSeasonOrYear}`}
        title={effectiveTitle}
        description={event.tagline}
        image={event.image || event.coverBanner || event.heroStageImage}
        imageAlt={effectiveTitle}
        meta={[
          { label: 'Date / Season', value: effectiveSeasonOrYear },
          { label: 'Venue / Scope', value: effectiveVenue },
          { label: 'Organizer', value: settings.companyName },
          {
            label: effectiveTicketUrl ? 'Ticketing Partner' : 'Format',
            value: event.ticketPartner || 'Live & Broadcast',
          },
        ]}
      />

      {/* Overview & Key Details */}
      <section className="border-b border-line py-16 md:py-20">
        <div className="container-ed grid gap-10 lg:grid-cols-12">
          <Reveal className="lg:col-span-7">
            <p className="text-xs font-semibold uppercase tracking-wider text-forest">
              Overview
            </p>
            <h2 className="mt-2 text-2xl font-semibold text-ink sm:text-3xl">
              About {effectiveTitle}
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-muted sm:text-base">
              {event.overview}
            </p>

            <h3 className="mt-8 text-xs font-semibold uppercase tracking-wider text-ink">
              Key Highlights
            </h3>
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              {event.highlights.map((highlight) => (
                <li
                  key={highlight}
                  className="rounded-lg border border-line bg-paper-deep/60 p-4 text-sm leading-relaxed text-ink-soft transition-colors hover:border-line-strong hover:bg-paper-deep"
                >
                  <span>{highlight}</span>
                </li>
              ))}
            </ul>
          </Reveal>

          <Reveal delay={0.08} className="lg:col-span-5 space-y-6">
            <div className="rounded-xl border border-line bg-paper-deep/50 p-6">
              <span className="text-xs font-semibold uppercase tracking-wider text-forest">
                {effectiveTicketUrl
                  ? `Official Tickets • ${event.ticketPartner || 'Khalti'}`
                  : 'Titleholders & Recognition'}
              </span>

              {effectiveTicketUrl && (
                <div className="mt-4 border-b border-line pb-5">
                  <ConcertCountdown
                    targetDate={effectiveDateIso}
                    className="bg-white"
                  />
                </div>
              )}

              {!effectiveTicketUrl && event.prizes && (
                <div className="mt-4 grid grid-cols-2 gap-2.5 border-b border-line pb-5">
                  {event.prizes.map((p) => (
                    <div
                      key={p.rank}
                      className="rounded-lg border border-line bg-white p-3"
                    >
                      <span className="block text-xs text-muted">{p.rank}</span>
                      <span className="mt-0.5 block text-sm font-semibold text-ink">
                        {p.amount}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-4 divide-y divide-line">
                {event.hallOfFameOrWinners.map((winner) => (
                  <div
                    key={winner.title}
                    className="py-4 first:pt-0 last:pb-0"
                  >
                    <h3 className="text-base font-semibold text-ink">
                      {winner.title}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-muted">
                      {winner.note}
                    </p>
                  </div>
                ))}
              </div>

              <div className="mt-6">
                {effectiveTicketUrl ? (
                  <a
                    href={effectiveTicketUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-primary w-full"
                  >
                    <span>Buy Tickets on {event.ticketPartner || 'Khalti'}</span>
                    <ArrowUpRight className="h-4 w-4" />
                  </a>
                ) : (
                  <Link href="/contact" className="btn btn-primary w-full">
                    <span>Inquire / Partner With Us</span>
                    <ArrowUpRight className="h-4 w-4" />
                  </Link>
                )}
              </div>
            </div>

            {/* Share and Add to Calendar */}
            <EventShareAndCalendar
              title={
                isConcert
                  ? `${effectiveTitle} — Atif Aslam Live in Nepal`
                  : effectiveTitle
              }
              startDateIso={effectiveDateIso}
              endDateIso={effectiveEndIso}
              location={effectiveVenue}
              description={event.summary}
              ticketUrl={effectiveTicketUrl}
            />
          </Reveal>
        </div>
      </section>

      {/* Schedule / Stages */}
      <section className="border-b border-line bg-paper-deep/50 py-16 md:py-20">
        <div className="container-ed">
          <SectionHeading
            eyebrow="Format & Schedule"
            title="Stages of the production."
            description="Each edition is structured as a clear progression from initial access to the main arena event."
          />

          <AnimeStaggerContainer className="grid gap-6 md:grid-cols-3">
            {event.scheduleOrPhases.map((phase, index) => (
              <div
                key={phase.title}
                className="card-hover rounded-xl border border-line bg-white p-6"
              >
                <span className="inline-flex rounded-md bg-forest-soft px-2.5 py-1 text-xs font-semibold text-forest">
                  Stage 0{index + 1}
                </span>
                <h3 className="mt-3 text-lg font-semibold text-ink">
                  {phase.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">
                  {phase.description}
                </p>
              </div>
            ))}
          </AnimeStaggerContainer>
        </div>
      </section>

      {/* Production Scope */}
      <section className="border-b border-line py-16 md:py-20">
        <div className="container-ed grid gap-10 lg:grid-cols-12">
          <Reveal className="lg:col-span-7">
            <p className="text-xs font-semibold uppercase tracking-wider text-forest">
              Behind the Scenes
            </p>
            <h2 className="mt-2 text-2xl font-semibold text-ink sm:text-3xl">
              Production &amp; Technical Scope
            </h2>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted sm:text-base">
              Every edition combines spatial planning, lighting and sound
              engineering, and broadcast management from our {settings.city} team.
            </p>

            <ul className="mt-6 divide-y divide-line border-y border-line">
              {event.productionScope.map((scope) => (
                <li
                  key={scope}
                  className="py-3.5 text-sm leading-relaxed text-ink-soft"
                >
                  <span>{scope}</span>
                </li>
              ))}
            </ul>
          </Reveal>

          <Reveal delay={0.08} className="lg:col-span-5">
            <div className="rounded-xl border border-line bg-paper-deep p-6 sm:p-7">
              <span className="text-xs font-semibold uppercase tracking-wider text-forest">
                Official Archive
              </span>
              <h3 className="mt-2 text-xl font-semibold text-ink">
                Watch highlights &amp; broadcasts.
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                Catch full-event broadcasts, coronation announcements, and
                backstage interviews on our official YouTube channel.
              </p>

              <div className="mt-6 flex flex-wrap gap-3">
                <a
                  href={settings.youtube || siteConfig.social.youtube}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-primary"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>YouTube Channel</span>
                </a>
                <Link href="/contact" className="btn btn-outline">
                  Partner or Sponsor
                </Link>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {/* Concert Attendee FAQ Section */}
      {isConcert && <ConcertFaqSection />}

      {/* Next Production */}
      <section className="py-10">
        <div className="container-ed flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <span className="text-xs text-muted">Next production</span>
            <Link
              href={`/events/${nextEvent.slug}`}
              className="group mt-1 flex items-center gap-2 text-lg font-semibold text-ink transition-colors hover:text-forest"
            >
              <span>{nextEvent.title}</span>
              <ArrowUpRight className="h-4 w-4 text-forest transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </Link>
          </div>
          <span className="text-xs text-muted">{nextEvent.seasonOrYear}</span>
        </div>
      </section>

      <CtaBand />

      {/* Sticky Mobile Ticket Bar */}
      {effectiveTicketUrl && (
        <EventStickyTicketBar
          title={isConcert ? `${effectiveTitle} • Atif Aslam Live` : effectiveTitle}
          dateLabel={effectiveSeasonOrYear}
          ticketUrl={effectiveTicketUrl}
          ticketPartner={event.ticketPartner}
        />
      )}
    </div>
  );
}
