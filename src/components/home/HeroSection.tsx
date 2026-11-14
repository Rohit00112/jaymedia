import HeroEventShowcase from '@/components/home/HeroEventShowcase';
import { EVENTS_DATA } from '@/config/events-data';
import { getSettingsRepo, listEventsRepo } from '@/lib/backend/repository';

export default async function HeroSection() {
  const [events, settings] = await Promise.all([
    listEventsRepo(),
    getSettingsRepo(),
  ]);

  const headlineEvent =
    events.find((e) => e.slug === 'atif-aslam-live-in-nepal') ??
    events[0] ??
    EVENTS_DATA[0];

  return (
    <section className="border-b border-line bg-white py-12 md:py-16">
      <HeroEventShowcase event={headlineEvent} settings={settings} />
    </section>
  );
}
