'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  Clock,
  Copy,
  Download,
  Info,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type {
  ManualQrPaymentConfig,
  PublicBookingSummary,
} from '@/lib/ticketing/types';
import { formatNepalMobileDisplay, formatNpr } from '@/lib/pricing';
import { cn } from '@/lib/utils';

interface ManualQrPaymentProps {
  booking: PublicBookingSummary;
  qrConfig: ManualQrPaymentConfig;
  isSubmitting: boolean;
  errorMessage: string | null;
  onConfirmContinue: (paymentRemarks?: string) => Promise<void>;
  onCancelAndEdit: () => Promise<void>;
  onExpireBooking: () => Promise<void>;
  onStartOver: () => void;
}

export default function ManualQrPayment({
  booking,
  qrConfig,
  isSubmitting,
  errorMessage,
  onConfirmContinue,
  onCancelAndEdit,
  onExpireBooking,
  onStartOver,
}: ManualQrPaymentProps) {
  const [paymentRemarks, setPaymentRemarks] = useState('');
  const [copiedBookingId, setCopiedBookingId] = useState(false);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() => {
    const diff = Math.floor(
      (new Date(booking.expiresAt).getTime() - Date.now()) / 1000
    );
    return Math.max(0, diff);
  });

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const handleCopyBookingId = async () => {
    const text = booking.bookingId;
    let copied = false;

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        textarea.remove();
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setCopiedBookingId(true);
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = setTimeout(() => {
        setCopiedBookingId(false);
      }, 2000);
    }
  };

  useEffect(() => {
    const updateTimer = () => {
      const diff = Math.floor(
        (new Date(booking.expiresAt).getTime() - Date.now()) / 1000
      );
      const clamped = Math.max(0, diff);
      setRemainingSeconds(clamped);
      if (
        clamped === 0 &&
        booking.bookingStatus === 'pending' &&
        !isSubmitting
      ) {
        void onExpireBooking();
      }
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, [booking.expiresAt, booking.bookingStatus, isSubmitting, onExpireBooking]);

  const mins = String(Math.floor(remainingSeconds / 60)).padStart(2, '0');
  const secs = String(remainingSeconds % 60).padStart(2, '0');
  const isHoldExpired =
    booking.bookingStatus === 'expired' ||
    booking.bookingStatus === 'cancelled' ||
    (remainingSeconds <= 0 &&
      booking.bookingStatus !== 'submitted' &&
      booking.bookingStatus !== 'confirmed');

  return (
    <div className="animate-fade-up mx-auto max-w-5xl">
      <div className="overflow-hidden rounded-3xl border border-violet-100 bg-white shadow-[0_20px_50px_-20px_rgba(109,40,217,0.16)]">
        {/* Header */}
        <div className="border-b border-violet-100 bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 px-6 py-6 text-white sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-violet-100">
                <QrCode className="h-3.5 w-3.5" />
                Step 4 • Official Fonepay QR Payment
              </span>
              <h2 className="mt-2 text-xl font-bold sm:text-2xl">
                Scan QR to Pay {formatNpr(booking.totalAmount, 'Rs.')}
              </h2>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-violet-100 sm:text-sm">
                <span>Booking Reference:</span>
                <strong className="font-mono text-white">
                  {booking.bookingId}
                </strong>
                <button
                  type="button"
                  onClick={() => void handleCopyBookingId()}
                  aria-label={`Copy booking ID ${booking.bookingId}`}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition-all',
                    copiedBookingId
                      ? 'border-emerald-300/60 bg-emerald-500/25 text-emerald-100'
                      : 'border-white/25 bg-white/15 text-white hover:bg-white/25'
                  )}
                >
                  {copiedBookingId ? (
                    <>
                      <Check className="h-3 w-3" />
                      <span>Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>Copy ID</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Hold Countdown */}
            <div
              className={cn(
                'flex items-center gap-2.5 rounded-2xl border px-4 py-2.5 backdrop-blur-xs',
                isHoldExpired
                  ? 'border-rose-300/40 bg-rose-500/25 text-white'
                  : remainingSeconds <= 180
                    ? 'border-amber-300/50 bg-amber-500/25 text-amber-100'
                    : 'border-white/25 bg-white/15 text-white'
              )}
            >
              <Clock className="h-4 w-4 shrink-0" />
              <div>
                <span className="block text-[10px] font-semibold uppercase tracking-wider opacity-85">
                  {isHoldExpired
                    ? 'Reservation Expired'
                    : 'Ticket Hold Expires In'}
                </span>
                <span className="font-mono text-base font-extrabold">
                  {isHoldExpired ? '00:00' : `${mins}:${secs}`}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-6 p-6 sm:p-8">
          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
            >
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
              <p className="text-left font-medium">{errorMessage}</p>
            </div>
          )}

          <div className="grid gap-8 lg:grid-cols-12">
            {/* Left Column: Official Fonepay QR Card */}
            <div className="flex flex-col items-center justify-between rounded-3xl border-2 border-violet-200 bg-gradient-to-b from-violet-50/60 via-white to-purple-50/40 p-5 sm:p-7 lg:col-span-6">
              <div className="w-full text-center">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-violet-100 px-3 py-1 font-mono text-[11px] font-bold uppercase tracking-wider text-violet-800">
                  <Building2 className="h-3.5 w-3.5" />
                  {qrConfig.merchantName}
                </span>

                <div className="mx-auto mt-4 max-w-[330px] overflow-hidden rounded-2xl border border-slate-200 bg-white p-3 shadow-md">
                  <Image
                    src={qrConfig.qrImage}
                    alt={`${qrConfig.merchantName} — Official Fonepay QR Code`}
                    width={640}
                    height={800}
                    priority
                    className="h-auto w-full rounded-xl object-contain"
                  />
                </div>

                <div className="mt-4 space-y-1 text-center">
                  <p className="text-center font-mono text-xs font-bold text-slate-800">
                    Terminal: {qrConfig.terminalId} &bull; {qrConfig.branch}
                  </p>
                  <p className="text-center text-xs text-slate-500">
                    {qrConfig.bankName}
                  </p>
                </div>
              </div>

              <a
                href={qrConfig.qrImage}
                download="JAY-MEDIA-Fonepay-QR.jpg"
                className="mt-5 inline-flex items-center justify-center gap-2 rounded-xl border border-violet-200 bg-white px-4 py-2.5 text-xs font-semibold text-violet-700 shadow-2xs transition hover:border-violet-400 hover:bg-violet-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download QR Image for Mobile Banking</span>
              </a>
            </div>

            {/* Right Column: Payable Summary, Instructions & Continue CTA */}
            <div className="flex flex-col justify-between space-y-6 lg:col-span-6">
              <div className="space-y-5">
                {/* Payable Amount Box */}
                <div className="rounded-2xl border-2 border-violet-200 bg-gradient-to-br from-violet-50/90 via-white to-purple-50/80 p-5 shadow-xs">
                  <div className="flex items-center justify-between border-b border-violet-100 pb-3 text-xs sm:text-sm">
                    <span className="text-slate-500">Regular Ticket Price</span>
                    <span className="font-mono text-slate-400 line-through">
                      {formatNpr(booking.originalAmount, 'Rs.')}
                    </span>
                  </div>
                  <div className="mt-2.5 flex items-center justify-between border-b border-violet-100 pb-3 text-xs text-emerald-700 sm:text-sm">
                    <span className="font-medium">Special Offer Discount</span>
                    <span className="font-mono font-semibold">
                      &minus; {formatNpr(booking.discountAmount, 'Rs.')}
                    </span>
                  </div>
                  <div className="mt-3 flex items-baseline justify-between">
                    <div>
                      <span className="block text-sm font-bold text-slate-900">
                        Exact Amount to Pay
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {booking.quantity} &times; {booking.ticketType} Pass
                        {booking.quantity > 1 ? 'es' : ''}
                      </span>
                    </div>
                    <span className="font-mono text-3xl font-extrabold text-violet-700">
                      {formatNpr(booking.totalAmount, 'Rs.')}
                    </span>
                  </div>
                </div>

                {/* Attendee & Booking Details */}
                <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs sm:text-sm">
                  <dl className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-slate-500">Booking ID</dt>
                      <dd className="flex items-center gap-2">
                        <span className="font-mono font-bold text-violet-700">
                          {booking.bookingId}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyBookingId()}
                          aria-label={`Copy booking ID ${booking.bookingId}`}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-all',
                            copiedBookingId
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                              : 'border-violet-200 bg-white text-violet-700 shadow-2xs hover:border-violet-400 hover:bg-violet-50'
                          )}
                        >
                          {copiedBookingId ? (
                            <>
                              <Check className="h-3 w-3" />
                              <span>Copied!</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-500">Attendee</dt>
                      <dd className="font-semibold text-slate-900">
                        {booking.customerName}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-500">Mobile Number</dt>
                      <dd className="font-mono text-slate-800">
                        {formatNepalMobileDisplay(booking.mobileNumber)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-500">Ticket Delivery Email</dt>
                      <dd className="truncate font-medium text-slate-800">
                        {booking.email}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Instructions */}
                <div className="flex items-start gap-3 rounded-2xl border border-violet-100 bg-violet-50/60 p-4 text-xs leading-relaxed text-slate-700">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
                  <div className="space-y-1">
                    <p className="text-left font-semibold text-violet-950">
                      How to Complete Your Booking:
                    </p>
                    <p className="text-left">
                      1. Scan the official <strong>JAY MEDIA Fonepay QR</strong>{' '}
                      using any Mobile Banking app or wallet and transfer{' '}
                      <strong>{formatNpr(booking.totalAmount, 'Rs.')}</strong>.
                    </p>
                    <p className="text-left">
                      2. Mention your mobile number or Booking ID (
                      <strong className="font-mono">{booking.bookingId}</strong>
                      ) in the payment remarks, then click{' '}
                      <strong>Continue</strong> below.
                    </p>
                  </div>
                </div>

                {/* Optional Remarks / Reference Field */}
                <div>
                  <label
                    htmlFor="manual-qr-remarks"
                    className="block font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-600"
                  >
                    Payment Remarks / Reference (Optional)
                  </label>
                  <input
                    id="manual-qr-remarks"
                    type="text"
                    maxLength={120}
                    value={paymentRemarks}
                    onChange={(e) => setPaymentRemarks(e.target.value)}
                    placeholder={`e.g., Paid via Mobile Banking (${booking.bookingId})`}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-900 transition focus:border-violet-600 focus:bg-white focus:outline-none focus:ring-3 focus:ring-violet-600/15"
                  />
                </div>
              </div>

              {/* Continue & Back Actions */}
              <div className="space-y-3 pt-2">
                {isHoldExpired ? (
                  <button
                    type="button"
                    onClick={onStartOver}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 px-6 py-4 text-sm font-bold text-white shadow-lg shadow-violet-600/25 transition hover:-translate-y-0.5"
                  >
                    <RefreshCw className="h-4 w-4" />
                    <span>Start New Ticket Reservation</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => onConfirmContinue(paymentRemarks)}
                    className="inline-flex w-full items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 px-6 py-4 text-sm font-bold text-white shadow-lg shadow-violet-600/25 transition-all hover:-translate-y-0.5 hover:shadow-xl hover:shadow-violet-600/35 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Submitting Your Booking...</span>
                      </>
                    ) : (
                      <>
                        <span>Continue</span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                )}

                {!isHoldExpired && (
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={onCancelAndEdit}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back to Edit Customer Details</span>
                  </button>
                )}

                <p className="flex items-center justify-center gap-1.5 text-center text-[11px] text-slate-500">
                  <ShieldCheck className="h-3.5 w-3.5 text-violet-600" />
                  Official Citizens Bank Fonepay Merchant &bull; JAY MEDIA
                  Management Pvt. Ltd.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
