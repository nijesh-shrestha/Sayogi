import { formatMoney, statusLabel } from '@/lib/format';
import { PaymentActions } from '@/features/payments/components/PaymentActions';
import type { Booking, Payment } from '@/types';

type BookingListProps = {
  bookings: Booking[];
  payments: Payment[];
  busy: boolean;
  onPay: (booking: Booking, method: 'CASH' | 'STRIPE') => void;
  onCancel: (id: string) => void;
  onReview: (bookingId: string) => void;
};

export function BookingList({
  bookings,
  payments,
  busy,
  onPay,
  onCancel,
  onReview,
}: BookingListProps) {
  return (
    <section className="stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Your activity</span>
          <h2>My bookings</h2>
        </div>
        <span className="status-pill">{bookings.length} total</span>
      </div>
      {bookings.length === 0 ? (
        <div className="empty-state card">
          <h3>No bookings yet</h3>
          <p className="muted">Your upcoming service requests will appear here.</p>
        </div>
      ) : (
        bookings.map((booking) => {
          const payment = payments.find((item) => item.booking?.id === booking.id);
          return (
            <article className="booking-card card" key={booking.id}>
              <div className="booking-card-top">
                <div>
                  <span className="eyebrow">{booking.bookingNumber}</span>
                  <h3>{booking.serviceCategory?.name ?? 'Service request'}</h3>
                </div>
                <span className="status-pill">{statusLabel(booking.status)}</span>
              </div>
              <p className="muted">
                {new Date(booking.scheduledStartAt).toLocaleString('en-NP', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </p>
              {booking.agreedAmount && (
                <strong>{formatMoney(booking.agreedAmount, booking.currency)}</strong>
              )}
              <div className="booking-actions">
                {['PENDING', 'CONFIRMED'].includes(booking.status) && (
                  <button
                    className="button secondary"
                    onClick={() => onCancel(booking.id)}
                    disabled={busy}
                  >
                    Cancel
                  </button>
                )}
                <PaymentActions
                  booking={booking}
                  payment={payment}
                  busy={busy}
                  onPay={onPay}
                />
                {booking.status === 'COMPLETED' && (
                  <button
                    className="button"
                    onClick={() => onReview(booking.id)}
                    disabled={busy}
                  >
                    Review service
                  </button>
                )}
              </div>
            </article>
          );
        })
      )}
    </section>
  );
}
