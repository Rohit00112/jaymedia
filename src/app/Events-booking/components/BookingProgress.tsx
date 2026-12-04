'use client';

import {
  Calendar,
  Check,
  MailCheck,
  QrCode,
  Ticket,
  UserCheck,
} from 'lucide-react';
import { cn } from '@/lib/utils';

export type BookingStepNumber = 1 | 2 | 3 | 4 | 5;

interface StepItem {
  step: BookingStepNumber;
  label: string;
  shortLabel: string;
  subtitle: string;
  icon: typeof Calendar;
}

export const BOOKING_STEPS: StepItem[] = [
  {
    step: 1,
    label: 'Event Details',
    shortLabel: 'Event',
    subtitle: 'Concert info & terms',
    icon: Calendar,
  },
  {
    step: 2,
    label: 'Select Ticket',
    shortLabel: 'Ticket',
    subtitle: '1 General pass limit',
    icon: Ticket,
  },
  {
    step: 3,
    label: 'Customer Details',
    shortLabel: 'Details',
    subtitle: 'Attendee & offer reveal',
    icon: UserCheck,
  },
  {
    step: 4,
    label: 'QR Payment',
    shortLabel: 'Scan & Pay',
    subtitle: 'Official Fonepay QR',
    icon: QrCode,
  },
  {
    step: 5,
    label: 'Confirmation',
    shortLabel: 'Submitted',
    subtitle: 'Email ticket delivery',
    icon: MailCheck,
  },
];

interface BookingProgressProps {
  currentStep: BookingStepNumber;
  onStepSelect?: (step: BookingStepNumber) => void;
  canNavigateBack?: boolean;
}

export default function BookingProgress({
  currentStep,
  onStepSelect,
  canNavigateBack = true,
}: BookingProgressProps) {
  const activeStepMeta =
    BOOKING_STEPS.find((s) => s.step === currentStep) || BOOKING_STEPS[0];
  const progressPercent = Math.round(
    ((currentStep - 1) / (BOOKING_STEPS.length - 1)) * 100
  );

  return (
    <div
      aria-label="Booking Progress"
      className="rounded-2xl border border-violet-100 bg-white/95 p-4 shadow-[0_10px_35px_-15px_rgba(109,40,217,0.14)] backdrop-blur-sm sm:p-6"
    >
      {/* Mobile Single-Step Layout */}
      <div className="lg:hidden">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 via-purple-600 to-indigo-600 text-white shadow-md shadow-violet-500/25">
              <activeStepMeta.icon className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-violet-100 px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-violet-700">
                  Step {currentStep} of {BOOKING_STEPS.length}
                </span>
              </div>
              <h2 className="mt-1 text-base font-bold text-slate-900">
                {activeStepMeta.label}
              </h2>
              <p className="text-left text-xs text-slate-500">
                {activeStepMeta.subtitle}
              </p>
            </div>
          </div>
          <span className="font-mono text-xs font-semibold text-violet-700">
            {Math.round((currentStep / BOOKING_STEPS.length) * 100)}%
          </span>
        </div>

        <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-violet-100">
          <div
            className="h-full rounded-full bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 transition-all duration-500 ease-out"
            style={{
              width: `${Math.round((currentStep / BOOKING_STEPS.length) * 100)}%`,
            }}
          />
        </div>

        <div className="mt-3 grid grid-cols-5 gap-1.5">
          {BOOKING_STEPS.map((item) => {
            const isCompleted = item.step < currentStep;
            const isActive = item.step === currentStep;
            return (
              <div
                key={item.step}
                className={cn(
                  'h-1 rounded-full transition-colors duration-300',
                  isCompleted
                    ? 'bg-emerald-500'
                    : isActive
                      ? 'bg-violet-600'
                      : 'bg-slate-200'
                )}
              />
            );
          })}
        </div>
      </div>

      {/* Desktop Horizontal 5-Step Stepper */}
      <div className="hidden lg:block">
        <div className="relative">
          <div
            aria-hidden="true"
            className="absolute left-[10%] right-[10%] top-5 h-1 rounded-full bg-violet-100"
          >
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-500 via-violet-600 to-purple-600 transition-all duration-500 ease-out"
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          <ol className="relative z-10 grid grid-cols-5 gap-2">
            {BOOKING_STEPS.map((item) => {
              const Icon = item.icon;
              const isCompleted = item.step < currentStep;
              const isActive = item.step === currentStep;
              const isClickable =
                canNavigateBack &&
                Boolean(onStepSelect) &&
                item.step < currentStep &&
                currentStep <= 3;

              return (
                <li
                  key={item.step}
                  className="flex flex-col items-center text-center"
                >
                  <button
                    type="button"
                    disabled={!isClickable}
                    onClick={() => isClickable && onStepSelect?.(item.step)}
                    aria-current={isActive ? 'step' : undefined}
                    className={cn(
                      'group flex flex-col items-center focus:outline-none',
                      isClickable ? 'cursor-pointer' : 'cursor-default'
                    )}
                  >
                    <span
                      className={cn(
                        'flex h-10 w-10 items-center justify-center rounded-full border-2 text-sm font-semibold transition-all duration-300',
                        isCompleted
                          ? 'border-emerald-500 bg-emerald-500 text-white shadow-sm shadow-emerald-500/25 group-hover:scale-105'
                          : isActive
                            ? 'scale-110 border-violet-600 bg-gradient-to-br from-violet-600 via-purple-600 to-indigo-600 text-white shadow-lg shadow-violet-600/30 ring-4 ring-violet-100'
                            : 'border-slate-200 bg-white text-slate-400'
                      )}
                    >
                      {isCompleted ? (
                        <Check className="h-4 w-4 stroke-[2.5]" />
                      ) : (
                        <Icon className="h-4 w-4" />
                      )}
                    </span>

                    <span
                      className={cn(
                        'mt-2.5 text-xs font-semibold transition-colors',
                        isActive
                          ? 'text-violet-700'
                          : isCompleted
                            ? 'text-slate-900'
                            : 'text-slate-400'
                      )}
                    >
                      {item.label}
                    </span>
                    <span
                      className={cn(
                        'mt-0.5 text-[11px] leading-tight',
                        isActive ? 'text-slate-600' : 'text-slate-400'
                      )}
                    >
                      {item.subtitle}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </div>
  );
}
