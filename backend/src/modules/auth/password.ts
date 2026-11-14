import { randomBytes, createHash } from 'node:crypto';
import argon2 from 'argon2';
import { AuthTokenType, PrismaClient } from '@prisma/client';
import { AuthError } from './errors.js';

const TOKEN_TTL_MS = {
  EMAIL_VERIFICATION: 24 * 60 * 60 * 1000,
  PASSWORD_RESET: 15 * 60 * 1000,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(
  password: string,
  passwordHash: string,
): Promise<boolean> {
  return argon2.verify(passwordHash, password);
}

export function hashAuthToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function issueAuthToken(
  prisma: PrismaClient,
  userId: string,
  type: AuthTokenType,
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await prisma.authToken.deleteMany({
    where: { userId, type },
  });
  await prisma.authToken.create({
    data: {
      userId,
      type,
      tokenHash: hashAuthToken(token),
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS[type]),
    },
  });
  return token;
}

export async function consumeAuthToken(
  prisma: PrismaClient,
  token: string,
  type: AuthTokenType,
) {
  const authToken = await prisma.authToken.findFirst({
    where: {
      tokenHash: hashAuthToken(token),
      type,
      consumedAt: null,
      expiresAt: { gt: new Date() },
    },
  });
  if (!authToken) throw new AuthError('Invalid or expired token', 400);
  await prisma.authToken.update({
    where: { id: authToken.id },
    data: { consumedAt: new Date() },
  });
  return authToken.userId;
}
