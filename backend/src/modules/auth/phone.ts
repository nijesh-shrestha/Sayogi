import { AuthError } from './errors.js';

export function normalizePhone(phone: string): string {
  const normalized = phone.replace(/[\s()-]/g, '');

  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    throw new AuthError('Invalid phone number', 400);
  }

  return normalized;
}
