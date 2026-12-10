'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ConcertEventDocument,
  ManualQrPaymentConfig,
  PublicBookingSummary,
  PublicTicketAvailability,
} from '@/lib/ticketing/types';
import type { CustomerDetailsFormValues } from '@/lib/pricing';
import BookingProgress, { type BookingStepNumber } from './BookingProgress';
import EventDetails from './EventDetails';
import TicketSelection from './TicketSelection';
import CustomerDetails from './CustomerDetails';
import ManualQrPayment from './ManualQrPayment';
import PaymentSuccess from './PaymentSuccess';

const SESSION_STORAGE_KEY = 'jmm_events_manual_qr_booking_v2';

interface StoredBookingSession {
  bookingId: string;
  accessToken: string;
  customerValues?: CustomerDetailsFormValues;
  quantity?: number;
  guestNames?: string[];
}

interface EventsBookingFlowProps {
  event: ConcertEventDocument;
  initialTicket: PublicTicketAvailability;
  qrConfig: ManualQrPaymentConfig;
  pricingRule: {
    originalPrice: number;
    discountAmount: number;
    finalPrice: number;
  };
}

export default function EventsBookingFlow({
  event,
  initialTicket,
  qrConfig,
  pricingRule,
}: EventsBookingFlowProps) {
  const containerTopRef = useRef<HTMLDivElement>(null);

  const [currentStep, setCurrentStep] = useState<BookingStepNumber>(1);
  const [acceptedTerms, setAcceptedTerms] = useState<boolean>(true);
  const [ticketInfo, setTicketInfo] =
    useState<PublicTicketAvailability>(initialTicket);
  const [quantity, setQuantity] = useState<number>(1);
  const [guestNames, setGuestNames] = useState<string[]>(['']);
  const [customerValues, setCustomerValues] =
    useState<CustomerDetailsFormValues>({
      fullName: '',
      mobileNumber: '',
      email: '',
    });

  const [activeBooking, setActiveBooking] =
    useState<PublicBookingSummary | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);

  const [isCreatingBooking, setIsCreatingBooking] = useState(false);
  const [customerServerError, setCustomerServerError] = useState<string | null>(
    null
  );
  const [customerErrorField, setCustomerErrorField] = useState<
    'mobileNumber' | 'email' | null
  >(null);

  const [isSubmittingQr, setIsSubmittingQr] = useState(false);
  const [qrStepError, setQrStepError] = useState<string | null>(null);

  const scrollToFlowTop = useCallback(() => {
    if (typeof window !== 'undefined' && containerTopRef.current) {
      const y =
        containerTopRef.current.getBoundingClientRect().top +
        window.scrollY -
        92;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
  }, []);

  const refreshAvailability = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/bookings?mode=availability&eventId=${encodeURIComponent(
          event.eventId
        )}`,
        { cache: 'no-store' }
      );
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ticket) {
        setTicketInfo(data.ticket);
      }
    } catch {
      // Ignore transient refresh failure
    }
  }, [event.eventId]);

  useEffect(() => {
    let savedSession: StoredBookingSession | null = null;
    try {
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (raw) {
        savedSession = JSON.parse(raw) as StoredBookingSession;
      }
    } catch {
      savedSession = null;
    }

    if (!savedSession) return;

    void (async () => {
      await Promise.resolve();
      if (savedSession.customerValues) {
        setCustomerValues(savedSession.customerValues);
      }
      if (savedSession.quantity) {
        setQuantity(savedSession.quantity);
      }
      if (Array.isArray(savedSession.guestNames)) {
        setGuestNames(savedSession.guestNames);
      }

      if (savedSession.bookingId && savedSession.accessToken) {
        const token = savedSession.accessToken;
        try {
          const res = await fetch(
            `/api/bookings?bookingId=${encodeURIComponent(
              savedSession.bookingId
            )}`,
            {
              headers: { 'x-booking-token': token },
              cache: 'no-store',
            }
          );
          if (!res.ok) {
            sessionStorage.removeItem(SESSION_STORAGE_KEY);
            return;
          }
          const data = await res.json();
          const restoredBooking = data?.booking as
            | PublicBookingSummary
            | undefined;
          if (!restoredBooking) return;

          if (
            restoredBooking.bookingStatus === 'submitted' ||
            restoredBooking.bookingStatus === 'confirmed'
          ) {
            setActiveBooking(restoredBooking);
            setAccessToken(token);
            setCurrentStep(5);
          } else if (
            restoredBooking.bookingStatus === 'pending' &&
            new Date(restoredBooking.expiresAt).getTime() > Date.now()
          ) {
            setActiveBooking(restoredBooking);
            setAccessToken(token);
            setCurrentStep(4);
          } else {
            sessionStorage.removeItem(SESSION_STORAGE_KEY);
          }
        } catch {
          // Ignore session restore error
        }
      }
    })();
  }, []);

  const handleQuantityChange = useCallback(
    (nextQty: number) => {
      const maxAllowed = Math.max(
        1,
        Math.min(ticketInfo.maxPerOrder, ticketInfo.availableQuantity)
      );
      const clamped = Math.max(1, Math.min(maxAllowed, nextQty));
      setQuantity(clamped);
      setGuestNames((prev) => {
        const next = [...prev];
        while (next.length < clamped) next.push('');
        return next.slice(0, clamped);
      });
    },
    [ticketInfo.availableQuantity, ticketInfo.maxPerOrder]
  );

  const handleCreateBooking = async (values: CustomerDetailsFormValues) => {
    setIsCreatingBooking(true);
    setCustomerServerError(null);
    setCustomerErrorField(null);
    setQrStepError(null);
    setCustomerValues(values);

    const normalizedGuests = Array.from({ length: quantity }).map((_, idx) => {
      const entered = guestNames[idx]?.trim();
      if (entered) return entered;
      return idx === 0
        ? values.fullName.trim()
        : `${values.fullName.trim()} (Guest ${idx + 1})`;
    });

    try {
      const idempotencyKey = `${values.email.trim().toLowerCase()}:${event.eventId}:${ticketInfo.ticketTypeId}:${quantity}`;
      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: event.eventId,
          ticketTypeId: ticketInfo.ticketTypeId,
          quantity,
          customerName: values.fullName,
          mobileNumber: values.mobileNumber,
          email: values.email,
          guestNames: normalizedGuests,
          acceptedTerms: true,
          idempotencyKey,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data?.booking || !data?.accessToken) {
        setCustomerServerError(
          data?.error || 'Unable to reserve tickets. Please check your details.'
        );
        if (data?.field === 'mobileNumber' || data?.field === 'email') {
          setCustomerErrorField(data.field);
        }
        await refreshAvailability();
        return;
      }

      const createdBooking = data.booking as PublicBookingSummary;
      const token = String(data.accessToken);

      setActiveBooking(createdBooking);
      setAccessToken(token);

      try {
        const toStore: StoredBookingSession = {
          bookingId: createdBooking.bookingId,
          accessToken: token,
          customerValues: values,
          quantity,
          guestNames: normalizedGuests,
        };
        sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(toStore));
      } catch {
        // Ignore storage quota issues
      }

      await refreshAvailability();
      setCurrentStep(4);
      scrollToFlowTop();
    } catch {
      setCustomerServerError(
        'Network error while reserving your tickets. Please check your connection and try again.'
      );
    } finally {
      setIsCreatingBooking(false);
    }
  };

  const handleConfirmManualQr = async (paymentRemarks?: string) => {
    if (!activeBooking || !accessToken) return;
    setIsSubmittingQr(true);
    setQrStepError(null);

    try {
      const res = await fetch('/api/payments/manual/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingId: activeBooking.bookingId,
          accessToken,
          paymentRemarks,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data?.booking) {
        setQrStepError(
          data?.error ||
            'Unable to confirm your booking right now. Please try again.'
        );
        return;
      }

      setActiveBooking(data.booking as PublicBookingSummary);
      setCurrentStep(5);
      scrollToFlowTop();
    } catch {
      setQrStepError(
        'Network error while submitting your booking. Please check your internet connection and click Continue again.'
      );
    } finally {
      setIsSubmittingQr(false);
    }
  };

  const handleExpireActiveBooking = useCallback(async () => {
    if (!activeBooking || !accessToken) return;
    if (
      activeBooking.bookingStatus === 'expired' ||
      activeBooking.bookingStatus === 'submitted' ||
      activeBooking.bookingStatus === 'confirmed'
    ) {
      return;
    }

    try {
      const res = await fetch(
        `/api/bookings/${encodeURIComponent(activeBooking.bookingId)}/expire`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accessToken, reason: 'expired' }),
        }
      );
      const data = await res.json();
      if (data?.booking) {
        setActiveBooking(data.booking as PublicBookingSummary);
      }
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
      await refreshAvailability();
      setQrStepError(
        'Your 15-minute reservation window expired and held tickets were released. Start a fresh reservation to continue.'
      );
    } catch {
      // Ignore
    }
  }, [accessToken, activeBooking, refreshAvailability]);

  const handleCancelAndEditDetails = async () => {
    if (activeBooking && accessToken) {
      try {
        await fetch(
          `/api/bookings/${encodeURIComponent(activeBooking.bookingId)}/expire`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessToken, reason: 'cancelled' }),
          }
        );
      } catch {
        // Ignore
      }
    }
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    setActiveBooking(null);
    setAccessToken(null);
    setQrStepError(null);
    await refreshAvailability();
    setCurrentStep(3);
    scrollToFlowTop();
  };

  const handleResetFullFlow = useCallback(async () => {
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore
    }
    setActiveBooking(null);
    setAccessToken(null);
    setQrStepError(null);
    setCustomerServerError(null);
    setCustomerErrorField(null);
    setQuantity(1);
    setGuestNames(['']);
    await refreshAvailability();
    setCurrentStep(2);
    scrollToFlowTop();
  }, [refreshAvailability, scrollToFlowTop]);

  const maxSelectable = Math.max(
    1,
    Math.min(ticketInfo.maxPerOrder, ticketInfo.availableQuantity)
  );

  return (
    <div ref={containerTopRef} className="space-y-8">
      <BookingProgress
        currentStep={currentStep}
        canNavigateBack={currentStep <= 3 && !isCreatingBooking}
        onStepSelect={(step) => {
          setCurrentStep(step);
          scrollToFlowTop();
        }}
      />

      {currentStep === 1 && (
        <EventDetails
          event={event}
          acceptedTerms={acceptedTerms}
          onToggleTerms={setAcceptedTerms}
          onContinue={() => {
            void refreshAvailability();
            setCurrentStep(2);
            scrollToFlowTop();
          }}
        />
      )}

      {currentStep === 2 && (
        <TicketSelection
          eventName={event.eventName}
          venue={event.venue}
          ticket={ticketInfo}
          quantity={quantity}
          onQuantityChange={handleQuantityChange}
          onBack={() => {
            setCurrentStep(1);
            scrollToFlowTop();
          }}
          onContinue={() => {
            setCurrentStep(3);
            scrollToFlowTop();
          }}
        />
      )}

      {currentStep === 3 && (
        <CustomerDetails
          category={ticketInfo.category}
          quantity={quantity}
          maxSelectable={maxSelectable}
          pricingRule={pricingRule}
          defaultValues={customerValues}
          guestNames={guestNames}
          isSubmitting={isCreatingBooking}
          serverError={customerServerError}
          serverErrorField={customerErrorField}
          onQuantityChange={handleQuantityChange}
          onGuestNamesChange={setGuestNames}
          onBack={() => {
            setCurrentStep(2);
            scrollToFlowTop();
          }}
          onSubmitCustomerDetails={handleCreateBooking}
        />
      )}

      {currentStep === 4 && activeBooking && (
        <ManualQrPayment
          booking={activeBooking}
          qrConfig={qrConfig}
          isSubmitting={isSubmittingQr}
          errorMessage={qrStepError}
          onConfirmContinue={handleConfirmManualQr}
          onCancelAndEdit={handleCancelAndEditDetails}
          onExpireBooking={handleExpireActiveBooking}
          onStartOver={handleResetFullFlow}
        />
      )}

      {currentStep === 5 && activeBooking && (
        <PaymentSuccess booking={activeBooking} />
      )}
    </div>
  );
}
