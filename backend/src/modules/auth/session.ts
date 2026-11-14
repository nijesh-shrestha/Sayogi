import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import type { PrismaClient, User } from '@prisma/client';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = 'kaamsathi_session';

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createSession(
  prisma: PrismaClient,
  user: User,
  request: Request,
  response: Response,
): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  await prisma.userSession.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      ipAddress: request.ip,
      userAgent: request.get('user-agent'),
    },
  });

  response.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: ['production', 'staging'].includes(process.env.NODE_ENV ?? ''),
    sameSite: 'lax',
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

export async function getSessionUser(
  prisma: PrismaClient,
  request: Request,
): Promise<User | null> {
  const token = request.cookies?.[SESSION_COOKIE];
  if (!token) return null;

  const session = await prisma.userSession.findFirst({
    where: {
      tokenHash: hashToken(token),
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    include: { user: true },
  });

  return session?.user ?? null;
}

export async function revokeSession(
  prisma: PrismaClient,
  request: Request,
  response: Response,
): Promise<void> {
  const token = request.cookies?.[SESSION_COOKIE];
  if (token) {
    await prisma.userSession.updateMany({
      where: { tokenHash: hashToken(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  response.clearCookie(SESSION_COOKIE, { httpOnly: true, path: '/' });
}

export async function revokeAllSessions(
  prisma: PrismaClient,
  userId: string,
): Promise<void> {
  await prisma.userSession.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
