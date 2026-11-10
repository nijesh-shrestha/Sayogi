import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';

const router = Router();
const addressSchema = z.object({
  label: z.string().trim().min(1).max(80),
  recipientName: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(30).optional(),
  countryCode: z.string().length(2).default('NP'),
  province: z.string().trim().max(120).optional(),
  district: z.string().trim().max(120).optional(),
  municipality: z.string().trim().max(160).optional(),
  ward: z.string().trim().max(40).optional(),
  streetAddress: z.string().trim().min(1).max(1000),
  landmark: z.string().trim().max(500).optional(),
});

router.get('/addresses', requireAuth, async (request, response, next) => {
  try {
    const addresses = await prisma.customerAddress.findMany({
      where: { userId: request.authUser!.id },
      include: { address: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    response.json({ data: addresses });
  } catch (error) {
    next(error);
  }
});

router.post('/addresses', requireAuth, async (request, response, next) => {
  try {
    const input = addressSchema.parse(request.body);
    const address = await prisma.$transaction(async (transaction) => {
      const count = await transaction.customerAddress.count({
        where: { userId: request.authUser!.id },
      });
      const created = await transaction.address.create({
        data: { ...input, createdById: request.authUser!.id },
      });
      await transaction.customerAddress.create({
        data: {
          userId: request.authUser!.id,
          addressId: created.id,
          isDefault: count === 0,
        },
      });
      return created;
    });
    response.status(201).json({ data: address });
  } catch (error) {
    next(error);
  }
});

export default router;
