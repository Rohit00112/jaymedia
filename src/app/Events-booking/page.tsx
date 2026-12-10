import { Suspense } from 'react';
import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Loader2 } from 'lucide-react';
import { getConcertBookingPageData } from '@/lib/ticketing/repository';
import { SEEDED_CONCERT_EVENT } from '@/lib/ticketing/seed';
import { siteConfig } from '@/config/site';
import EventsBookingFlow from './components/EventsBookingFlow';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title:
    'Atif Aslam Live in Nepal: Subah Aye Na Tour — Official Tickets | JAY MEDIA',
  description:
    'Book your official General concert pass for Atif Aslam Live in Nepal: Subah Aye Na Tour at Itahari Stadium, Itahari, Nepal. Organized by JAY MEDIA with Rs. 1,000 Special Offer discount.',
  openGraph: {
    title: 'Atif Aslam Live in Nepal: Subah Aye Na Tour | JAY MEDIA Tickets',
    description:
      'Official JAY MEDIA concert booking portal for Atif Aslam Live in Nepal at Itahari Stadium. Unlock Rs. 1,000 Special Offer discount on General pass.',
    images: [
      {
        url: SEEDED_CONCERT_EVENT.bannerImage,
        width: 1200,
        height: 630,
        alt: SEEDED_CONCERT_EVENT.eventName,
      },
    ],
  },
};

async function LiveConcertBookingContent() {
  await connection();
  const { event, ticketType, publicTicket, qrConfig } =
    await getConcertBookingPageData();

  return (
    <EventsBookingFlow
      event={event}
      initialTicket={publicTicket}
      qrConfig={qrConfig}
      pricingRule={{
        originalPrice: ticketType.originalPrice,
        discountAmount: ticketType.discountAmount,
        finalPrice: ticketType.finalPrice,
      }}
    />
  );
}

function BookingFlowSkeleton() {
  return (
    <div className="flex min-h-[420px] flex-col items-center justify-center gap-3 rounded-3xl border border-violet-100 bg-white p-10 text-center shadow-xs">
      <Loader2 className="h-7 w-7 animate-spin text-violet-600" />
      <p className="text-center text-sm font-semibold text-slate-700">
        Loading JAY MEDIA Official Box Office...
      </p>
    </div>
  );
}

export default function DedicatedEventBookingPage() {
  const appBaseUrl =
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') || siteConfig.url;

  const musicEventJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'MusicEvent',
    name: SEEDED_CONCERT_EVENT.eventName,
    description: SEEDED_CONCERT_EVENT.description,
    startDate: '2026-12-19T18:00:00+05:45',
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: {
      '@type': 'Place',
      name: SEEDED_CONCERT_EVENT.venue,
      address: {
        '@type': 'PostalAddress',
        addressLocality: 'Itahari',
        addressRegion: 'Koshi Province',
        addressCountry: 'NP',
      },
    },
    performer: {
      '@type': 'Person',
      name: SEEDED_CONCERT_EVENT.artistName,
    },
    organizer: {
      '@type': 'Organization',
      name: SEEDED_CONCERT_EVENT.organizer,
      url: appBaseUrl,
    },
    image: [`${appBaseUrl}${SEEDED_CONCERT_EVENT.bannerImage}`],
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-violet-50/70 via-white to-purple-50/30 py-8 text-slate-900 sm:py-12">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(musicEventJsonLd) }}
      />

      <div className="container-ed space-y-6">
        <Suspense fallback={<BookingFlowSkeleton />}>
          <LiveConcertBookingContent />
        </Suspense>
      </div>
    </div>
  );
}
