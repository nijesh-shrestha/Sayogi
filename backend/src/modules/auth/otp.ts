import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { OtpPurpose, PrismaClient } from '@prisma/client';
import { AuthError } from './errors.js';

export interface OtpSender {
  send(phone: string, code: string): Promise<void>;
}

export class ConsoleOtpSender implements OtpSender {
  async send(phone: string, code: string): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      throw new AuthError('OTP delivery is not configured', 503);
    }

    console.info(`[development OTP] ${phone}: ${code}`);
  }
}

const OTP_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;

function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

function matchesHash(code: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashCode(code), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function createOtpChallenge(
  prisma: PrismaClient,
  sender: OtpSender,
  phone: string,
  purpose: OtpPurpose,
): Promise<void> {
  const recentCount = await prisma.otpChallenge.count({
    where: {
      phone,
      purpose,
      createdAt: { gte: new Date(Date.now() - 60_000) },
    },
  });

  if (recentCount >= 3) {
    throw new AuthError('Too many OTP requests', 429);
  }

  const code = randomInt(100000, 1000000).toString();
  await prisma.otpChallenge.create({
    data: {
      phone,
      purpose,
      codeHash: hashCode(code),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    },
  });

  await sender.send(phone, code);
}

export async function consumeOtpChallenge(
  prisma: PrismaClient,
  phone: string,
  purpose: OtpPurpose,
  code: string,
): Promise<void> {
  if (!/^\d{6}$/.test(code)) {
    throw new AuthError('Invalid OTP', 400);
  }

  const challenge = await prisma.otpChallenge.findFirst({
    where: {
      phone,
      purpose,
      consumedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!challenge || challenge.attempts >= MAX_ATTEMPTS) {
    throw new AuthError('Invalid or expired OTP', 401);
  }

  const valid = matchesHash(code, challenge.codeHash);
  await prisma.otpChallenge.update({
    where: { id: challenge.id },
    data: {
      attempts: { increment: 1 },
      ...(valid ? { consumedAt: new Date() } : {}),
    },
  });

  if (!valid) {
    throw new AuthError('Invalid or expired OTP', 401);
  }
}
