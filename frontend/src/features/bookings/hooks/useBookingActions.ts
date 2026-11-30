import type { Dispatch, FormEvent, SetStateAction } from 'react';
import { api } from '@/lib/api';
import { statusLabel } from '@/lib/format';
import type { Booking, Payment } from '@/types';

type UseBookingActionsOptions = {
  reviewingBookingId: string | null;
  setBookings: Dispatch<SetStateAction<Booking[]>>;
  setPayments: Dispatch<SetStateAction<Payment[]>>;
  setReviewingBookingId: (bookingId: string | null) => void;
  setBusy: (busy: boolean) => void;
  setError: (error: string) => void;
  setMessage: (message: string) => void;
  showError: (error: unknown) => void;
};

export function useBookingActions({
  reviewingBookingId,
  setBookings,
  setPayments,
  setReviewingBookingId,
  setBusy,
  setError,
  setMessage,
  showError,
}: UseBookingActionsOptions) {
  async function updateBookingStatus(bookingId: string, status: string) {
    setBusy(true);
    setError('');
    try {
      const booking = await api<Booking>(`/bookings/${bookingId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      setBookings((current) =>
        current.map((item) => (item.id === booking.id ? booking : item)),
      );
      setMessage(`Booking moved to ${statusLabel(status)}.`);
    } catch (requestError) {
      showError(requestError);
    } finally {
      setBusy(false);
    }
  }

  async function respondToOffer(
    bookingId: string,
    action: 'accept' | 'reject',
  ) {
    setBusy(true);
    setError('');
    try {
      const booking = await api<Booking>(
        `/bookings/${bookingId}/${action}`,
        { method: 'POST' },
      );
      setBookings((current) =>
        current.map((item) => (item.id === booking.id ? booking : item)),
      );
      setMessage(`Booking ${action === 'accept' ? 'accepted' : 'rejected'}.`);
    } catch (requestError) {
      showError(requestError);
    } finally {
      setBusy(false);
    }
  }

  async function payForBooking(
    booking: Booking,
    method: 'CASH' | 'STRIPE',
  ) {
    setBusy(true);
    setError('');
    try {
      const payment = await api<Payment | { checkoutUrl?: string }>(
        `/payments/bookings/${booking.id}/payments`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': crypto.randomUUID() },
          body: JSON.stringify({ method }),
        },
      );
      if ('checkoutUrl' in payment && payment.checkoutUrl) {
        window.location.assign(payment.checkoutUrl);
        return;
      }
      setPayments((current) => [payment as Payment, ...current]);
      setMessage(method === 'CASH' ? 'Cash payment selected.' : 'Payment started.');
    } catch (requestError) {
      showError(requestError);
    } finally {
      setBusy(false);
    }
  }

  async function submitReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reviewingBookingId) return;
    setBusy(true);
    setError('');
    try {
      const form = new FormData(event.currentTarget);
      await api(`/bookings/${reviewingBookingId}/reviews`, {
        method: 'POST',
        body: JSON.stringify({
          rating: Number(form.get('rating')),
          comment: form.get('comment'),
        }),
      });
      setMessage('Review submitted successfully.');
      setReviewingBookingId(null);
    } catch (requestError) {
      showError(requestError);
    } finally {
      setBusy(false);
    }
  }

  return {
    updateBookingStatus,
    respondToOffer,
    payForBooking,
    submitReview,
  };
}
