import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';

const router = Router();

router.get('/me', requireAuth, async (request, response, next) => {
  try {
    const notifications = await prisma.notification.findMany({
      where: { userId: request.authUser!.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    response.json({ data: notifications });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/:notificationId/read',
  requireAuth,
  async (request, response, next) => {
    try {
      const notificationId = z
        .string()
        .uuid()
        .parse(request.params.notificationId);
      const updated = await prisma.notification.updateMany({
        where: { id: notificationId, userId: request.authUser!.id },
        data: { status: 'READ', readAt: new Date() },
      });
      if (updated.count !== 1)
        throw new AuthError('Notification not found', 404);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  },
);

export default router;
