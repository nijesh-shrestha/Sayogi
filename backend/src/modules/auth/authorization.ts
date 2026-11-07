import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../../lib/prisma.js';
import { getSessionUser } from './session.js';

export type AppRole =
  | 'CUSTOMER'
  | 'INDIVIDUAL_PROVIDER'
  | 'BUSINESS_OWNER'
  | 'BUSINESS_STAFF'
  | 'TECHNICIAN'
  | 'ADMIN';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: {
        id: string;
        roles: Set<string>;
      };
      businessMembershipRole?: string;
    }
  }
}

export async function requireAuth(
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> {
  const user = await getSessionUser(prisma, request);
  if (!user || user.status !== 'ACTIVE') {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  const roles = await prisma.userRole.findMany({
    where: { userId: user.id },
    select: { role: { select: { code: true } } },
  });
  request.authUser = {
    id: user.id,
    roles: new Set(roles.map(({ role }) => role.code)),
  };
  next();
}

export function requireRole(...allowedRoles: AppRole[]) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const roles = request.authUser?.roles;
    if (!roles || !allowedRoles.some((role) => roles.has(role))) {
      response.status(403).json({ error: 'Insufficient permissions' });
      return;
    }
    next();
  };
}

export async function requireBusinessPermission(
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> {
  const businessId =
    typeof request.params.businessId === 'string'
      ? request.params.businessId
      : undefined;
  const userId = request.authUser?.id;
  if (!businessId || !userId) {
    response.status(403).json({ error: 'Business access denied' });
    return;
  }

  const membership = await prisma.businessMembership.findFirst({
    where: { businessId, userId, status: 'ACTIVE' },
    select: { role: true },
  });
  if (!membership) {
    response.status(403).json({ error: 'Business access denied' });
    return;
  }

  request.businessMembershipRole = membership.role;
  next();
}
