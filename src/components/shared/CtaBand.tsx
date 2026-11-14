'use client';

import Link from 'next/link';
import Reveal from '@/components/motion/Reveal';
import { useSiteSettings } from '@/hooks';
import { formatPhoneIntl } from '@/lib/utils';

export default function CtaBand() {
  const settings = useSiteSettings();

  return (
    <section className="border-t border-line bg-white py-14 md:py-16">
      <div className="container-ed">
        <Reveal className="flex flex-col justify-between gap-6 rounded-xl border border-line bg-paper-deep p-6 transition-colors duration-300 hover:border-line-strong sm:p-8 lg:flex-row lg:items-center">
          <div className="max-w-xl">
            <h2 className="text-xl font-semibold text-ink sm:text-2xl">
              Plan your next concert, launch, or live event.
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              Connect with our team in {settings.city} ({formatPhoneIntl(settings.phone)}
              {settings.secondaryPhone
                ? ` / ${formatPhoneIntl(settings.secondaryPhone)}`
                : ''}
              ) for stage production, event management, and sponsorship partnerships.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link href="/contact" className="btn btn-primary">
              Get in Touch
            </Link>
            <Link href="/events" className="btn btn-outline">
              Our Productions
            </Link>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
