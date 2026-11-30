import { useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '@/lib/api';
import type { User, View } from '@/types';

type UseAuthActionsOptions = {
  setUser: (user: User | null) => void;
  loadMarketplace: () => Promise<void>;
  clearAccountData: () => void;
  setBusy: (busy: boolean) => void;
  setError: (error: string) => void;
  setMessage: (message: string) => void;
  showError: (error: unknown) => void;
  navigate: (view: View) => void;
};

export function useAuthActions({
  setUser,
  loadMarketplace,
  clearAccountData,
  setBusy,
  setError,
  setMessage,
  showError,
  navigate,
}: UseAuthActionsOptions) {
  const [authStep, setAuthStep] = useState<'phone' | 'code'>('phone');

  async function requestOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const form = new FormData(event.currentTarget);
      await api('/auth/otp/request', {
        method: 'POST',
        body: JSON.stringify({ phone: form.get('phone') }),
      });
      setAuthStep('code');
      setMessage('OTP sent. Check your configured SMS provider or development console.');
    } catch (requestError) {
      showError(requestError);
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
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
      await loadMarketplace();
    } catch (requestError) {
      showError(requestError);
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST' });
      setUser(null);
      clearAccountData();
      setMessage('You have been signed out.');
      navigate('discover');
    } catch (requestError) {
      showError(requestError);
    }
  }

  return { authStep, setAuthStep, requestOtp, verifyOtp, logout };
}
