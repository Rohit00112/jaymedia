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
  Phone,
  ShieldAlert,
  User,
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
  pricingRule: PricingRule;
  defaultValues: CustomerDetailsFormValues;
  isSubmitting: boolean;
  serverError: string | null;
  serverErrorField?: 'mobileNumber' | 'email' | null;
  onBack: () => void;
  onSubmitCustomerDetails: (values: CustomerDetailsFormValues) => Promise<void>;
}

export default function CustomerDetails({
  category,
  pricingRule,
  defaultValues,
  isSubmitting,
  serverError,
  serverErrorField,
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
    () => calculateTicketPricing(pricingRule, 1),
    [pricingRule]
  );

  const handleVerifyFieldsClick = async () => {
    setManualRevealRequested(true);
    await trigger();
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
                Customer Details
              </h2>
              <p className="mt-1 text-left text-xs text-violet-100 sm:text-sm">
                One mobile number and one email address can book 1 ticket only.
              </p>
            </div>

            <div className="rounded-2xl border border-white/25 bg-white/15 px-4 py-2 text-xs font-bold text-white backdrop-blur-xs">
              1 &times; {category} Ticket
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
            {/* Left Column: Customer Form */}
            <div className="space-y-5 lg:col-span-6">
              <div className="flex items-center gap-2.5 rounded-xl border border-violet-100 bg-violet-50/70 px-4 py-2.5 text-xs font-semibold text-violet-900">
                <ShieldAlert className="h-4 w-4 shrink-0 text-violet-600" />
                <span>
                  Limit: 1 Number &amp; 1 Email = 1 Concert Ticket Only
                </span>
              </div>

              {/* Full Name */}
              <div>
                <label
                  htmlFor="booking-full-name"
                  className="block font-mono text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Full Name <span className="text-rose-600">*</span>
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
                    placeholder="98XXXXXXXX"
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
                {errors.mobileNumber ? (
                  <p
                    id="booking-mobile-err"
                    className="mt-1.5 text-left text-xs font-medium text-rose-600"
                  >
                    {errors.mobileNumber.message}
                  </p>
                ) : (
                  <p className="mt-1 text-left text-[11px] text-slate-500">
                    10-digit Nepal mobile number (1 ticket allowed per mobile
                    number).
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
                    Our team will send your verified ticket to this email
                    address (1 ticket per email).
                  </p>
                )}
              </div>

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
                    Enter your full name, +977 Nepal mobile number, and email
                    address to unlock JAY MEDIA&apos;s Special Offer concert
                    rate for{' '}
                    <strong className="text-slate-900">
                      1 &times; {category}
                    </strong>{' '}
                    ticket.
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
                  <span>Reserving Your Ticket...</span>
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
