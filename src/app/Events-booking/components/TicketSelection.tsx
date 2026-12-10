'use client';

import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Info,
  Minus,
  Plus,
  ShieldCheck,
  Sparkles,
  Ticket,
  Users,
} from 'lucide-react';
import type { PublicTicketAvailability } from '@/lib/ticketing/types';
import { cn } from '@/lib/utils';

interface TicketSelectionProps {
  eventName: string;
  venue: string;
  ticket: PublicTicketAvailability;
  quantity: number;
  onQuantityChange: (nextQuantity: number) => void;
  onBack: () => void;
  onContinue: () => void;
}

/**
 * Step 2: Select Ticket
 * Allows choosing 1..maxPerOrder General tickets; each ticket receives an individual QR code.
 * Ticket prices are intentionally NOT displayed at this stage.
 */
export default function TicketSelection({
  eventName,
  venue,
  ticket,
  quantity,
  onQuantityChange,
  onBack,
  onContinue,
}: TicketSelectionProps) {
  const maxSelectable = Math.min(ticket.maxPerOrder, ticket.availableQuantity);
  const isSoldOut =
    ticket.status !== 'active' || ticket.availableQuantity <= 0;

  return (
    <div className="animate-fade-up mx-auto max-w-4xl">
      <div className="overflow-hidden rounded-3xl border border-violet-100 bg-white shadow-[0_20px_50px_-20px_rgba(109,40,217,0.16)]">
        {/* Header */}
        <div className="border-b border-violet-100 bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 px-6 py-6 text-white sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-violet-100">
                <Ticket className="h-3.5 w-3.5" />
                Step 2 • Select Ticket Category &amp; Quantity
              </span>
              <h2 className="mt-2 text-xl font-bold sm:text-2xl">
                Select Your Concert Passes
              </h2>
              <p className="mt-1 text-left text-xs text-violet-100 sm:text-sm">
                {eventName} &bull; {venue}
              </p>
            </div>

            <div
              className={cn(
                'inline-flex items-center gap-2 rounded-2xl border px-4 py-2 text-xs font-semibold backdrop-blur-xs',
                isSoldOut
                  ? 'border-red-300/40 bg-red-500/20 text-white'
                  : 'border-white/25 bg-white/15 text-white'
              )}
            >
              <Users className="h-4 w-4" />
              {isSoldOut ? (
                <span>Sold Out</span>
              ) : (
                <span>
                  {ticket.availableQuantity.toLocaleString('en-NP')} Tickets
                  Available
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="space-y-6 p-6 sm:p-8">
          <div
            className={cn(
              'relative rounded-2xl border-2 p-5 transition-all sm:p-6',
              isSoldOut
                ? 'border-slate-200 bg-slate-50 opacity-75'
                : 'border-violet-600 bg-gradient-to-br from-violet-50/70 via-white to-purple-50/50 shadow-md shadow-violet-600/5'
            )}
          >
            <div className="flex flex-col justify-between gap-5 md:flex-row md:items-center">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1 text-xs font-bold uppercase tracking-wider text-white">
                    <Sparkles className="h-3.5 w-3.5" />
                    {ticket.category} Pass
                  </span>
                  <span
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-xs font-semibold',
                      isSoldOut
                        ? 'bg-red-100 text-red-700'
                        : ticket.availableQuantity <= 50
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-emerald-100 text-emerald-800'
                    )}
                  >
                    {isSoldOut
                      ? 'Unavailable'
                      : ticket.availableQuantity <= 50
                        ? `Fast Filling • ${ticket.availableQuantity} left`
                        : 'Available for Booking'}
                  </span>
                </div>

                <h3 className="text-lg font-bold text-slate-900 sm:text-xl">
                  {ticket.category} Enclosure Admission
                </h3>
                <p className="text-left text-sm leading-relaxed text-slate-600">
                  {ticket.description}
                </p>
              </div>

              {/* Dynamic Quantity Selector */}
              <div className="flex shrink-0 flex-col items-start rounded-2xl border border-violet-200 bg-white p-4 shadow-xs md:items-center">
                <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Ticket Quantity
                </span>
                <div className="mt-2.5 flex items-center gap-3">
                  <button
                    type="button"
                    aria-label="Decrease ticket quantity"
                    disabled={isSoldOut || quantity <= 1}
                    onClick={() => quantity > 1 && onQuantityChange(quantity - 1)}
                    className={cn(
                      'flex h-10 w-10 items-center justify-center rounded-xl border transition-all',
                      isSoldOut || quantity <= 1
                        ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-300'
                        : 'border-violet-200 bg-violet-50 text-violet-700 hover:border-violet-500 hover:bg-violet-600 hover:text-white'
                    )}
                  >
                    <Minus className="h-4 w-4" />
                  </button>

                  <span
                    aria-live="polite"
                    className="min-w-[3rem] text-center font-mono text-2xl font-bold text-slate-900"
                  >
                    {quantity}
                  </span>

                  <button
                    type="button"
                    aria-label="Increase ticket quantity"
                    disabled={isSoldOut || quantity >= maxSelectable}
                    onClick={() =>
                      quantity < maxSelectable && onQuantityChange(quantity + 1)
                    }
                    className={cn(
                      'flex h-10 w-10 items-center justify-center rounded-xl border transition-all',
                      isSoldOut || quantity >= maxSelectable
                        ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-300'
                        : 'border-violet-200 bg-violet-50 text-violet-700 hover:border-violet-500 hover:bg-violet-600 hover:text-white'
                    )}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
                <span className="mt-2 text-[11px] text-slate-500">
                  Up to {ticket.maxPerOrder} individual QR passes
                </span>
              </div>
            </div>

            {/* Category Perks */}
            <div className="mt-5 border-t border-violet-100 pt-4">
              <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Included with {ticket.category} Ticket
              </span>
              <ul className="mt-2.5 grid gap-2 sm:grid-cols-2">
                {ticket.perks.map((perk) => (
                  <li
                    key={perk}
                    className="flex items-center gap-2 text-xs font-medium text-slate-700 sm:text-sm"
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-violet-600" />
                    <span>{perk}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="flex items-start gap-3 rounded-2xl border border-violet-100 bg-violet-50/60 p-4 text-xs leading-relaxed text-slate-700 sm:text-sm">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
            <p className="text-left">
              <strong className="font-semibold text-violet-950">
                Individual Guest QR Passes:
              </strong>{' '}
              Each ticket in your booking generates a separate, single-entry QR
              code so every guest can enter independently. Enter your attendee
              details in Step 3 to reveal JAY MEDIA&apos;s Special Offer rate!
            </p>
          </div>

          {/* Selection Footer */}
          <div className="flex flex-col-reverse items-stretch justify-between gap-3 border-t border-slate-100 pt-5 sm:flex-row sm:items-center">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Back to Event Details</span>
            </button>

            <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
              <span className="text-center text-xs font-medium text-slate-500 sm:mr-2">
                Selected:{' '}
                <strong className="text-slate-900">
                  {quantity} &times; {ticket.category} Ticket
                  {quantity > 1 ? 's' : ''}
                </strong>
              </span>

              <button
                type="button"
                disabled={isSoldOut}
                onClick={onContinue}
                className={cn(
                  'inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3.5 text-sm font-semibold text-white shadow-lg transition-all duration-200',
                  !isSoldOut
                    ? 'bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 shadow-violet-600/25 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-violet-600/35'
                    : 'cursor-not-allowed bg-slate-300 text-slate-500 shadow-none'
                )}
              >
                <span>Continue to Customer Details</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <p className="flex items-center justify-center gap-1.5 text-center text-[11px] text-slate-400">
            <ShieldCheck className="h-3.5 w-3.5 text-violet-500" />
            Real-time seat inventory protected by concurrency-safe reservation holds
          </p>
        </div>
      </div>
    </div>
  );
}
