'use client';

import { useEffect, useState } from 'react';
import {
  Save,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Ticket,
  ArrowRight,
  X,
} from 'lucide-react';
import { siteConfig } from '@/config/site';
import type { SettingsDocument } from '@/lib/backend/schemas';
import { useAuth } from '@/lib/firebase/auth-context';
import {
  PresetInputField,
  SegmentedToggle,
} from '@/components/admin/FormControls';

function isoToDatetimeLocal(iso: string): string {
  const match = iso.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/);
  return match ? match[1] : '2026-12-19T18:00';
}

const CLIENT_DEFAULT_SETTINGS: SettingsDocument = {
  companyName: siteConfig.name,
  shortName: siteConfig.shortName,
  tagline: siteConfig.tagline,
  description: siteConfig.description,
  address: siteConfig.location.address,
  city: siteConfig.location.city,
  province: siteConfig.location.province,
  country: siteConfig.location.country,
  email: siteConfig.contact.email,
  phone: siteConfig.contact.phone,
  secondaryPhone: siteConfig.contact.secondaryPhone,
  officeHours: 'Sun – Fri: 10:00 AM – 6:00 PM NPT',
  facebook: siteConfig.social.facebook,
  instagram: siteConfig.social.instagram,
  youtube: siteConfig.social.youtube,
  concertName: 'Eastern Echoes',
  concertDateIso: '2026-12-19T18:00:00+05:45',
  concertVenue: 'Itahari Stadium (Rangasala), Sunsari',
  concertTicketUrl: 'https://events.khalti.com/events/ET26BJD3F93W',
  announcementEnabled: true,
  announcementTitle: 'Atif Aslam Live in Nepal',
  announcementSubtitle: 'Saturday, Dec 19, 2026 at Itahari Stadium',
  announcementNote: 'Official Digital Tickets on Khalti',
  announcementCtaLabel: 'Book Now',
  announcementCtaUrl: 'https://events.khalti.com/events/ET26BJD3F93W',
};

export default function AdminSettingsPage() {
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [settings, setSettings] = useState<SettingsDocument>(
    CLIENT_DEFAULT_SETTINGS
  );

  useEffect(() => {
    let active = true;
    fetch('/api/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.settings) {
          setSettings({
            ...CLIENT_DEFAULT_SETTINGS,
            ...data.settings,
          });
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    setErrorMsg('');

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (user) {
        try {
          const token = await user.getIdToken();
          if (token) {
            headers['Authorization'] = `Bearer ${token}`;
          }
        } catch {
          // Proceed without token header if token retrieval fails; cookie fallback may still work
        }
      }

      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify(settings),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Could not save site configuration.');
      }

      if (data.settings) {
        setSettings({
          ...CLIENT_DEFAULT_SETTINGS,
          ...data.settings,
        });
      }
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to save site settings.'
      );
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-20 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin text-forest" />
        <span>Loading configuration...</span>
      </div>
    );
  }

  const previewTitle = settings.announcementTitle.trim();
  const previewSubtitle = settings.announcementSubtitle.trim();
  const previewNote = settings.announcementNote.trim();
  const previewCtaLabel = settings.announcementCtaLabel.trim();
  const previewCtaUrl = settings.announcementCtaUrl.trim();

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-line pb-6 sm:flex-row sm:items-end">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-forest">
            Global Configuration
          </span>
          <h1 className="mt-1 text-2xl font-semibold text-ink sm:text-3xl">
            Company &amp; Concert Settings
          </h1>
          <p className="mt-1 text-sm text-muted">
            Manage the website header announcement bar, contact details, social
            links, and Eastern Echoes concert configuration.
          </p>
        </div>

        <button
          type="submit"
          form="settings-form"
          disabled={saving}
          className="btn btn-primary py-2.5 text-xs disabled:opacity-60"
        >
          <Save className="h-4 w-4" />
          <span>{saving ? 'Saving...' : 'Save Configuration'}</span>
        </button>
      </div>

      {saved && (
        <div className="flex items-center gap-2 rounded-xl border border-forest/25 bg-forest-soft p-4 text-xs font-medium text-forest">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>Configuration saved! Live website changes are active.</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-danger/30 bg-red-50 p-4 text-xs font-medium text-danger"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <form
        id="settings-form"
        onSubmit={handleSave}
        className="space-y-6 rounded-xl border border-line bg-white p-6 sm:p-8"
      >
        <h2 className="border-b border-line pb-2.5 text-base font-semibold text-ink">
          1. Top Announcement Bar (Website Header Banner)
        </h2>

        {/* Live Preview */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-ink">
            Live Banner Preview
          </span>
          {settings.announcementEnabled && previewTitle ? (
            <div className="relative overflow-hidden rounded-lg border border-emerald-900/20 bg-forest px-4 py-2.5 text-xs text-white">
              <div className="flex items-center justify-center gap-2 pr-6 text-center">
                <Ticket className="hidden h-3.5 w-3.5 shrink-0 text-emerald-300 sm:inline" />
                <p className="font-medium text-white/95">
                  <strong className="font-semibold text-white">
                    {previewTitle}
                  </strong>
                  {previewSubtitle && (
                    <>
                      <span className="mx-1.5 hidden sm:inline">&mdash;</span>
                      <span className="hidden sm:inline">
                        {previewSubtitle}
                      </span>
                    </>
                  )}
                  {previewNote && (
                    <>
                      <span className="mx-1.5 text-white/60">•</span>
                      <span>{previewNote}</span>
                    </>
                  )}
                </p>
                {previewCtaLabel && previewCtaUrl && (
                  <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-white underline decoration-white/60 underline-offset-2">
                    <span>{previewCtaLabel}</span>
                    <ArrowRight className="h-3 w-3" />
                  </span>
                )}
              </div>
              <span
                aria-hidden="true"
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-white/70"
              >
                <X className="h-3.5 w-3.5" />
              </span>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-line-strong bg-paper px-4 py-3 text-center text-xs text-muted">
              {settings.announcementEnabled
                ? 'Enter a headline below to preview the announcement bar.'
                : 'Announcement bar is currently hidden on the public website.'}
            </div>
          )}
        </div>

        <SegmentedToggle<'enabled' | 'hidden'>
          label="Banner Visibility"
          value={settings.announcementEnabled ? 'enabled' : 'hidden'}
          onChange={(val) =>
            setSettings({ ...settings, announcementEnabled: val === 'enabled' })
          }
          options={[
            {
              value: 'enabled',
              label: 'Visible on Website',
              description: 'Show banner above header',
            },
            {
              value: 'hidden',
              label: 'Hidden',
              description: 'Turn off announcement bar',
            },
          ]}
        />

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Headline (Bold)
            </label>
            <input
              type="text"
              value={settings.announcementTitle}
              onChange={(e) =>
                setSettings({ ...settings, announcementTitle: e.target.value })
              }
              placeholder="e.g. Atif Aslam Live in Nepal"
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink placeholder:text-faint focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Date &amp; Venue Subtitle
            </label>
            <input
              type="text"
              value={settings.announcementSubtitle}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  announcementSubtitle: e.target.value,
                })
              }
              placeholder="e.g. Saturday, Dec 19, 2026 at Itahari Stadium"
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink placeholder:text-faint focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Secondary Note
            </label>
            <input
              type="text"
              value={settings.announcementNote}
              onChange={(e) =>
                setSettings({ ...settings, announcementNote: e.target.value })
              }
              placeholder="e.g. Official Digital Tickets on Khalti"
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink placeholder:text-faint focus:border-forest focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-ink">
                CTA Button Label
              </label>
              <input
                type="text"
                value={settings.announcementCtaLabel}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    announcementCtaLabel: e.target.value,
                  })
                }
                placeholder="e.g. Book Now"
                className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink placeholder:text-faint focus:border-forest focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-ink">
                CTA Button Link / URL
              </label>
              <input
                type="text"
                value={settings.announcementCtaUrl}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    announcementCtaUrl: e.target.value,
                  })
                }
                placeholder="https://... or /events/..."
                className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink placeholder:text-faint focus:border-forest focus:outline-none"
              />
            </div>
          </div>
        </div>

        <h2 className="border-b border-line pt-2 pb-2.5 text-base font-semibold text-ink">
          2. Headline Concert Spotlight (Eastern Echoes)
        </h2>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Concert Title
            </label>
            <input
              type="text"
              value={settings.concertName}
              onChange={(e) =>
                setSettings({ ...settings, concertName: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Concert Date &amp; Time (Nepal Time)
            </label>
            <input
              type="datetime-local"
              value={isoToDatetimeLocal(settings.concertDateIso)}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  concertDateIso: `${e.target.value}:00+05:45`,
                })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <PresetInputField
            label="Concert Stadium Venue"
            value={settings.concertVenue}
            onChange={(val) => setSettings({ ...settings, concertVenue: val })}
            presets={[
              'Itahari Stadium (Rangasala), Sunsari',
              'Biratnagar Martyrs Stadium, Morang',
            ]}
          />

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Official Khalti Ticket Link
            </label>
            <input
              type="url"
              value={settings.concertTicketUrl}
              onChange={(e) =>
                setSettings({ ...settings, concertTicketUrl: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>
        </div>

        <h2 className="border-b border-line pt-2 pb-2.5 text-base font-semibold text-ink">
          3. Official Enterprise Identity
        </h2>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Registered Company Name
            </label>
            <input
              type="text"
              value={settings.companyName}
              onChange={(e) =>
                setSettings({ ...settings, companyName: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Headquarters Address
            </label>
            <input
              type="text"
              value={settings.address}
              onChange={(e) =>
                setSettings({ ...settings, address: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              City
            </label>
            <input
              type="text"
              value={settings.city}
              onChange={(e) =>
                setSettings({ ...settings, city: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Province
            </label>
            <input
              type="text"
              value={settings.province}
              onChange={(e) =>
                setSettings({ ...settings, province: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <PresetInputField
            label="Office Hours"
            value={settings.officeHours}
            onChange={(val) => setSettings({ ...settings, officeHours: val })}
            presets={[
              'Sun – Fri: 10:00 AM – 6:00 PM NPT',
              'Sun – Sat: 9:00 AM – 7:00 PM NPT',
            ]}
          />
        </div>

        <h2 className="border-b border-line pt-2 pb-2.5 text-base font-semibold text-ink">
          4. Public Contact &amp; Social Channels
        </h2>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Official Email
            </label>
            <input
              type="email"
              value={settings.email}
              onChange={(e) =>
                setSettings({ ...settings, email: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Primary Phone / WhatsApp
            </label>
            <input
              type="text"
              value={settings.phone}
              onChange={(e) =>
                setSettings({ ...settings, phone: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Secondary Phone
            </label>
            <input
              type="text"
              value={settings.secondaryPhone}
              onChange={(e) =>
                setSettings({ ...settings, secondaryPhone: e.target.value })
              }
              placeholder="e.g. 9802708000"
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink placeholder:text-faint focus:border-forest focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Facebook URL
            </label>
            <input
              type="url"
              value={settings.facebook}
              onChange={(e) =>
                setSettings({ ...settings, facebook: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              Instagram URL
            </label>
            <input
              type="url"
              value={settings.instagram}
              onChange={(e) =>
                setSettings({ ...settings, instagram: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-ink">
              YouTube URL
            </label>
            <input
              type="url"
              value={settings.youtube}
              onChange={(e) =>
                setSettings({ ...settings, youtube: e.target.value })
              }
              className="w-full rounded-lg border border-line bg-paper px-3.5 py-2.5 text-sm text-ink focus:border-forest focus:outline-none"
            />
          </div>
        </div>
      </form>
    </div>
  );
}
