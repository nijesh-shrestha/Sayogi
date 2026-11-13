import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';

const router = Router();
const uuid = z.string().uuid();
const profileSchema = z.object({
  fullName: z.string().trim().min(2).max(160).optional(),
  avatarKey: z.string().trim().max(500).nullable().optional(),
});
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

const userSelect = {
  id: true,
  email: true,
  phone: true,
  fullName: true,
  avatarKey: true,
  status: true,
  emailVerifiedAt: true,
  phoneVerifiedAt: true,
  roles: { select: { role: { select: { code: true } } } },
} as const;

router.get('/me', requireAuth, async (request, response, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: request.authUser!.id },
      select: userSelect,
    });
    if (!user) throw new AuthError('User not found', 404);
    response.json({
      data: { ...user, roles: user.roles.map(({ role }) => role.code) },
    });
  } catch (error) {
    next(error);
  }
});

router.patch('/me', requireAuth, async (request, response, next) => {
  try {
    const input = profileSchema.parse(request.body);
    const user = await prisma.user.update({
      where: { id: request.authUser!.id },
      data: input,
      select: userSelect,
    });
    response.json({
      data: { ...user, roles: user.roles.map(({ role }) => role.code) },
    });
  } catch (error) {
    next(error);
  }
});

router.get('/me/addresses', requireAuth, async (request, response, next) => {
  try {
    const addresses = await prisma.customerAddress.findMany({
      where: { userId: request.authUser!.id },
      include: { address: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    response.json({ data: addresses.map(({ address, isDefault }) => ({ ...address, isDefault })) });
  } catch (error) {
    next(error);
  }
});

router.post('/me/addresses', requireAuth, async (request, response, next) => {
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
      return { created, isDefault: count === 0 };
    });
    response.status(201).json({ data: { ...address.created, isDefault: address.isDefault } });
  } catch (error) {
    next(error);
  }
});

router.get('/me/addresses/:addressId', requireAuth, async (request, response, next) => {
  try {
    const addressId = uuid.parse(request.params.addressId);
    const link = await prisma.customerAddress.findUnique({
      where: { userId_addressId: { userId: request.authUser!.id, addressId } },
      include: { address: true },
    });
    if (!link) throw new AuthError('Address not found', 404);
    response.json({ data: { ...link.address, isDefault: link.isDefault } });
  } catch (error) {
    next(error);
  }
});

router.patch('/me/addresses/:addressId', requireAuth, async (request, response, next) => {
  try {
    const addressId = uuid.parse(request.params.addressId);
    const input = addressSchema.partial().parse(request.body);
    const link = await prisma.customerAddress.findUnique({
      where: { userId_addressId: { userId: request.authUser!.id, addressId } },
    });
    if (!link) throw new AuthError('Address not found', 404);
    const address = await prisma.address.update({ where: { id: addressId }, data: input });
    response.json({ data: { ...address, isDefault: link.isDefault } });
  } catch (error) {
    next(error);
  }
});

router.delete('/me/addresses/:addressId', requireAuth, async (request, response, next) => {
  try {
    const addressId = uuid.parse(request.params.addressId);
    const link = await prisma.customerAddress.findUnique({
      where: { userId_addressId: { userId: request.authUser!.id, addressId } },
    });
    if (!link) throw new AuthError('Address not found', 404);
    const bookings = await prisma.booking.count({ where: { addressId } });
    if (bookings > 0) throw new AuthError('Address is used by an existing booking', 409);
    await prisma.$transaction(async (transaction) => {
      await transaction.customerAddress.delete({
        where: { userId_addressId: { userId: request.authUser!.id, addressId } },
      });
      await transaction.address.delete({ where: { id: addressId } });
      if (link.isDefault) {
        const replacement = await transaction.customerAddress.findFirst({
          where: { userId: request.authUser!.id },
          orderBy: { createdAt: 'desc' },
        });
        if (replacement) {
          await transaction.customerAddress.update({
            where: { userId_addressId: { userId: request.authUser!.id, addressId: replacement.addressId } },
            data: { isDefault: true },
          });
        }
      }
    });
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

router.post('/me/addresses/:addressId/default', requireAuth, async (request, response, next) => {
  try {
    const addressId = uuid.parse(request.params.addressId);
    const link = await prisma.customerAddress.findUnique({
      where: { userId_addressId: { userId: request.authUser!.id, addressId } },
    });
    if (!link) throw new AuthError('Address not found', 404);
    await prisma.$transaction([
      prisma.customerAddress.updateMany({
        where: { userId: request.authUser!.id },
        data: { isDefault: false },
      }),
      prisma.customerAddress.update({
        where: { userId_addressId: { userId: request.authUser!.id, addressId } },
        data: { isDefault: true },
      }),
    ]);
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

export default router;
