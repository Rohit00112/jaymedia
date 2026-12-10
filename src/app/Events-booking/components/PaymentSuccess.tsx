'use client';

import Link from 'next/link';
import {
  Calendar,
  CheckCircle2,
  Home,
  Mail,
  MapPin,
  PhoneCall,
  Sparkles,
  Ticket,
  User,
} from 'lucide-react';
import type { PublicBookingSummary } from '@/lib/ticketing/types';
import { formatNepalMobileDisplay, formatNpr } from '@/lib/pricing';

interface PaymentSuccessProps {
  booking: PublicBookingSummary;
}

/**
 * Step 5: Booking Submitted Confirmation
 * Displays the required message:
 * "Our team will contact you and send your tickets through email."
 */
export default function PaymentSuccess({ booking }: PaymentSuccessProps) {
  return (
    <div className="animate-scale-fade mx-auto max-w-3xl">
      <div className="overflow-hidden rounded-3xl border border-violet-200 bg-white shadow-[0_24px_60px_-20px_rgba(109,40,217,0.22)]">
        {/* Confirmation Hero Header */}
        <div className="relative overflow-hidden bg-gradient-to-br from-violet-700 via-purple-700 to-indigo-700 px-6 py-10 text-center text-white sm:px-10">
          <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-white/15 ring-8 ring-white/10 backdrop-blur-xs">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white text-emerald-600 shadow-lg">
              <CheckCircle2 className="h-8 w-8 stroke-[2.5]" />
            </div>
          </div>

          <span className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3.5 py-1 font-mono text-[11px] font-semibold uppercase tracking-widest text-violet-100">
            <Sparkles className="h-3.5 w-3.5 text-amber-300" />
            Booking Request Received
          </span>

          <h2 className="mt-3 text-2xl font-extrabold tracking-tight sm:text-3xl">
            Thank You, {booking.customerName}!
          </h2>

          {/* Highlighted Team Contact & Email Delivery Notice */}
          <div className="mx-auto mt-5 max-w-xl rounded-2xl border border-white/25 bg-white/15 p-4 backdrop-blur-xs sm:p-5">
            <p className="text-center text-base font-bold leading-snug text-white sm:text-lg">
              Our team will contact you and send your tickets through email.
            </p>
          </div>
        </div>

        {/* Booking Details Summary */}
        <div className="space-y-6 p-6 sm:p-8">
          {/* Reference & Delivery Badges */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-violet-100 bg-violet-50/60 p-4">
              <span className="block font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Booking Reference ID
              </span>
              <span className="mt-1 block font-mono text-lg font-extrabold text-violet-700">
                {booking.bookingId}
              </span>
            </div>

            <div className="rounded-2xl border border-emerald-100 bg-emerald-50/70 p-4">
              <span className="block font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Ticket Delivery Channel
              </span>
              <span className="mt-1 flex items-center gap-1.5 truncate text-sm font-bold text-emerald-800">
                <Mail className="h-4 w-4 shrink-0 text-emerald-600" />
                {booking.email}
              </span>
            </div>
          </div>

          {/* What Happens Next Card */}
          <div className="rounded-2xl border border-violet-100 bg-violet-50/40 p-5">
            <div className="flex items-start gap-3">
              <PhoneCall className="mt-0.5 h-5 w-5 shrink-0 text-violet-600" />
              <div className="space-y-1 text-xs leading-relaxed text-slate-700 sm:text-sm">
                <p className="text-left font-bold text-slate-900">
                  Next Steps from JAY MEDIA Team
                </p>
                <p className="text-left">
                  Our verification desk will verify your Fonepay QR transfer for
                  reference{' '}
                  <strong className="font-mono text-violet-700">
                    {booking.bookingId}
                  </strong>
                  , reach out to you on{' '}
                  <strong className="font-mono text-slate-900">
                    {formatNepalMobileDisplay(booking.mobileNumber)}
                  </strong>{' '}
                  if needed, and send your official QR concert e-ticket directly
                  to <strong>{booking.email}</strong>.
                </p>
              </div>
            </div>
          </div>

          {/* Customer & Event Info Grid */}
          <div className="grid gap-5 rounded-2xl border border-slate-200/80 bg-slate-50/60 p-5 sm:grid-cols-2 sm:p-6">
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-violet-700">
                <User className="h-4 w-4" />
                <span>Registered Attendee</span>
              </div>
              <div className="space-y-1 text-sm">
                <p className="text-left font-bold text-slate-900">
                  {booking.customerName}
                </p>
                <p className="text-left font-mono text-xs text-slate-600">
                  {formatNepalMobileDisplay(booking.mobileNumber)}
                </p>
                <p className="text-left text-xs text-slate-600">
                  {booking.email}
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-violet-700">
                <Calendar className="h-4 w-4" />
                <span>Concert Details</span>
              </div>
              <div className="space-y-1 text-sm">
                <p className="text-left font-bold text-slate-900">
                  {booking.eventName}
                </p>
                <p className="flex items-center gap-1.5 text-left text-xs text-slate-600">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-violet-600" />
                  {booking.venue}
                </p>
                <p className="text-left text-xs text-slate-500">
                  {booking.eventDateDisplay} &bull; {booking.eventTime}
                </p>
              </div>
            </div>
          </div>

          {/* Ticket & Amount Summary */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border-2 border-violet-200 bg-gradient-to-r from-violet-50 via-white to-purple-50 p-5">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-violet-600 text-white">
                <Ticket className="h-5 w-5" />
              </div>
              <div>
                <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Reserved Passes (Individual QR Per Guest)
                </span>
                <span className="text-base font-bold text-slate-900">
                  {booking.quantity} &times; {booking.ticketType} Ticket
                  {booking.quantity > 1 ? 's' : ''}
                </span>
              </div>
            </div>

            <div className="text-right">
              <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
                Special Offer Amount
              </span>
              <span className="font-mono text-2xl font-extrabold text-violet-700">
                {formatNpr(booking.totalAmount, 'Rs.')}
              </span>
            </div>
          </div>

          <div className="flex justify-center pt-2">
            <Link
              href="/"
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-violet-200 bg-white px-6 py-3 text-sm font-semibold text-violet-700 transition hover:border-violet-400 hover:bg-violet-50"
            >
              <Home className="h-4 w-4" />
              <span>Return to JAY MEDIA Home</span>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
