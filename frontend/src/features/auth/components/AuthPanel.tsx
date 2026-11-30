import type { FormEvent } from 'react';

type AuthPanelProps = {
  authStep: 'phone' | 'code';
  busy: boolean;
  onRequestOtp: (event: FormEvent<HTMLFormElement>) => void;
  onVerifyOtp: (event: FormEvent<HTMLFormElement>) => void;
  onStepChange: (step: 'phone' | 'code') => void;
};

export function AuthPanel({
  authStep,
  busy,
  onRequestOtp,
  onVerifyOtp,
  onStepChange,
}: AuthPanelProps) {
  return (
    <section className="auth-card card">
      <div>
        <span className="eyebrow">Start with confidence</span>
        <h1>Reliable help, close to home.</h1>
        <p className="muted">
          Find trusted local professionals for the jobs that matter.
        </p>
      </div>
      {authStep === 'phone' ? (
        <form className="stack" onSubmit={onRequestOtp}>
          <label>
            Phone number
            <input
              name="phone"
              placeholder="+977 9812345678"
              inputMode="tel"
              required
            />
          </label>
          <button className="button" disabled={busy}>
            {busy ? 'Sending...' : 'Continue with phone'}
          </button>
        </form>
      ) : (
        <form className="stack" onSubmit={onVerifyOtp}>
          <label>
            Phone number
            <input
              name="phone"
              placeholder="+977 9812345678"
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
          <div className="form-actions">
            <button className="button" disabled={busy}>
              {busy ? 'Verifying...' : 'Verify and continue'}
            </button>
            <button
              type="button"
              className="button secondary"
              onClick={() => onStepChange('phone')}
            >
              Use another number
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
