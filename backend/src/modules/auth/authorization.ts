import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../../lib/prisma.js';
import { sendApiError } from '../../lib/http.js';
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
    sendApiError(response, 401, 'UNAUTHORIZED', 'Authentication required');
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
      sendApiError(
        response,
        403,
        'FORBIDDEN',
        'Insufficient permissions',
      );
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
    sendApiError(response, 403, 'FORBIDDEN', 'Business access denied');
    return;
  }

  const membership = await prisma.businessMembership.findFirst({
    where: { businessId, userId, status: 'ACTIVE' },
    select: { role: true },
  });
  if (!membership) {
    sendApiError(response, 403, 'FORBIDDEN', 'Business access denied');
    return;
  }

  request.businessMembershipRole = membership.role;
  next();
}
