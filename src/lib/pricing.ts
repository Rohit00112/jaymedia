import { z } from 'zod';
import type { TicketTypeDocument } from '@/lib/ticketing/types';

export interface PriceBreakdown {
  quantity: number;
  currency: 'NPR';
  unitOriginalPrice: number;
  unitDiscountAmount: number;
  unitFinalPrice: number;
  originalAmount: number;
  discountAmount: number;
  totalAmount: number;
  totalAmountPaisa: number;
  hasDiscount: boolean;
}

export const ALLOWED_NCELL_MOBILE_REGEX = /^(980|981|982|970|971)\d{7}$/;

function stripNepalCountryPrefix(raw: string): string {
  const digitsOnly = raw.replace(/\D/g, '');
  if (digitsOnly.length === 13 && digitsOnly.startsWith('977')) {
    return digitsOnly.slice(3);
  }
  if (digitsOnly.length === 14 && digitsOnly.startsWith('00977')) {
    return digitsOnly.slice(5);
  }
  if (digitsOnly.length === 11 && digitsOnly.startsWith('0')) {
    return digitsOnly.slice(1);
  }
  return digitsOnly;
}

/**
 * Strips spaces, dashes, and optional +977 / 977 country code to extract a valid 10-digit
 * Ncell mobile number starting with 980, 981, 982, 970, or 971 followed by 7 digits.
 */
export function extractNepalTenDigitMobile(raw: string): string | null {
  const core = stripNepalCountryPrefix(raw);
  return ALLOWED_NCELL_MOBILE_REGEX.test(core) ? core : null;
}

/**
 * Returns canonical E.164 Nepal mobile format: +97798XXXXXXXX
 */
export function normalizeNepalMobileE164(raw: string): string | null {
  const tenDigit = extractNepalTenDigitMobile(raw);
  return tenDigit ? `+977${tenDigit}` : null;
}

/**
 * Formats +9779XXXXXXXXX nicely as "+977 9XXXXXXXXX" for display (supports any stored 10-digit 97/98 record).
 */
export function formatNepalMobileDisplay(raw: string): string {
  const core = stripNepalCountryPrefix(raw);
  if (/^(97|98)\d{8}$/.test(core)) {
    return `+977 ${core}`;
  }
  return raw;
}

/**
 * Formats integer NPR amounts cleanly with South Asian / standard grouping (e.g., "Rs. 4,500" or "NPR 4,500")
 */
export function formatNpr(
  amount: number,
  prefix: 'Rs.' | 'NPR' = 'Rs.'
): string {
  const safeAmount = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `${prefix} ${safeAmount.toLocaleString('en-NP')}`;
}

/**
 * Server-authoritative pricing calculation.
 * Never accepts price inputs from client requests; reads strictly from the TicketType record.
 */
export function calculateTicketPricing(
  ticketType: Pick<
    TicketTypeDocument,
    'originalPrice' | 'discountAmount' | 'finalPrice'
  >,
  quantity: number
): PriceBreakdown {
  const qty = Math.max(1, Math.floor(quantity));
  const unitOriginalPrice = Math.max(0, Math.round(ticketType.originalPrice));
  const unitDiscountAmount = Math.min(
    unitOriginalPrice,
    Math.max(0, Math.round(ticketType.discountAmount))
  );
  const computedUnitFinal = unitOriginalPrice - unitDiscountAmount;
  const unitFinalPrice =
    ticketType.finalPrice === computedUnitFinal
      ? ticketType.finalPrice
      : computedUnitFinal;

  const originalAmount = unitOriginalPrice * qty;
  const discountAmount = unitDiscountAmount * qty;
  const totalAmount = unitFinalPrice * qty;
  const totalAmountPaisa = totalAmount * 100;

  return {
    quantity: qty,
    currency: 'NPR',
    unitOriginalPrice,
    unitDiscountAmount,
    unitFinalPrice,
    originalAmount,
    discountAmount,
    totalAmount,
    totalAmountPaisa,
    hasDiscount: unitDiscountAmount > 0,
  };
}

/**
 * Shared Customer Details validation schema (Step 3 + Server API)
 */
export const customerDetailsFormSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, { message: 'Please enter your full name (at least 2 characters).' })
    .max(100, { message: 'Full name cannot exceed 100 characters.' })
    .refine((val) => /^[a-zA-Z\s.'-]+$/.test(val), {
      message: 'Full name may only contain letters, spaces, and standard punctuation.',
    }),
  mobileNumber: z
    .string()
    .trim()
    .min(1, { message: 'Mobile number is required.' })
    .refine((val) => extractNepalTenDigitMobile(val) !== null, {
      message: 'Please enter a valid 10-digit mobile number.',
    }),
  email: z
    .string()
    .trim()
    .min(1, { message: 'Email address is required for ticket delivery.' })
    .email({ message: 'Please enter a valid email address.' })
    .max(160, { message: 'Email address is too long.' }),
});

export type CustomerDetailsFormValues = z.infer<
  typeof customerDetailsFormSchema
>;
