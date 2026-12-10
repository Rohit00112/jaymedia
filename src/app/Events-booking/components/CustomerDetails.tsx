'use client';

import { useEffect, useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Loader2,
  Lock,
  Mail,
  Minus,
  Phone,
  Plus,
  User,
  Users,
} from 'lucide-react';
import {
  calculateTicketPricing,
  customerDetailsFormSchema,
  type CustomerDetailsFormValues,
} from '@/lib/pricing';
import PriceSummary from './PriceSummary';
import { cn } from '@/lib/utils';

interface PricingRule {
  originalPrice: number;
  discountAmount: number;
  finalPrice: number;
}

interface CustomerDetailsProps {
  category: string;
  quantity: number;
  maxSelectable: number;
  pricingRule: PricingRule;
  defaultValues: CustomerDetailsFormValues;
  guestNames: string[];
  isSubmitting: boolean;
  serverError: string | null;
  serverErrorField?: 'mobileNumber' | 'email' | null;
  onQuantityChange: (nextQty: number) => void;
  onGuestNamesChange: (names: string[]) => void;
  onBack: () => void;
  onSubmitCustomerDetails: (values: CustomerDetailsFormValues) => Promise<void>;
}

export default function CustomerDetails({
  category,
  quantity,
  maxSelectable,
  pricingRule,
  defaultValues,
  guestNames,
  isSubmitting,
  serverError,
  serverErrorField,
  onQuantityChange,
  onGuestNamesChange,
  onBack,
  onSubmitCustomerDetails,
}: CustomerDetailsProps) {
  const [manualRevealRequested, setManualRevealRequested] = useState(false);

  const {
    register,
    handleSubmit,
    control,
    trigger,
    setError,
    formState: { errors, isValid },
  } = useForm<CustomerDetailsFormValues>({
    resolver: zodResolver(customerDetailsFormSchema),
    mode: 'onChange',
    defaultValues,
  });

  useEffect(() => {
    if (serverError && serverErrorField) {
      setError(serverErrorField, {
        type: 'server',
        message: serverError,
      });
    }
  }, [serverError, serverErrorField, setError]);

  const watchedValues = useWatch({ control });

  const isSchemaValid = useMemo(() => {
    return customerDetailsFormSchema.safeParse({
      fullName: watchedValues.fullName || '',
      mobileNumber: watchedValues.mobileNumber || '',
      email: watchedValues.email || '',
    }).success;
  }, [watchedValues.email, watchedValues.fullName, watchedValues.mobileNumber]);

  const showPriceSummary = isValid && isSchemaValid;

  useEffect(() => {
    if (
      defaultValues.fullName &&
      defaultValues.mobileNumber &&
      defaultValues.email
    ) {
      void trigger();
    }
  }, [defaultValues, trigger]);

  const pricing = useMemo(
    () => calculateTicketPricing(pricingRule, quantity),
    [pricingRule, quantity]
  );

  const handleVerifyFieldsClick = async () => {
    setManualRevealRequested(true);
    await trigger();
  };

  const handleGuestNameEdit = (index: number, value: string) => {
    const next = [...guestNames];
    next[index] = value;
    onGuestNamesChange(next);
  };

  return (
    <div className="animate-fade-up mx-auto max-w-5xl">
      <div className="overflow-hidden rounded-3xl border border-violet-100 bg-white shadow-[0_20px_50px_-20px_rgba(109,40,217,0.16)]">
        {/* Header */}
        <div className="border-b border-violet-100 bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 px-6 py-6 text-white sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-violet-100">
                Step 3 • Attendee Verification &amp; Special Offer
              </span>
              <h2 className="mt-2 text-xl font-bold sm:text-2xl">
                Customer &amp; Guest Details
              </h2>
              <p className="mt-1 text-left text-xs text-violet-100 sm:text-sm">
                Enter your contact details and optional guest names to generate{' '}
                {quantity} individual QR pass{quantity > 1 ? 'es' : ''}.
              </p>
            </div>

            {/* Dynamic Quantity Adjuster Pill */}
            <div className="flex items-center gap-2.5 rounded-2xl border border-white/25 bg-white/15 px-3.5 py-2 backdrop-blur-xs">
              <span className="text-xs font-medium text-violet-100">
                {category} Qty:
              </span>
              <button
                type="button"
                aria-label="Decrease quantity"
                disabled={isSubmitting || quantity <= 1}
                onClick={() => quantity > 1 && onQuantityChange(quantity - 1)}
                className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/20 text-white transition hover:bg-white/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span className="min-w-[1.5rem] text-center font-mono text-sm font-bold text-white">
                {quantity}
              </span>
              <button
                type="button"
                aria-label="Increase quantity"
                disabled={isSubmitting || quantity >= maxSelectable}
                onClick={() =>
                  quantity < maxSelectable && onQuantityChange(quantity + 1)
                }
                className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/20 text-white transition hover:bg-white/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        <form
          noValidate
          onSubmit={handleSubmit(onSubmitCustomerDetails)}
          className="p-6 sm:p-8"
        >
          {serverError && (
            <div
              role="alert"
              className="mb-6 flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <p className="text-left font-medium">{serverError}</p>
            </div>
          )}

          <div className="grid gap-8 lg:grid-cols-12">
            {/* Left Column: Primary Buyer + Guest Assignment */}
            <div className="space-y-5 lg:col-span-6">
              {/* Full Name */}
              <div>
                <label
                  htmlFor="booking-full-name"
                  className="block font-mono text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Primary Buyer Full Name <span className="text-rose-600">*</span>
                </label>
                <div className="relative mt-2">
                  <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="booking-full-name"
                    type="text"
                    autoComplete="name"
                    placeholder="e.g., Aarav Sharma"
                    aria-invalid={Boolean(errors.fullName)}
                    aria-describedby={
                      errors.fullName ? 'booking-full-name-err' : undefined
                    }
                    {...register('fullName')}
                    className={cn(
                      'w-full rounded-xl border bg-slate-50/70 py-3 pl-10 pr-4 text-sm text-slate-900 transition-all focus:bg-white focus:outline-none focus:ring-3',
                      errors.fullName
                        ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/15'
                        : 'border-slate-200 focus:border-violet-600 focus:ring-violet-600/15'
                    )}
                  />
                </div>
                {errors.fullName && (
                  <p
                    id="booking-full-name-err"
                    className="mt-1.5 text-left text-xs font-medium text-rose-600"
                  >
                    {errors.fullName.message}
                  </p>
                )}
              </div>

              {/* Nepal Mobile Number (+977) */}
              <div>
                <label
                  htmlFor="booking-mobile"
                  className="block font-mono text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Nepal Mobile Number (+977){' '}
                  <span className="text-rose-600">*</span>
                </label>
                <div className="mt-2 flex">
                  <span className="inline-flex items-center gap-1.5 rounded-l-xl border border-r-0 border-slate-200 bg-violet-50 px-3.5 font-mono text-xs font-bold text-violet-800">
                    <Phone className="h-3.5 w-3.5 text-violet-600" />
                    +977
                  </span>
                  <input
                    id="booking-mobile"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    placeholder="980XXXXXXX"
                    aria-invalid={Boolean(errors.mobileNumber)}
                    aria-describedby={
                      errors.mobileNumber ? 'booking-mobile-err' : undefined
                    }
                    {...register('mobileNumber')}
                    className={cn(
                      'w-full rounded-r-xl border bg-slate-50/70 px-4 py-3 font-mono text-sm text-slate-900 transition-all focus:bg-white focus:outline-none focus:ring-3',
                      errors.mobileNumber
                        ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/15'
                        : 'border-slate-200 focus:border-violet-600 focus:ring-violet-600/15'
                    )}
                  />
                </div>
                {errors.mobileNumber && (
                  <p
                    id="booking-mobile-err"
                    className="mt-1.5 text-left text-xs font-medium text-rose-600"
                  >
                    {errors.mobileNumber.message}
                  </p>
                )}
              </div>

              {/* Email Address */}
              <div>
                <label
                  htmlFor="booking-email"
                  className="block font-mono text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Email Address <span className="text-rose-600">*</span>
                </label>
                <div className="relative mt-2">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="booking-email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    aria-invalid={Boolean(errors.email)}
                    aria-describedby={
                      errors.email ? 'booking-email-err' : undefined
                    }
                    {...register('email')}
                    className={cn(
                      'w-full rounded-xl border bg-slate-50/70 py-3 pl-10 pr-4 text-sm text-slate-900 transition-all focus:bg-white focus:outline-none focus:ring-3',
                      errors.email
                        ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/15'
                        : 'border-slate-200 focus:border-violet-600 focus:ring-violet-600/15'
                    )}
                  />
                </div>
                {errors.email ? (
                  <p
                    id="booking-email-err"
                    className="mt-1.5 text-left text-xs font-medium text-rose-600"
                  >
                    {errors.email.message}
                  </p>
                ) : (
                  <p className="mt-1 text-left text-[11px] text-slate-500">
                    All {quantity} individual QR tickets will be emailed here
                    after payment verification.
                  </p>
                )}
              </div>

              {/* Individual Guest Names Assignment (when quantity > 1) */}
              {quantity > 1 && (
                <div className="rounded-2xl border border-violet-100 bg-violet-50/40 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-violet-800">
                    <Users className="h-4 w-4" />
                    <span>Individual Guest Names ({quantity} QR Passes)</span>
                  </div>
                  <p className="text-left text-[11px] text-slate-600">
                    Each guest gets a separate QR pass. Customize guest names
                    below or leave blank to auto-label.
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {Array.from({ length: quantity }).map((_, idx) => (
                      <div key={idx}>
                        <label
                          htmlFor={`guest-name-${idx}`}
                          className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500"
                        >
                          Guest {idx + 1}
                        </label>
                        <input
                          id={`guest-name-${idx}`}
                          type="text"
                          maxLength={100}
                          value={guestNames[idx] ?? ''}
                          onChange={(e) =>
                            handleGuestNameEdit(idx, e.target.value)
                          }
                          placeholder={
                            idx === 0
                              ? watchedValues.fullName?.trim() || 'Guest 1'
                              : `Guest ${idx + 1}`
                          }
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-violet-600 focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {showPriceSummary && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs font-semibold text-emerald-800"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span>
                    Attendee details verified! Your Special Offer summary is
                    ready on the right.
                  </span>
                </div>
              )}
            </div>

            {/* Right Column: Validation-Gated PriceSummary */}
            <div className="lg:col-span-6">
              {showPriceSummary ? (
                <PriceSummary category={category} pricing={pricing} />
              ) : (
                <div className="flex h-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-violet-200 bg-violet-50/40 p-6 text-center sm:p-8">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-100 text-violet-700">
                    <Lock className="h-5 w-5" />
                  </div>
                  <h3 className="mt-4 text-base font-bold text-slate-900">
                    Complete Customer Details to Reveal Price Summary
                  </h3>
                  <p className="mt-2 max-w-sm text-center text-xs leading-relaxed text-slate-600 sm:text-sm">
                    Enter your full name, +977 mobile number, and email address
                    to unlock JAY MEDIA&apos;s Special Offer concert rate for{' '}
                    <strong className="text-slate-900">
                      {quantity} &times; {category}
                    </strong>{' '}
                    ticket{quantity > 1 ? 's' : ''}.
                  </p>
                  <button
                    type="button"
                    onClick={handleVerifyFieldsClick}
                    className="mt-5 inline-flex items-center gap-2 rounded-xl border border-violet-300 bg-white px-4 py-2.5 text-xs font-semibold text-violet-700 shadow-2xs transition hover:border-violet-500 hover:bg-violet-50"
                  >
                    <span>Verify Details &amp; View Special Offer</span>
                  </button>
                  {manualRevealRequested && !showPriceSummary && (
                    <p className="mt-2.5 text-center text-xs font-medium text-rose-600">
                      Please resolve the highlighted customer fields first.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Action Bar */}
          <div className="mt-8 flex flex-col-reverse items-stretch justify-between gap-3 border-t border-slate-100 pt-6 sm:flex-row sm:items-center">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onBack}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Back to Ticket Selection</span>
            </button>

            <button
              type="submit"
              disabled={!showPriceSummary || isSubmitting}
              className={cn(
                'inline-flex items-center justify-center gap-2.5 rounded-xl px-7 py-3.5 text-sm font-semibold text-white shadow-lg transition-all duration-200',
                showPriceSummary && !isSubmitting
                  ? 'bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 shadow-violet-600/25 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-violet-600/35'
                  : 'cursor-not-allowed bg-slate-300 text-slate-500 shadow-none'
              )}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Reserving Tickets...</span>
                </>
              ) : (
                <>
                  <span>Continue to QR Payment</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
