'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Loader2,
  Mail,
  Phone,
  RefreshCw,
  Save,
  Search,
  Send,
  Ticket,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/lib/firebase/auth-context';
import type { PublicBookingSummary, PublicTicketRecord } from '@/lib/ticketing/types';
import { formatNepalMobileDisplay, formatNpr } from '@/lib/pricing';
import { cn } from '@/lib/utils';

interface AdminBookingsResponse {
  bookings: PublicBookingSummary[];
  ticketsByBooking?: Record<string, PublicTicketRecord[]>;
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

type StatusFilter =
  | 'all'
  | 'submitted'
  | 'confirmed'
  | 'scanned'
  | 'pending'
  | 'cancelled_expired';

function formatBookingDateTime(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-NP', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getStatusBadge(booking: PublicBookingSummary) {
  if (
    booking.bookingStatus === 'confirmed' ||
    booking.paymentStatus === 'completed'
  ) {
    return {
      label: 'Confirmed & Paid',
      className: 'bg-forest-soft text-forest border-forest/20',
    };
  }
  if (booking.bookingStatus === 'submitted') {
    return {
      label: 'Awaiting QR Verification',
      className: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  if (booking.bookingStatus === 'pending') {
    return {
      label: 'Pending Hold (15m)',
      className: 'bg-sky-50 text-sky-800 border-sky-200',
    };
  }
  if (booking.bookingStatus === 'expired') {
    return {
      label: 'Expired',
      className: 'bg-slate-100 text-slate-600 border-slate-200',
    };
  }
  return {
    label: 'Cancelled',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
  };
}

export default function AdminBookingsPage() {
  const { user } = useAuth();
  const [data, setData] = useState<AdminBookingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [busyTicketId, setBusyTicketId] = useState<string | null>(null);
  const [expandedBookings, setExpandedBookings] = useState<Record<string, boolean>>({});
  const [guestNameDrafts, setGuestNameDrafts] = useState<Record<string, string>>({});
  const [actionFeedback, setActionFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [txRefMap, setTxRefMap] = useState<Record<string, string>>({});

  const getAuthHeaders = useCallback(async (): Promise<HeadersInit> => {
    const token = user ? await user.getIdToken() : undefined;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [user]);

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/ticketing/bookings', {
        headers,
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error || 'Unable to load ticket bookings.');
        return;
      }
      setData(json as AdminBookingsResponse);
    } catch {
      setError('Network error loading concert ticket bookings.');
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/admin/ticketing/bookings', {
          headers,
          cache: 'no-store',
        });
        const json = await res.json();
        if (!active) return;
        if (!res.ok) {
          setError(json?.error || 'Unable to load ticket bookings.');
          return;
        }
        setData(json as AdminBookingsResponse);
      } catch {
        if (active) {
          setError('Network error loading concert ticket bookings.');
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [getAuthHeaders]);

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

  const handleApproveAndEmail = async (booking: PublicBookingSummary) => {
    setBusyBookingId(booking.bookingId);
    setActionFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/ticketing/bookings', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          bookingId: booking.bookingId,
          action: 'approve_and_send_ticket',
          transactionReference:
            txRefMap[booking.bookingId] || booking.paymentRemarks || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setActionFeedback({
          ok: false,
          message: json?.error || 'Unable to approve booking.',
        });
        return;
      }

      const emailMsg = json?.emailResult?.sent
        ? `Confirmed ${booking.bookingId} and emailed PDF ticket to ${booking.email}.`
        : `Confirmed ${booking.bookingId} & generated ticket (${json?.emailResult?.message || 'SMTP not configured yet'}).`;

      setActionFeedback({ ok: true, message: emailMsg });
      await loadBookings();
    } catch {
      setActionFeedback({
        ok: false,
        message: 'Network error approving booking.',
      });
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleCancelBooking = async (booking: PublicBookingSummary) => {
    if (
      !window.confirm(
        `Cancel booking ${booking.bookingId} (${booking.customerName}) and release the held ticket & phone/email lock?`
      )
    ) {
      return;
    }

    setBusyBookingId(booking.bookingId);
    setActionFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/ticketing/bookings', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          bookingId: booking.bookingId,
          action: 'cancel',
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setActionFeedback({
          ok: false,
          message: json?.error || 'Unable to cancel booking.',
        });
        return;
      }

      setActionFeedback({
        ok: true,
        message: `Cancelled ${booking.bookingId} and released the ticket back to inventory.`,
      });
      await loadBookings();
    } catch {
      setActionFeedback({
        ok: false,
        message: 'Network error cancelling booking.',
      });
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleSaveGuestName = async (ticket: PublicTicketRecord) => {
    const draft = (guestNameDrafts[ticket.ticketId] ?? '').trim();
    if (draft.length < 2) {
      setActionFeedback({
        ok: false,
        message: 'Guest name must be at least 2 characters.',
      });
      return;
    }

    setBusyTicketId(ticket.ticketId);
    setActionFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/ticketing/bookings', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'update_guest_name',
          ticketId: ticket.ticketId,
          guestName: draft,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setActionFeedback({
          ok: false,
          message: json?.error || 'Failed to update guest name.',
        });
        return;
      }
      setGuestNameDrafts((prev) => {
        const next = { ...prev };
        delete next[ticket.ticketId];
        return next;
      });
      setActionFeedback({
        ok: true,
        message: `Updated guest name on ${ticket.ticketId} to "${draft}".`,
      });
      await loadBookings();
    } catch {
      setActionFeedback({
        ok: false,
        message: 'Network error updating guest name.',
      });
    } finally {
      setBusyTicketId(null);
    }
  };

  const handleCancelTicket = async (ticket: PublicTicketRecord) => {
    if (
      !window.confirm(
        `Cancel individual QR pass ${ticket.ticketId} (${ticket.guestName})? Other tickets in booking ${ticket.bookingId} remain valid.`
      )
    ) {
      return;
    }

    setBusyTicketId(ticket.ticketId);
    setActionFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/ticketing/bookings', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'cancel_ticket',
          ticketId: ticket.ticketId,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setActionFeedback({
          ok: false,
          message: json?.error || 'Failed to cancel individual ticket.',
        });
        return;
      }
      setActionFeedback({
        ok: true,
        message: `Cancelled individual pass ${ticket.ticketId}. Gate scanners will now reject it.`,
      });
      await loadBookings();
    } catch {
      setActionFeedback({
        ok: false,
        message: 'Network error cancelling ticket.',
      });
    } finally {
      setBusyTicketId(null);
    }
  };

  const filteredBookings = useMemo(() => {
    const list = data?.bookings || [];
    const q = searchTerm.trim().toLowerCase();

    return list.filter((b) => {
      if (statusFilter === 'submitted' && b.bookingStatus !== 'submitted') {
        return false;
      }
      if (statusFilter === 'confirmed' && b.bookingStatus !== 'confirmed') {
        return false;
      }
      if (statusFilter === 'scanned') {
        const bTickets = data?.ticketsByBooking?.[b.bookingId] ?? [];
        if (!bTickets.some((t) => t.ticketStatus === 'used')) {
          return false;
        }
      }
      if (statusFilter === 'pending' && b.bookingStatus !== 'pending') {
        return false;
      }
      if (
        statusFilter === 'cancelled_expired' &&
        b.bookingStatus !== 'cancelled' &&
        b.bookingStatus !== 'expired' &&
        b.bookingStatus !== 'failed'
      ) {
        return false;
      }

      if (!q) return true;
      return (
        b.bookingId.toLowerCase().includes(q) ||
        b.customerName.toLowerCase().includes(q) ||
        b.mobileNumber.toLowerCase().includes(q) ||
        b.email.toLowerCase().includes(q) ||
        (b.paymentRemarks || '').toLowerCase().includes(q) ||
        (b.transactionId || '').toLowerCase().includes(q)
      );
    });
  }, [data?.bookings, data?.ticketsByBooking, searchTerm, statusFilter]);

  const handleExportCsv = () => {
    if (filteredBookings.length === 0) return;
    const headers = [
      'Booking ID',
      'Customer Name',
      'Mobile Number',
      'Email',
      'Ticket Category',
      'Quantity',
      'Amount (NPR)',
      'Booking Status',
      'Payment Status',
      'Payment Remarks',
      'Ticket ID',
      'Created At',
    ];
    const escapeCell = (val: unknown) =>
      `"${String(val ?? '').replace(/"/g, '""')}"`;

    const rows = filteredBookings.map((b) =>
      [
        b.bookingId,
        b.customerName,
        b.mobileNumber,
        b.email,
        b.ticketType,
        b.quantity,
        b.totalAmount,
        b.bookingStatus,
        b.paymentStatus,
        b.paymentRemarks || '',
        b.ticketId || '',
        b.createdAt,
      ]
        .map(escapeCell)
        .join(',')
    );

    const csvContent = [headers.map(escapeCell).join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jay-media-ticket-bookings-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const metrics = data?.metrics;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-line pb-6 sm:flex-row sm:items-end">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-forest">
            Atif Aslam Live in Nepal • Events-booking
          </span>
          <h1 className="mt-1 text-2xl font-semibold text-ink sm:text-3xl">
            Ticket Bookings &amp; QR Verification
          </h1>
          <p className="mt-1 text-left text-sm text-muted">
            View every customer&apos;s Booking ID, contact details, and Fonepay
            QR submissions, then verify and dispatch e-tickets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/Events-booking"
            target="_blank"
            className="btn btn-outline py-2 text-xs"
          >
            <span>Open Booking Page</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </Link>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredBookings.length === 0}
            className="btn btn-outline py-2 text-xs disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void loadBookings()}
            disabled={loading}
            className="btn btn-primary py-2 text-xs"
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5', loading && 'animate-spin')}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-line bg-white p-5">
          <span className="text-xs font-medium text-muted">
            Awaiting Verification
          </span>
          <p className="mt-3 font-mono text-2xl font-semibold text-amber-700">
            {metrics ? metrics.submittedAwaitingVerificationCount : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-muted">
            {metrics
              ? `${formatNpr(metrics.pendingVerificationRevenue, 'Rs.')} submitted via QR`
              : 'Loading...'}
          </p>
        </div>

        <div className="rounded-xl border border-line bg-white p-5">
          <span className="text-xs font-medium text-muted">
            Verified Tickets Sold
          </span>
          <p className="mt-3 font-mono text-2xl font-semibold text-forest">
            {metrics ? metrics.totalTicketsSold : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-muted">
            {metrics
              ? `${metrics.confirmedBookingsCount} confirmed bookings`
              : 'Loading...'}
          </p>
        </div>

        <div className="rounded-xl border border-line bg-white p-5">
          <span className="text-xs font-medium text-muted">
            Total Verified Revenue
          </span>
          <p className="mt-3 font-mono text-2xl font-semibold text-ink">
            {metrics ? formatNpr(metrics.totalVerifiedRevenue, 'Rs.') : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-muted">
            Confirmed Fonepay settlements
          </p>
        </div>

        <div className="rounded-xl border border-line bg-white p-5">
          <span className="text-xs font-medium text-muted">
            Remaining General Passes
          </span>
          <p className="mt-3 font-mono text-2xl font-semibold text-ink">
            {metrics ? metrics.availableTickets.toLocaleString('en-NP') : '—'}
          </p>
          <p className="mt-1 text-left text-xs text-muted">
            {metrics
              ? `${metrics.pendingBookingsCount} active 15m holds`
              : 'Loading...'}
          </p>
        </div>
      </div>

      {/* Feedback / Error Banners */}
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <p className="text-left font-medium">{error}</p>
        </div>
      )}

      {actionFeedback && (
        <div
          role="status"
          className={cn(
            'flex items-start gap-2.5 rounded-xl border p-4 text-sm',
            actionFeedback.ok
              ? 'border-forest/25 bg-forest-soft text-forest'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          )}
        >
          {actionFeedback.ok ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <p className="text-left font-medium">{actionFeedback.message}</p>
        </div>
      )}

      {/* Search & Status Filters */}
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-line bg-white p-4 lg:flex-row lg:items-center">
        <div className="relative flex-1 lg:max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search Booking ID (JMM-AA26-...), name, phone, email, or remarks..."
            className="w-full rounded-lg border border-line bg-paper py-2 pl-9 pr-4 text-sm text-ink placeholder:text-faint focus:border-forest focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {(
            [
              { id: 'all', label: `All (${data?.bookings.length ?? 0})` },
              {
                id: 'submitted',
                label: `Awaiting Verification (${
                  data?.bookings.filter((b) => b.bookingStatus === 'submitted')
                    .length ?? 0
                })`,
              },
              {
                id: 'confirmed',
                label: `Confirmed (${
                  data?.bookings.filter((b) => b.bookingStatus === 'confirmed')
                    .length ?? 0
                })`,
              },
              {
                id: 'scanned',
                label: `Scanned (${
                  data?.bookings.filter((b) =>
                    (data?.ticketsByBooking?.[b.bookingId] ?? []).some(
                      (t) => t.ticketStatus === 'used'
                    )
                  ).length ?? 0
                })`,
              },
              {
                id: 'pending',
                label: `Active Holds (${
                  data?.bookings.filter((b) => b.bookingStatus === 'pending')
                    .length ?? 0
                })`,
              },
              {
                id: 'cancelled_expired',
                label: 'Expired / Cancelled',
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={cn(
                'rounded-full px-3.5 py-1.5 font-medium transition-colors',
                statusFilter === tab.id
                  ? 'bg-forest text-white'
                  : 'bg-paper-deep text-muted hover:text-ink'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Bookings Table */}
      <div className="overflow-hidden rounded-xl border border-line bg-white">
        {loading ? (
          <div className="flex items-center justify-center gap-2.5 py-16 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-forest" />
            <span>Loading concert ticket bookings...</span>
          </div>
        ) : filteredBookings.length === 0 ? (
          <div className="p-12 text-center">
            <Ticket className="mx-auto h-8 w-8 text-muted/60" />
            <p className="mt-3 text-center text-sm font-medium text-ink">
              {data?.bookings.length
                ? 'No bookings match your search or filter.'
                : 'No concert ticket bookings recorded yet.'}
            </p>
            <p className="mt-1 text-center text-xs text-muted">
              Bookings created on{' '}
              <Link
                href="/Events-booking"
                target="_blank"
                className="font-medium text-forest underline"
              >
                /Events-booking
              </Link>{' '}
              will appear here immediately with each customer&apos;s Booking ID
              and contact details.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-paper-deep/60 text-[11px] font-semibold uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-5 py-3.5">Booking ID &amp; Date</th>
                  <th className="px-5 py-3.5">Customer Details</th>
                  <th className="px-5 py-3.5">Pass &amp; Amount</th>
                  <th className="px-5 py-3.5">Payment Remarks / Ref</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5 text-right">Verification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredBookings.map((booking) => {
                  const badge = getStatusBadge(booking);
                  const isBusy = busyBookingId === booking.bookingId;
                  const bookingTickets = data?.ticketsByBooking?.[booking.bookingId] ?? [];
                  const isExpanded = Boolean(expandedBookings[booking.bookingId]);
                  const canApprove =
                    booking.bookingStatus === 'submitted' ||
                    booking.bookingStatus === 'pending';
                  const canCancel =
                    booking.bookingStatus === 'submitted' ||
                    booking.bookingStatus === 'pending';

                  return (
                    <Fragment key={booking.bookingId}>
                      <tr className="align-top transition-colors hover:bg-paper-deep/35">
                      {/* Booking ID & Timestamp */}
                      <td className="px-5 py-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-bold text-ink">
                            {booking.bookingId}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopyBookingId(booking.bookingId)
                            }
                            title="Copy Booking ID"
                            aria-label={`Copy ${booking.bookingId}`}
                            className="inline-flex items-center gap-1 rounded border border-line bg-paper px-1.5 py-0.5 text-[10px] font-semibold text-muted transition hover:border-line-strong hover:text-ink"
                          >
                            {copiedId === booking.bookingId ? (
                              <>
                                <Check className="h-3 w-3 text-forest" />
                                <span className="text-forest">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>

                        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted">
                          <Clock className="h-3 w-3 shrink-0" />
                          <span>
                            {formatBookingDateTime(
                              booking.submittedAt || booking.createdAt
                            )}
                          </span>
                        </div>

                        {booking.ticketId && (
                          <div className="mt-1 font-mono text-[11px] font-medium text-forest">
                            Ticket: {booking.ticketId}
                          </div>
                        )}
                      </td>

                      {/* Customer Details */}
                      <td className="px-5 py-4">
                        <div className="text-sm font-semibold text-ink">
                          {booking.customerName}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 font-mono text-xs text-ink-soft">
                          <Phone className="h-3 w-3 shrink-0 text-forest" />
                          <a
                            href={`tel:${booking.mobileNumber}`}
                            className="hover:text-forest hover:underline"
                          >
                            {formatNepalMobileDisplay(booking.mobileNumber)}
                          </a>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-xs text-muted">
                          <Mail className="h-3 w-3 shrink-0 text-forest" />
                          <a
                            href={`mailto:${booking.email}`}
                            className="break-all hover:text-forest hover:underline"
                          >
                            {booking.email}
                          </a>
                        </div>
                      </td>

                      {/* Pass & Amount */}
                      <td className="px-5 py-4">
                        <div className="font-semibold text-ink">
                          {booking.quantity} &times; {booking.ticketType}
                        </div>
                        <div className="mt-1 font-mono text-sm font-bold text-forest">
                          {formatNpr(booking.totalAmount, 'Rs.')}
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted">
                          Reg {formatNpr(booking.originalAmount, 'Rs.')} &minus;{' '}
                          {formatNpr(booking.discountAmount, 'Rs.')}
                        </div>
                      </td>

                      {/* Remarks / Transaction Ref */}
                      <td className="px-5 py-4">
                        {booking.paymentRemarks ? (
                          <p className="max-w-[220px] break-words text-left text-xs font-medium text-ink">
                            {booking.paymentRemarks}
                          </p>
                        ) : booking.transactionId ? (
                          <p className="font-mono text-xs font-medium text-ink">
                            {booking.transactionId}
                          </p>
                        ) : (
                          <span className="text-[11px] text-faint">
                            No remarks entered
                          </span>
                        )}

                        {canApprove && (
                          <input
                            type="text"
                            placeholder="Optional Fonepay Tx Ref..."
                            value={txRefMap[booking.bookingId] ?? ''}
                            onChange={(e) =>
                              setTxRefMap((prev) => ({
                                ...prev,
                                [booking.bookingId]: e.target.value,
                              }))
                            }
                            className="mt-2 w-44 rounded-md border border-line bg-paper px-2 py-1 font-mono text-[11px] text-ink placeholder:text-faint focus:border-forest focus:outline-none"
                          />
                        )}
                      </td>

                      {/* Status Badge */}
                      <td className="px-5 py-4">
                        <div className="flex flex-col items-start gap-1.5">
                          <span
                            className={cn(
                              'inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold',
                              badge.className
                            )}
                          >
                            {badge.label}
                          </span>
                          {bookingTickets.length > 0 && (
                            <span
                              className={cn(
                                'inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold',
                                bookingTickets.some((t) => t.ticketStatus === 'used')
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                  : 'border-slate-200 bg-slate-50 text-slate-600'
                              )}
                            >
                              Scanned{' '}
                              {
                                bookingTickets.filter((t) => t.ticketStatus === 'used')
                                  .length
                              }
                              /{bookingTickets.length}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Admin Actions */}
                      <td className="px-5 py-4 text-right">
                        <div className="flex flex-col items-end gap-1.5">
                          {canApprove && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApproveAndEmail(booking)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-forest px-3 py-1.5 text-[11px] font-semibold text-white transition hover:bg-accent-hover disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Send className="h-3 w-3" />
                              )}
                              <span>Verify &amp; Email Ticket</span>
                            </button>
                          )}

                          {canCancel && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleCancelBooking(booking)}
                              className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-[11px] font-medium text-muted transition hover:border-rose-200 hover:bg-rose-50 hover:text-danger disabled:opacity-50"
                            >
                              <XCircle className="h-3 w-3" />
                              <span>Cancel</span>
                            </button>
                          )}

                          {booking.bookingStatus === 'confirmed' && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-forest">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Verified</span>
                            </span>
                          )}

                          {bookingTickets.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedBookings((prev) => ({
                                  ...prev,
                                  [booking.bookingId]: !prev[booking.bookingId],
                                }))
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1 text-[11px] font-semibold text-ink transition hover:border-forest hover:text-forest"
                            >
                              <Ticket className="h-3 w-3 text-forest" />
                              <span>
                                {bookingTickets.length} Guest{' '}
                                {bookingTickets.length === 1 ? 'Pass' : 'Passes'}
                              </span>
                              {isExpanded ? (
                                <ChevronUp className="h-3 w-3" />
                              ) : (
                                <ChevronDown className="h-3 w-3" />
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>

                    {isExpanded && bookingTickets.length > 0 && (
                      <tr className="bg-paper-deep/30">
                        <td colSpan={6} className="px-5 py-4">
                          <div className="rounded-xl border border-line bg-paper p-3.5">
                            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-semibold text-ink">
                                Individual QR Passes for {booking.bookingId} ({bookingTickets.length}{' '}
                                guests)
                              </p>
                              <span className="text-[11px] text-muted">
                                Valid:{' '}
                                {bookingTickets.filter((t) => t.ticketStatus === 'valid').length} •
                                Used:{' '}
                                {bookingTickets.filter((t) => t.ticketStatus === 'used').length} •
                                Cancelled:{' '}
                                {bookingTickets.filter((t) => t.ticketStatus === 'cancelled').length}
                              </span>
                            </div>

                            <div className="divide-y divide-line">
                              {bookingTickets.map((ticket) => {
                                const isEditing = ticket.ticketId in guestNameDrafts;
                                const isTicketBusy = busyTicketId === ticket.ticketId;

                                return (
                                  <div
                                    key={ticket.ticketId}
                                    className="flex flex-col justify-between gap-2.5 py-2.5 sm:flex-row sm:items-center"
                                  >
                                    <div className="min-w-0 space-y-1">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-mono text-xs font-bold text-ink">
                                          {ticket.ticketId}
                                        </span>
                                        <span className="rounded bg-paper-deep px-1.5 py-0.5 text-[10px] font-semibold text-muted">
                                          Guest {ticket.guestNumber}/{ticket.totalGuestsInBooking}
                                        </span>
                                        <span
                                          className={cn(
                                            'rounded-full px-2 py-0.5 text-[10px] font-bold uppercase',
                                            ticket.ticketStatus === 'valid'
                                              ? 'bg-emerald-100 text-emerald-800'
                                              : ticket.ticketStatus === 'used'
                                              ? 'bg-sky-100 text-sky-800'
                                              : 'bg-rose-100 text-rose-700'
                                          )}
                                        >
                                          {ticket.ticketStatus}
                                        </span>
                                      </div>

                                      {isEditing ? (
                                        <div className="flex items-center gap-1.5">
                                          <input
                                            type="text"
                                            value={guestNameDrafts[ticket.ticketId] ?? ''}
                                            onChange={(e) =>
                                              setGuestNameDrafts((prev) => ({
                                                ...prev,
                                                [ticket.ticketId]: e.target.value,
                                              }))
                                            }
                                            className="rounded border border-forest bg-paper px-2 py-1 text-xs text-ink focus:outline-none"
                                          />
                                          <button
                                            type="button"
                                            disabled={isTicketBusy}
                                            onClick={() => void handleSaveGuestName(ticket)}
                                            className="inline-flex items-center gap-1 rounded bg-forest px-2 py-1 text-[11px] font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                                          >
                                            <Save className="h-3 w-3" />
                                            Save
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setGuestNameDrafts((prev) => {
                                                const next = { ...prev };
                                                delete next[ticket.ticketId];
                                                return next;
                                              })
                                            }
                                            className="rounded border border-line px-2 py-1 text-[11px] text-muted hover:text-ink"
                                          >
                                            Cancel
                                          </button>
                                        </div>
                                      ) : (
                                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                                          <span className="font-medium text-ink">
                                            {ticket.guestName}
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setGuestNameDrafts((prev) => ({
                                                ...prev,
                                                [ticket.ticketId]: ticket.guestName,
                                              }))
                                            }
                                            className="inline-flex items-center gap-1 text-[11px] text-forest hover:underline"
                                          >
                                            <Edit3 className="h-3 w-3" />
                                            Edit guest
                                          </button>
                                        </div>
                                      )}

                                      {ticket.ticketStatus === 'used' && ticket.checkedInAt && (
                                        <p className="text-[11px] text-sky-700">
                                          Checked in at{' '}
                                          {formatBookingDateTime(ticket.checkedInAt)} via{' '}
                                          {ticket.gateName || ticket.gateId || 'Gate'} (
                                          {ticket.checkedInByName || ticket.checkedInBy})
                                        </p>
                                      )}
                                    </div>

                                    <div className="flex shrink-0 items-center gap-2">
                                      {ticket.ticketStatus === 'valid' && (
                                        <button
                                          type="button"
                                          disabled={isTicketBusy}
                                          onClick={() => void handleCancelTicket(ticket)}
                                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                                        >
                                          {isTicketBusy ? (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                          ) : (
                                            <XCircle className="h-3 w-3" />
                                          )}
                                          <span>Cancel Pass</span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
