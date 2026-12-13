'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Calendar,
  Inbox,
  Newspaper,
  ArrowUpRight,
  Plus,
  RefreshCw,
  Image as ImageIcon,
  Users,
  Settings,
  Video,
  Ticket,
  Phone,
  Mail,
  Copy,
  Check,
  ScanLine,
  IdCard,
} from 'lucide-react';
import type { EventDetailData } from '@/config/events-data';
import type { InquiryDocument } from '@/lib/backend/schemas';
import type {
  GateMonitoringStats,
  PublicBookingSummary,
  TeamAccessDashboardStats,
} from '@/lib/ticketing/types';
import { formatNepalMobileDisplay, formatNpr } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/firebase/auth-context';
import { formatTopicLabel } from '@/components/forms/ContactForm';

interface OverviewResponse {
  counts: {
    eventsTotal: number;
    eventsPublished: number;
    inquiriesTotal: number;
    inquiriesNew: number;
    newsTotal: number;
    teamTotal: number;
    galleryTotal: number;
    videosTotal?: number;
  };
  recentInquiries: InquiryDocument[];
  events: EventDetailData[];
  firebaseConnected: boolean;
  projectId: string;
}

interface BookingsSummaryResponse {
  bookings: PublicBookingSummary[];
  metrics: {
    totalVerifiedRevenue: number;
    pendingVerificationRevenue: number;
    totalTicketsSold: number;
    submittedAwaitingVerificationCount: number;
    availableTickets: number;
    confirmedBookingsCount: number;
    pendingBookingsCount: number;
  };
}

export default function AdminDashboardPage() {
  const { user } = useAuth();
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [bookingsData, setBookingsData] =
    useState<BookingsSummaryResponse | null>(null);
  const [monitoringStats, setMonitoringStats] =
    useState<GateMonitoringStats | null>(null);
  const [teamStats, setTeamStats] = useState<TeamAccessDashboardStats | null>(
    null
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const token = user ? await user.getIdToken() : undefined;
      const headers: HeadersInit = token
        ? { Authorization: `Bearer ${token}` }
        : {};
      const [overviewRes, bookingsRes, monitoringRes, teamAccessRes] =
        await Promise.all([
          fetch('/api/admin/overview', { headers, cache: 'no-store' }),
          fetch('/api/admin/ticketing/bookings', { headers, cache: 'no-store' }),
          fetch('/api/admin/ticketing/monitoring', {
            headers,
            cache: 'no-store',
          }),
          fetch('/api/admin/team-access', { headers, cache: 'no-store' }),
        ]);
      if (overviewRes.ok) {
        const json = await overviewRes.json();
        setData(json);
      }
      if (bookingsRes.ok) {
        const bJson = await bookingsRes.json();
        setBookingsData(bJson as BookingsSummaryResponse);
      }
      if (monitoringRes.ok) {
        const mJson = await monitoringRes.json();
        if (mJson?.stats) {
          setMonitoringStats(mJson.stats as GateMonitoringStats);
        }
      }
      if (teamAccessRes.ok) {
        const tJson = await teamAccessRes.json();
        if (tJson?.stats) {
          setTeamStats(tJson.stats as TeamAccessDashboardStats);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const token = user ? await user.getIdToken() : undefined;
        const headers: HeadersInit = token
          ? { Authorization: `Bearer ${token}` }
          : {};
        const [overviewRes, bookingsRes, monitoringRes, teamAccessRes] =
          await Promise.all([
            fetch('/api/admin/overview', { headers, cache: 'no-store' }),
            fetch('/api/admin/ticketing/bookings', {
              headers,
              cache: 'no-store',
            }),
            fetch('/api/admin/ticketing/monitoring', {
              headers,
              cache: 'no-store',
            }),
            fetch('/api/admin/team-access', { headers, cache: 'no-store' }),
          ]);
        if (overviewRes.ok) {
          const json = await overviewRes.json();
          if (active) setData(json);
        }
        if (bookingsRes.ok) {
          const bJson = await bookingsRes.json();
          if (active) setBookingsData(bJson as BookingsSummaryResponse);
        }
        if (monitoringRes.ok) {
          const mJson = await monitoringRes.json();
          if (active && mJson?.stats) {
            setMonitoringStats(mJson.stats as GateMonitoringStats);
          }
        }
        if (teamAccessRes.ok) {
          const tJson = await teamAccessRes.json();
          if (active && tJson?.stats) {
            setTeamStats(tJson.stats as TeamAccessDashboardStats);
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [user]);

  const handleCopyBookingId = async (bookingId: string) => {
    try {
      await navigator.clipboard.writeText(bookingId);
      setCopiedId(bookingId);
      setTimeout(() => {
        setCopiedId((prev) => (prev === bookingId ? null : prev));
      }, 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const counts = data?.counts;
  const recentBookings = bookingsData?.bookings || [];
  const bookingMetrics = bookingsData?.metrics;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-line pb-6 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-2xl font-semibold text-ink sm:text-3xl">
            Studio Control Center
          </h1>
          <p className="mt-1 text-left text-sm text-muted">
            Manage concert ticket bookings, live productions, client inquiries,
            and studio media archives.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={loadOverview}
            disabled={loading}
            className="btn btn-outline py-2 text-xs"
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5', loading && 'animate-spin')}
            />
            <span>Refresh</span>
          </button>
          <Link
            href="/admin/bookings"
            className="btn btn-outline py-2 text-xs"
          >
            <Ticket className="h-3.5 w-3.5 text-forest" />
            <span>Booking Details</span>
          </Link>
          <Link href="/admin/events/new" className="btn btn-primary py-2 text-xs">
            <Plus className="h-4 w-4" />
            <span>New Production</span>
          </Link>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Link
          href="/admin/monitoring"
          className="group rounded-xl border border-emerald-200 bg-emerald-50/45 p-5 transition-all hover:border-emerald-400 hover:shadow-xs"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-emerald-800">
              Tickets Scanned
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <ScanLine className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-4 text-3xl font-semibold text-emerald-900">
            {monitoringStats ? monitoringStats.totalGuestsCheckedIn : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-emerald-800/80">
            {monitoringStats
              ? `${monitoringStats.remainingGuests} remaining of ${monitoringStats.totalTicketsIssued}`
              : 'Loading gate scans...'}
          </p>
        </Link>

        <Link
          href="/admin/bookings"
          className="group rounded-xl border border-forest/25 bg-forest-soft/35 p-5 transition-all hover:border-forest hover:shadow-xs"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-forest">
              Concert Bookings
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-forest text-white">
              <Ticket className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-4 text-3xl font-semibold text-ink">
            {bookingsData ? recentBookings.length : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-muted">
            {bookingMetrics
              ? `${bookingMetrics.submittedAwaitingVerificationCount} awaiting QR verify`
              : 'Loading bookings...'}
          </p>
        </Link>

        <Link
          href="/admin/events"
          className="group rounded-xl border border-line bg-white p-5 transition-all hover:border-line-strong hover:shadow-xs"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted">
              Events &amp; Franchises
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-forest-soft text-forest">
              <Calendar className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-4 text-3xl font-semibold text-ink">
            {counts ? counts.eventsTotal : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-muted">
            {counts
              ? `${counts.eventsPublished} published productions`
              : 'Loading catalog...'}
          </p>
        </Link>

        <Link
          href="/admin/inquiries"
          className="group rounded-xl border border-line bg-white p-5 transition-all hover:border-line-strong hover:shadow-xs"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted">
              Client Inquiries
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-forest-soft text-forest">
              <Inbox className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-4 text-3xl font-semibold text-ink">
            {counts ? counts.inquiriesTotal : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-muted">
            {counts
              ? `${counts.inquiriesNew} unread leads awaiting follow-up`
              : 'Loading leads...'}
          </p>
        </Link>

        <Link
          href="/admin/team"
          className="group rounded-xl border border-line bg-white p-5 transition-all hover:border-line-strong hover:shadow-xs"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted">
              Team &amp; Leadership
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-forest-soft text-forest">
              <Users className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-4 text-3xl font-semibold text-ink">
            {counts ? counts.teamTotal : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-muted">
            {counts
              ? `${counts.teamTotal} executive & creative leaders`
              : 'Loading team...'}
          </p>
        </Link>

        <Link
          href="/admin/gallery"
          className="group rounded-xl border border-line bg-white p-5 transition-all hover:border-line-strong hover:shadow-xs"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted">
              Content &amp; Vault
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-forest-soft text-forest">
              <ImageIcon className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-4 text-3xl font-semibold text-ink">
            {counts ? counts.galleryTotal + counts.newsTotal : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-muted">
            {counts
              ? `${counts.galleryTotal} gallery photos • ${counts.newsTotal} press articles`
              : 'Loading media...'}
          </p>
        </Link>
      </div>

      {/* Team QR Identification & Zone Access Summary */}
      <div className="rounded-xl border border-line bg-white p-6">
        <div className="mb-4 flex flex-col justify-between gap-3 border-b border-line pb-3.5 sm:flex-row sm:items-center">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
              <IdCard className="h-4 w-4 text-forest" />
              <span>Team QR Identification &amp; Zone Access Control</span>
            </h2>
            <p className="text-left text-xs text-muted">
              Company-branded QR ID cards, category-based zone permissions, and
              multi-entry/exit tracking for working crew
            </p>
          </div>
          <Link
            href="/admin/team-access"
            className="inline-flex items-center gap-1 text-xs font-semibold text-forest hover:underline"
          >
            <span>Open Team ID &amp; Access Console</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-lg border border-line bg-paper-deep/60 p-3.5">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
              Team Members
            </p>
            <p className="mono mt-1 text-2xl font-bold text-ink">
              {teamStats ? teamStats.totalMembers : '—'}
            </p>
          </div>
          <div className="rounded-lg border border-line bg-paper-deep/60 p-3.5">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
              Active QRs
            </p>
            <p className="mono mt-1 text-2xl font-bold text-forest">
              {teamStats ? teamStats.activeQrCodes : '—'}
            </p>
          </div>
          <div className="rounded-lg border border-line bg-paper-deep/60 p-3.5">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
              Entries (IN)
            </p>
            <p className="mono mt-1 text-2xl font-bold text-forest">
              {teamStats ? teamStats.totalSuccessfulEntries : '—'}
            </p>
          </div>
          <div className="rounded-lg border border-line bg-paper-deep/60 p-3.5">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
              Total Scans
            </p>
            <p className="mono mt-1 text-2xl font-bold text-ink">
              {teamStats ? teamStats.totalScans : '—'}
            </p>
          </div>
          <div className="rounded-lg border border-line bg-paper-deep/60 p-3.5">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
              Denied Scans
            </p>
            <p className="mono mt-1 text-2xl font-bold text-rose-700">
              {teamStats
                ? teamStats.totalDeniedScans +
                  teamStats.totalInvalidOrInactiveScans
                : '—'}
            </p>
          </div>
        </div>
      </div>

      {/* Recent Event Ticket Bookings (Booking ID & User Details) */}
      <div className="rounded-xl border border-line bg-white p-6">
        <div className="mb-4 flex flex-col justify-between gap-3 border-b border-line pb-3.5 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Recent Event Bookings (Booking ID &amp; User Details)
            </h2>
            <p className="text-left text-xs text-muted">
              Latest customer submissions from /Events-booking for Atif Aslam
              Live in Nepal
            </p>
          </div>
          <Link
            href="/admin/bookings"
            className="inline-flex items-center gap-1 text-xs font-semibold text-forest hover:underline"
          >
            <span>Manage &amp; Verify All Bookings</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {recentBookings.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted">
            No concert bookings submitted yet. Bookings from{' '}
            <Link
              href="/Events-booking"
              target="_blank"
              className="font-medium text-forest underline"
            >
              /Events-booking
            </Link>{' '}
            appear here automatically.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-paper-deep/60 text-[11px] font-semibold uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-4 py-3">Booking ID</th>
                  <th className="px-4 py-3">Customer Name</th>
                  <th className="px-4 py-3">Mobile Number</th>
                  <th className="px-4 py-3">Email Address</th>
                  <th className="px-4 py-3">Amount</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {recentBookings.slice(0, 6).map((b) => (
                  <tr key={b.bookingId} className="hover:bg-paper-deep/35">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-ink">
                          {b.bookingId}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyBookingId(b.bookingId)}
                          aria-label={`Copy ${b.bookingId}`}
                          className="inline-flex items-center gap-1 rounded border border-line bg-paper px-1.5 py-0.5 text-[10px] font-medium text-muted hover:text-ink"
                        >
                          {copiedId === b.bookingId ? (
                            <Check className="h-3 w-3 text-forest" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-semibold text-ink">
                      {b.customerName}
                    </td>
                    <td className="px-4 py-3 font-mono text-ink-soft">
                      <span className="inline-flex items-center gap-1">
                        <Phone className="h-3 w-3 text-forest" />
                        {formatNepalMobileDisplay(b.mobileNumber)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-muted">
                      <span className="inline-flex items-center gap-1">
                        <Mail className="h-3 w-3 text-forest" />
                        {b.email}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-forest">
                      {formatNpr(b.totalAmount, 'Rs.')}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          'inline-flex rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase',
                          b.bookingStatus === 'confirmed'
                            ? 'bg-forest-soft text-forest'
                            : b.bookingStatus === 'submitted'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-slate-100 text-slate-600'
                        )}
                      >
                        {b.bookingStatus === 'submitted'
                          ? 'Awaiting Verify'
                          : b.bookingStatus}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Production Roster */}
        <div className="rounded-xl border border-line bg-white p-6 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between border-b border-line pb-3.5">
            <div>
              <h2 className="text-base font-semibold text-ink">
                Production Roster
              </h2>
              <p className="text-xs text-muted">
                Active productions &amp; event catalog
              </p>
            </div>
            <Link
              href="/admin/events"
              className="inline-flex items-center gap-1 text-xs font-medium text-forest hover:underline"
            >
              <span>Manage all</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="divide-y divide-line">
            {(data?.events || []).map((event) => (
              <div
                key={event.slug}
                className="flex flex-col justify-between gap-3 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Link
                      href={`/admin/events/${event.slug}`}
                      className="truncate text-sm font-semibold text-ink hover:text-forest"
                    >
                      {event.title}
                    </Link>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[10px] font-medium',
                        event.status === 'draft'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-forest-soft text-forest'
                      )}
                    >
                      {event.status === 'draft' ? 'Draft' : 'Published'}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted">
                    {event.seasonOrYear} • {event.location}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {event.slug === 'atif-aslam-live-in-nepal' && (
                    <Link
                      href="/admin/bookings"
                      className="rounded-lg bg-forest-soft px-2.5 py-1 text-[11px] font-medium text-forest hover:bg-forest hover:text-white"
                    >
                      Booking Details
                    </Link>
                  )}
                  <Link
                    href={`/admin/events/${event.slug}`}
                    className="rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:bg-paper-deep"
                  >
                    Edit
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Client Inquiries Section */}
        <div className="rounded-xl border border-line bg-white p-6 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between border-b border-line pb-3.5">
            <div>
              <h2 className="text-base font-semibold text-ink">
                Client Inquiries
              </h2>
              <p className="text-xs text-muted">
                Recent project &amp; sponsorship briefs
              </p>
            </div>
            <Link
              href="/admin/inquiries"
              className="inline-flex items-center gap-1 text-xs font-medium text-forest hover:underline"
            >
              <span>Open CRM</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="divide-y divide-line">
            {(data?.recentInquiries || []).length === 0 ? (
              <p className="py-6 text-center text-xs text-muted">
                No client inquiries in the database yet.
              </p>
            ) : (
              (data?.recentInquiries || []).slice(0, 5).map((inq) => (
                <div key={inq.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">
                      {inq.fullName}
                    </span>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[10px] font-medium uppercase',
                        inq.status === 'new'
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-forest-soft text-forest'
                      )}
                    >
                      {inq.status.replace('_', ' ')}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted">
                    {inq.organization || inq.email} •{' '}
                    {formatTopicLabel(inq.serviceOfInterest)}
                  </p>
                  <p className="mt-1 line-clamp-2 text-xs text-ink-soft">
                    {inq.message}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Quick CMS Links */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Link
          href="/admin/bookings"
          className="flex items-center justify-between rounded-xl border border-forest/25 bg-forest-soft/50 p-4 transition-colors hover:bg-forest-soft"
        >
          <div className="flex items-center gap-3">
            <Ticket className="h-5 w-5 text-forest" />
            <div>
              <p className="text-sm font-semibold text-ink">Booking Details</p>
              <p className="text-xs text-muted">
                Booking IDs &amp; QR verification
              </p>
            </div>
          </div>
          <ArrowUpRight className="h-4 w-4 text-forest" />
        </Link>

        <Link
          href="/admin/videos"
          className="flex items-center justify-between rounded-xl border border-line bg-white p-4 transition-colors hover:bg-paper-deep"
        >
          <div className="flex items-center gap-3">
            <Video className="h-5 w-5 text-forest" />
            <div>
              <p className="text-sm font-semibold text-ink">
                YouTube &amp; Videos
              </p>
              <p className="text-xs text-muted">
                Homepage showreel &amp; highlights
              </p>
            </div>
          </div>
          <ArrowUpRight className="h-4 w-4 text-muted" />
        </Link>

        <Link
          href="/admin/news"
          className="flex items-center justify-between rounded-xl border border-line bg-white p-4 transition-colors hover:bg-paper-deep"
        >
          <div className="flex items-center gap-3">
            <Newspaper className="h-5 w-5 text-forest" />
            <div>
              <p className="text-sm font-semibold text-ink">News &amp; Press</p>
              <p className="text-xs text-muted">
                Publish announcements &amp; articles
              </p>
            </div>
          </div>
          <ArrowUpRight className="h-4 w-4 text-muted" />
        </Link>

        <Link
          href="/admin/settings"
          className="flex items-center justify-between rounded-xl border border-line bg-white p-4 transition-colors hover:bg-paper-deep"
        >
          <div className="flex items-center gap-3">
            <Settings className="h-5 w-5 text-forest" />
            <div>
              <p className="text-sm font-semibold text-ink">
                Concert &amp; Settings
              </p>
              <p className="text-xs text-muted">
                Eastern Echoes timer &amp; studio contact
              </p>
            </div>
          </div>
          <ArrowUpRight className="h-4 w-4 text-muted" />
        </Link>

        <Link
          href="/admin/team"
          className="flex items-center justify-between rounded-xl border border-line bg-white p-4 transition-colors hover:bg-paper-deep"
        >
          <div className="flex items-center gap-3">
            <Users className="h-5 w-5 text-forest" />
            <div>
              <p className="text-sm font-semibold text-ink">
                Team &amp; Leadership
              </p>
              <p className="text-xs text-muted">
                Manage directors &amp; specialists
              </p>
            </div>
          </div>
          <ArrowUpRight className="h-4 w-4 text-muted" />
        </Link>
      </div>
    </div>
  );
}
