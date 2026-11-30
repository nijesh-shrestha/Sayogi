'use client';

import { useEffect, useMemo, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { AppShell } from '@/components/layout/AppShell';
import { AuthPanel } from '@/features/auth/components/AuthPanel';
import { BookingList } from '@/features/bookings/components/BookingList';
import { DiscoverView } from '@/features/discover/components/DiscoverView';
import { NotificationList } from '@/features/notifications/components/NotificationList';
import { ProviderDesk } from '@/features/provider/components/ProviderDesk';
import { ProviderWorkspace } from '@/features/provider/components/ProviderWorkspace';
import { ProfilePanel } from '@/features/profile/components/ProfilePanel';
import { ReviewDialog } from '@/features/reviews/components/ReviewDialog';
import { useAuthActions } from '@/features/auth/hooks/useAuthActions';
import { useBookingActions } from '@/features/bookings/hooks/useBookingActions';
import { useAddressActions } from '@/features/profile/hooks/useAddressActions';
import { useNotificationActions } from '@/features/notifications/hooks/useNotificationActions';
import type {
  Address,
  Booking,
  Category,
  Notification,
  Payment,
  ProviderAccount,
  ProviderAvailabilityException,
  ProviderAvailabilityRule,
  ProviderDocument,
  ProviderService,
  ProviderServiceArea,
  User,
  View,
} from '@/types';

export function MarketplacePage() {
  const [view, setView] = useState<View>('discover');
  const [categories, setCategories] = useState<Category[]>([]);
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [reviewingBookingId, setReviewingBookingId] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [user, setUser] = useState<User | null>(null);
  const [provider, setProvider] = useState<ProviderAccount | null>(null);
  const [providerDocuments, setProviderDocuments] = useState<ProviderDocument[]>([]);
  const [providerServices, setProviderServices] = useState<ProviderService[]>([]);
  const [providerAvailability, setProviderAvailability] = useState<ProviderAvailabilityRule[]>([]);
  const [providerExceptions, setProviderExceptions] = useState<ProviderAvailabilityException[]>([]);
  const [providerServiceAreas, setProviderServiceAreas] = useState<ProviderServiceArea[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const unreadCount = useMemo(
    () => notifications.filter((notification) => notification.status !== 'READ').length,
    [notifications],
  );
  const isProvider = user?.roles?.includes('INDIVIDUAL_PROVIDER') ?? false;
  const providerBookings = isProvider ? bookings : [];
  const customerBookings = user ? bookings : [];

  function showError(requestError: unknown) {
    setError(requestError instanceof Error ? requestError.message : 'Something went wrong.');
  }

  async function loadMarketplace(location?: { latitude: string; longitude: string }) {
    setLoading(true);
    setError('');
    try {
      const providerQuery = location
        ? `?latitude=${encodeURIComponent(location.latitude)}&longitude=${encodeURIComponent(location.longitude)}`
        : '';
      const [categoryData] = await Promise.all([
        api<Category[]>('/service-categories'),
        api('/providers' + providerQuery),
      ]);
      setCategories(categoryData);
      try {
        const currentUser = await api<User>('/auth/me');
        setUser(currentUser);
        const [addressData, bookingData, notificationData, paymentData, providerData] = await Promise.all([
          api<Array<{ address: Address }>>('/customers/addresses'),
          api<Booking[]>('/bookings/me'),
          api<Notification[]>('/notifications/me'),
          api<Payment[]>('/payments/me'),
          api<ProviderAccount[]>('/providers/me'),
        ]);
        setAddresses(addressData.map((item) => item.address));
        setBookings(bookingData);
        setNotifications(notificationData);
        setPayments(paymentData);
        const currentProvider = providerData[0] ?? null;
        setProvider(currentProvider);
        if (currentProvider) {
          const [documents, services] = await Promise.all([
            api<ProviderDocument[]>('/providers/me/documents'),
            api<ProviderService[]>('/providers/me/services'),
          ]);
          setProviderDocuments(documents);
          setProviderServices(services);
          setProviderAvailability(await api<ProviderAvailabilityRule[]>('/providers/me/availability'));
          setProviderExceptions(await api<ProviderAvailabilityException[]>('/providers/me/availability/exceptions'));
          setProviderServiceAreas(await api<ProviderServiceArea[]>('/providers/me/service-areas'));
        }
      } catch (requestError) {
        if (requestError instanceof ApiError && requestError.status === 401) {
          setUser(null);
        } else {
          throw requestError;
        }
      }
    } catch (requestError) {
      showError(requestError);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const initialView = new URLSearchParams(window.location.search).get('view') as View | null;
    if (initialView && ['discover', 'bookings', 'notifications', 'provider', 'profile'].includes(initialView)) {
      setView(initialView);
    }
    void loadMarketplace();
  }, []);

  function navigate(nextView: View) {
    setView(nextView);
    window.history.replaceState({}, '', `?view=${nextView}`);
  }

  function clearAccountData() {
    setAddresses([]);
    setBookings([]);
    setNotifications([]);
    setPayments([]);
    setProvider(null);
    setProviderDocuments([]);
    setProviderServices([]);
    setProviderAvailability([]);
    setProviderExceptions([]);
    setProviderServiceAreas([]);
  }

  const { authStep, setAuthStep, requestOtp, verifyOtp, logout } =
    useAuthActions({
      setUser,
      loadMarketplace,
      clearAccountData,
      setBusy,
      setError,
      setMessage,
      showError,
      navigate,
    });
  const { addAddress } = useAddressActions({
    setAddresses,
    setBusy,
    setError,
    setMessage,
    showError,
  });
  const { markNotificationRead } = useNotificationActions({
    setNotifications,
    showError,
  });
  const { updateBookingStatus, respondToOffer, payForBooking, submitReview } =
    useBookingActions({
      reviewingBookingId,
      setBookings,
      setPayments,
      setReviewingBookingId,
      setBusy,
      setError,
      setMessage,
      showError,
    });

  return (
    <AppShell
      view={view}
      user={user}
      isProvider={isProvider}
      unreadCount={unreadCount}
      message={message}
      error={error}
      onNavigate={navigate}
    >
      {!user && (
        <AuthPanel
          authStep={authStep}
          busy={busy}
          onRequestOtp={requestOtp}
          onVerifyOtp={verifyOtp}
          onStepChange={setAuthStep}
        />
      )}

      {loading ? <div className="loading-state"><span className="spinner" /> Loading marketplace...</div> : (
        <>
          {view === 'discover' && <DiscoverView />}

          {view === 'bookings' && <BookingList bookings={customerBookings} payments={payments} busy={busy} onPay={payForBooking} onCancel={(id) => void updateBookingStatus(id, 'CANCELLED')} onReview={setReviewingBookingId} />}
          {reviewingBookingId && (
            <ReviewDialog
              busy={busy}
              onSubmit={submitReview}
              onCancel={() => setReviewingBookingId(null)}
            />
          )}
          {view === 'provider' && user && <ProviderWorkspace provider={provider} categories={categories} documents={providerDocuments} services={providerServices} availability={providerAvailability} exceptions={providerExceptions} serviceAreas={providerServiceAreas} busy={busy} onProviderCreated={(created) => { setProvider(created); void loadMarketplace(); }} onDocumentsChanged={setProviderDocuments} onServicesChanged={setProviderServices} onAvailabilityChanged={setProviderAvailability} onExceptionsChanged={setProviderExceptions} onServiceAreasChanged={setProviderServiceAreas} />}
          {view === 'provider' && isProvider && <ProviderDesk bookings={providerBookings} busy={busy} onRespond={respondToOffer} onStatus={updateBookingStatus} />}
          {view === 'notifications' && <NotificationList notifications={notifications} onRead={markNotificationRead} />}
          {view === 'profile' && user && (
            <ProfilePanel
              user={user}
              addresses={addresses}
              busy={busy}
              onLogout={() => void logout()}
              onAddAddress={addAddress}
            />
          )}
        </>
      )}
    </AppShell>
  );
}
