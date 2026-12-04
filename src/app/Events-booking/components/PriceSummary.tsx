'use client';

import { BadgePercent, CheckCircle2, Sparkles, Tag } from 'lucide-react';
import { formatNpr, type PriceBreakdown } from '@/lib/pricing';

interface PriceSummaryProps {
  category: string;
  pricing: PriceBreakdown;
}

export default function PriceSummary({ category, pricing }: PriceSummaryProps) {
  return (
    <div className="animate-scale-fade overflow-hidden rounded-2xl border-2 border-violet-200 bg-gradient-to-br from-violet-50/90 via-white to-purple-50/80 shadow-[0_14px_34px_-12px_rgba(109,40,217,0.18)]">
      {/* Special Offer Ribbon */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 px-5 py-3 text-white">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-amber-300" />
          <span className="text-xs font-bold uppercase tracking-wider">
            Special Concert Offer Unlocked
          </span>
        </div>
        {pricing.hasDiscount && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-300 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-950">
            <BadgePercent className="h-3.5 w-3.5" />
            Save {formatNpr(pricing.unitDiscountAmount, 'Rs.')} / Ticket
          </span>
        )}
      </div>

      <div className="space-y-4 p-5 sm:p-6">
        {/* Per-Ticket Offer Card */}
        <div className="rounded-xl border border-violet-100 bg-white p-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-violet-700">
              <Tag className="h-3.5 w-3.5" />
              {category} Ticket — Per Pass Rate
            </span>
            <span className="rounded-md bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
              Special Offer Applied
            </span>
          </div>

          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex items-center justify-between text-slate-500">
              <dt>Regular Price</dt>
              <dd className="font-mono line-through decoration-rose-500/80 decoration-2">
                {formatNpr(pricing.unitOriginalPrice, 'Rs.')}
              </dd>
            </div>

            {pricing.hasDiscount && (
              <div className="flex items-center justify-between text-emerald-700">
                <dt className="font-medium">Special Discount</dt>
                <dd className="font-mono font-semibold">
                  &minus; {formatNpr(pricing.unitDiscountAmount, 'Rs.')}
                </dd>
              </div>
            )}

            <div className="flex items-center justify-between border-t border-dashed border-slate-200 pt-2 font-bold text-slate-900">
              <dt>Special Offer Price</dt>
              <dd className="font-mono text-base text-violet-700">
                {formatNpr(pricing.unitFinalPrice, 'Rs.')}
              </dd>
            </div>
          </dl>
        </div>

        {/* Dynamic Order Totals */}
        <div className="space-y-2.5 rounded-xl border border-violet-100 bg-violet-50/50 p-4">
          <div className="flex items-center justify-between text-xs text-slate-600 sm:text-sm">
            <span>
              Original Total ({pricing.quantity} &times;{' '}
              {formatNpr(pricing.unitOriginalPrice, 'Rs.')})
            </span>
            <span className="font-mono text-slate-400 line-through">
              {formatNpr(pricing.originalAmount, 'Rs.')}
            </span>
          </div>

          {pricing.hasDiscount && (
            <div className="flex items-center justify-between text-xs font-medium text-emerald-700 sm:text-sm">
              <span>
                Total Special Discount ({pricing.quantity} &times;{' '}
                {formatNpr(pricing.unitDiscountAmount, 'Rs.')})
              </span>
              <span className="font-mono font-semibold">
                &minus; {formatNpr(pricing.discountAmount, 'Rs.')}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-violet-200/80 pt-3">
            <div>
              <span className="block text-sm font-bold text-slate-900 sm:text-base">
                Final Payable Amount
              </span>
              <span className="block text-[11px] text-slate-500">
                {pricing.quantity} &times; {category} Pass
                {pricing.quantity > 1 ? 'es' : ''} &bull; All inclusive (NPR)
              </span>
            </div>
            <div className="text-right">
              <span className="block font-mono text-2xl font-extrabold tracking-tight text-violet-700 sm:text-3xl">
                {formatNpr(pricing.totalAmount, 'Rs.')}
              </span>
              <span className="block font-mono text-[11px] font-medium text-slate-500">
                ({formatNpr(pricing.totalAmount, 'NPR')})
              </span>
            </div>
          </div>
        </div>

        <p className="flex items-center gap-2 text-left text-xs font-medium text-emerald-700">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          You save {formatNpr(pricing.discountAmount, 'Rs.')} in total on this
          booking!
        </p>
      </div>
    </div>
  );
}
