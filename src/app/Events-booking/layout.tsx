import type { Metadata } from 'next';
import { Navbar } from '@/components/navigation';
import { Footer } from '@/components/footer';
import WhatsAppFloat from '@/components/shared/WhatsAppFloat';
import BackToTop from '@/components/shared/BackToTop';

export const metadata: Metadata = {
  manifest: '/manifest.webmanifest',
};

export default function DedicatedEventsBookingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <a
        href="#main-events-booking"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-violet-700 focus:px-4 focus:py-2.5 focus:text-xs focus:font-semibold focus:text-white"
      >
        Skip to booking content
      </a>
      <Navbar />
      <main id="main-events-booking">{children}</main>
      <Footer />
      <WhatsAppFloat />
      <BackToTop />
    </>
  );
}
