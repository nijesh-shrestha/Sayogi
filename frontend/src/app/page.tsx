'use client';

import { FormEvent, useEffect, useState } from 'react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

type Category = { id: string; name: string; description?: string | null };
type Provider = {
  id: string;
  displayName: string | null;
  providerType: string;
};
type Address = {
  id: string;
  label: string;
  streetAddress: string;
  municipality?: string | null;
};
type Booking = {
  id: string;
  bookingNumber: string;
  status: string;
  scheduledStartAt: string;
};
type User = { id: string; phone: string; fullName: string };

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...options,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const body = (await response.json().catch(() => ({}))) as {
    data?: T;
    user?: T;
    error?: string;
  };
  if (!response.ok) throw new Error(body.error ?? 'Request failed');
  return (body.data ?? body.user ?? body) as T;
}

export default function HomePage() {
  const [categories, setCategories] = useState<Category[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [providerId, setProviderId] = useState('');
  const [addressId, setAddressId] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [authStep, setAuthStep] = useState<'phone' | 'code'>('phone');
  const [authLoading, setAuthLoading] = useState(false);

  async function load() {
    try {
      const [categoryData, providerData] = await Promise.all([
        api<Category[]>('/service-categories'),
        api<Provider[]>('/providers'),
      ]);
      setCategories(categoryData);
      setProviders(providerData);
      try {
        const currentUser = await api<User>('/auth/me');
        setUser(currentUser);
        const [addressData, bookingData] = await Promise.all([
          api<Array<{ address: Address }>>('/customers/addresses'),
          api<Booking[]>('/bookings/me'),
        ]);
        setAddresses(addressData.map((item) => item.address));
        setAddressId((current) => current || addressData[0]?.address.id || '');
        setBookings(
          bookingData.filter((booking) => booking.status !== 'COMPLETED'),
        );
      } catch {
        setUser(null);
      }
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Sign in to continue',
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function requestOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setAuthLoading(true);
    try {
      const form = new FormData(event.currentTarget);
      await api('/auth/otp/request', {
        method: 'POST',
        body: JSON.stringify({ phone: form.get('phone') }),
      });
      setAuthStep('code');
      setMessage(
        'OTP requested. Check your configured SMS or development console.',
      );
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Could not request OTP',
      );
    } finally {
      setAuthLoading(false);
    }
  }

  async function verifyOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setAuthLoading(true);
    try {
      const form = new FormData(event.currentTarget);
      const currentUser = await api<User>('/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({
          phone: form.get('phone'),
          code: form.get('code'),
          fullName: form.get('fullName') || undefined,
        }),
      });
      setUser(currentUser);
      setAuthStep('phone');
      setMessage(`Welcome, ${currentUser.fullName}.`);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Could not verify OTP',
      );
    } finally {
      setAuthLoading(false);
    }
  }

  async function logout() {
    await api('/auth/logout', { method: 'POST' });
    setUser(null);
    setAddresses([]);
    setBookings([]);
    setMessage('You have been signed out.');
  }

  async function addAddress(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const address = await api<Address>('/customers/addresses', {
        method: 'POST',
        body: JSON.stringify({
          label: form.get('label'),
          streetAddress: form.get('streetAddress'),
          municipality: form.get('municipality') || undefined,
          district: form.get('district') || undefined,
          countryCode: 'NP',
        }),
      });
      setAddresses((current) => [address, ...current]);
      setAddressId(address.id);
      event.currentTarget.reset();
      setMessage('Address saved.');
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Could not save address',
      );
    }
  }

  async function createBooking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const booking = await api<Booking>('/bookings', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({
          categoryId,
          providerAccountId: providerId || undefined,
          addressId,
          scheduledStartAt: new Date(
            String(form.get('scheduledStartAt')),
          ).toISOString(),
          customerNotes: form.get('customerNotes') || undefined,
        }),
      });
      setBookings((current) => [booking, ...current]);
      setMessage(`Booking ${booking.bookingNumber} created.`);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Could not create booking',
      );
    }
  }

  return (
    <main className="shell">
      <header className="hero">
        <div>
          <div className="eyebrow">KaamSathi Nepal</div>
          <h1>Reliable help, close to home.</h1>
          <p className="muted">
            Choose a service, share your location, and let trusted providers
            take it from here.
          </p>
        </div>
        {user ? (
          <div className="stack">
            <span className="status">{user.fullName}</span>
            <button className="button secondary" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        ) : (
          <span className="status">Sign in to book</span>
        )}
      </header>
      {message && <p className="notice">{message}</p>}
      {error && (
        <p className="notice error">
          {error}. Please sign in with the phone OTP flow before booking.
        </p>
      )}
      {!user && (
        <section className="card stack">
          <h2>Sign in with phone</h2>
          {authStep === 'phone' ? (
            <form className="stack" onSubmit={requestOtp}>
              <label>
                Phone number
                <input
                  name="phone"
                  placeholder="+9779812345678"
                  inputMode="tel"
                  required
                />
              </label>
              <button className="button" disabled={authLoading}>
                {authLoading ? 'Sending...' : 'Send OTP'}
              </button>
            </form>
          ) : (
            <form className="stack" onSubmit={verifyOtp}>
              <label>
                Phone number
                <input
                  name="phone"
                  placeholder="+9779812345678"
                  inputMode="tel"
                  required
                />
              </label>
              <label>
                Your name <span className="muted">(new customers)</span>
                <input name="fullName" placeholder="Your full name" />
              </label>
              <label>
                6-digit OTP
                <input
                  name="code"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                />
              </label>
              <div className="grid">
                <button className="button" disabled={authLoading}>
                  {authLoading ? 'Verifying...' : 'Verify and continue'}
                </button>
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => setAuthStep('phone')}
                >
                  Use another number
                </button>
              </div>
            </form>
          )}
        </section>
      )}
      {loading ? (
        <p className="muted">Loading marketplace...</p>
      ) : (
        <div className="stack">
          <section className="card">
            <h2>1. Choose a service</h2>
            <div className="grid">
              {categories.map((category) => (
                <button
                  className={`card ${categoryId === category.id ? 'selected' : ''}`}
                  key={category.id}
                  onClick={() => setCategoryId(category.id)}
                >
                  <strong>{category.name}</strong>
                  <p className="muted">
                    {category.description ??
                      'Professional help from local providers.'}
                  </p>
                </button>
              ))}
            </div>
          </section>
          <section className="card">
            <h2>
              2. Choose a provider <span className="muted">(optional)</span>
            </h2>
            <div className="grid">
              <button
                className={`card ${providerId === '' ? 'selected' : ''}`}
                onClick={() => setProviderId('')}
              >
                <strong>Find the best available provider</strong>
                <p className="muted">
                  Platform dispatch will notify eligible providers.
                </p>
              </button>
              {providers.map((provider) => (
                <button
                  className={`card ${providerId === provider.id ? 'selected' : ''}`}
                  key={provider.id}
                  onClick={() => setProviderId(provider.id)}
                >
                  <strong>{provider.displayName ?? 'Service provider'}</strong>
                  <p className="muted">{provider.providerType.toLowerCase()}</p>
                </button>
              ))}
            </div>
          </section>
          {user && (
            <section className="grid">
              <form className="card stack" onSubmit={addAddress}>
                <h2>3. Add a service address</h2>
                <label>
                  Label
                  <input name="label" placeholder="Home" required />
                </label>
                <label>
                  Street address
                  <textarea name="streetAddress" required />
                </label>
                <label>
                  Municipality
                  <input name="municipality" placeholder="Kathmandu" />
                </label>
                <label>
                  District
                  <input name="district" placeholder="Kathmandu" />
                </label>
                <button className="button secondary">Save address</button>
              </form>
              <form className="card stack" onSubmit={createBooking}>
                <h2>4. Schedule booking</h2>
                <label>
                  Saved address
                  <select
                    value={addressId}
                    onChange={(event) => setAddressId(event.target.value)}
                    required
                  >
                    <option value="">Select an address</option>
                    {addresses.map((address) => (
                      <option key={address.id} value={address.id}>
                        {address.label} — {address.streetAddress}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Date and time
                  <input
                    name="scheduledStartAt"
                    type="datetime-local"
                    required
                  />
                </label>
                <label>
                  Notes
                  <textarea
                    name="customerNotes"
                    placeholder="Tell the provider anything useful."
                  />
                </label>
                <button className="button" disabled={!categoryId || !addressId}>
                  Request booking
                </button>
              </form>
            </section>
          )}
          {user && (
            <section className="card">
              <h2>Your active bookings</h2>
              {bookings.length === 0 ? (
                <p className="muted">No active bookings yet.</p>
              ) : (
                <div className="stack">
                  {bookings.map((booking) => (
                    <div key={booking.id}>
                      <strong>{booking.bookingNumber}</strong>{' '}
                      <span className="status">{booking.status}</span>
                      <p className="muted">
                        {new Date(booking.scheduledStartAt).toLocaleString()}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </main>
  );
}
