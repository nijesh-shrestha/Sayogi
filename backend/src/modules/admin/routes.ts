import { Router } from 'express';
import { ListingStatus, VerificationStatus } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth, requireRole } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';
import { getPaymentGateway } from '../payments/gateway.js';

const router = Router();
const uuid = z.string().uuid();
const categorySchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(140)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: z.string().trim().max(5000).nullable().optional(),
  iconKey: z.string().trim().max(120).nullable().optional(),
  parentId: uuid.nullable().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
});
const policySchema = z.object({
  customerBeforeStartPercent: z.number().int().min(0).max(100),
  customerAfterStartPercent: z.number().int().min(0).max(100),
  providerNoShowPercent: z.number().int().min(0).max(100),
});

router.use(requireAuth, requireRole('ADMIN'));

router.get('/providers', async (request, response, next) => {
  try {
    const status = request.query.verificationStatus
      ? z.nativeEnum(VerificationStatus).parse(request.query.verificationStatus)
      : undefined;
    const providers = await prisma.providerAccount.findMany({
      where: status ? { verificationStatus: status } : undefined,
      include: { individualProfile: true, business: true },
      orderBy: { createdAt: 'asc' },
    });
    response.json({
      data: providers.map((provider) => ({
        id: provider.id,
        providerType: provider.providerType,
        verificationStatus: provider.verificationStatus,
        listingStatus: provider.listingStatus,
        name:
          provider.individualProfile?.displayName ?? provider.business?.name,
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.patch('/providers/:providerId', async (request, response, next) => {
  try {
    const providerId = uuid.parse(request.params.providerId);
    const input = z
      .object({
        verificationStatus: z.nativeEnum(VerificationStatus).optional(),
        listingStatus: z.nativeEnum(ListingStatus).optional(),
      })
      .refine((value) => value.verificationStatus || value.listingStatus, {
        message: 'At least one provider status is required',
      })
      .parse(request.body);
    const before = await prisma.providerAccount.findUnique({
      where: { id: providerId },
    });
    if (!before) throw new AuthError('Provider account not found', 404);
    const provider = await prisma.providerAccount.update({
      where: { id: providerId },
      data: input,
    });
    await prisma.auditLog.create({
      data: {
        actorUserId: request.authUser!.id,
        action: 'ADMIN_PROVIDER_STATUS_UPDATED',
        entityType: 'PROVIDER_ACCOUNT',
        entityId: providerId,
        beforeData: {
          verificationStatus: before.verificationStatus,
          listingStatus: before.listingStatus,
        },
        afterData: {
          verificationStatus: provider.verificationStatus,
          listingStatus: provider.listingStatus,
        },
      },
    });
    response.json({ data: provider });
  } catch (error) {
    next(error);
  }
});

router.post('/categories', async (request, response, next) => {
  try {
    const input = categorySchema.parse(request.body);
    const category = await prisma.serviceCategory.create({ data: input });
    await prisma.auditLog.create({
      data: {
        actorUserId: request.authUser!.id,
        action: 'ADMIN_CATEGORY_CREATED',
        entityType: 'SERVICE_CATEGORY',
        entityId: category.id,
        afterData: category,
      },
    });
    response.status(201).json({ data: category });
  } catch (error) {
    next(error);
  }
});

router.patch('/categories/:categoryId', async (request, response, next) => {
  try {
    const categoryId = uuid.parse(request.params.categoryId);
    const input = categorySchema.partial().parse(request.body);
    const before = await prisma.serviceCategory.findUnique({
      where: { id: categoryId },
    });
    if (!before) throw new AuthError('Service category not found', 404);
    const category = await prisma.serviceCategory.update({
      where: { id: categoryId },
      data: input,
    });
    await prisma.auditLog.create({
      data: {
        actorUserId: request.authUser!.id,
        action: 'ADMIN_CATEGORY_UPDATED',
        entityType: 'SERVICE_CATEGORY',
        entityId: categoryId,
        beforeData: before,
        afterData: category,
      },
    });
    response.json({ data: category });
  } catch (error) {
    next(error);
  }
});

router.get('/cancellation-policy', async (_request, response, next) => {
  try {
    const policy = await prisma.cancellationPolicy.findUnique({
      where: { key: 'DEFAULT' },
    });
    response.json({ data: policy });
  } catch (error) {
    next(error);
  }
});

router.put('/cancellation-policy', async (request, response, next) => {
  try {
    const input = policySchema.parse(request.body);
    const policy = await prisma.cancellationPolicy.upsert({
      where: { key: 'DEFAULT' },
      create: { key: 'DEFAULT', ...input, updatedById: request.authUser!.id },
      update: { ...input, updatedById: request.authUser!.id },
    });
    await prisma.auditLog.create({
      data: {
        actorUserId: request.authUser!.id,
        action: 'ADMIN_CANCELLATION_POLICY_UPDATED',
        entityType: 'CANCELLATION_POLICY',
        entityId: policy.id,
        afterData: policy,
      },
    });
    response.json({ data: policy });
  } catch (error) {
    next(error);
  }
});

router.get('/refunds', async (_request, response, next) => {
  try {
    const refunds = await prisma.refund.findMany({
      include: {
        payment: {
          include: {
            booking: { select: { bookingNumber: true, customerId: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    response.json({ data: refunds });
  } catch (error) {
    next(error);
  }
});

router.post('/payments/:paymentId/refunds', async (request, response, next) => {
  try {
    const paymentId = uuid.parse(request.params.paymentId);
    const input = z
      .object({
        amount: z.number().positive(),
        reason: z.string().trim().min(1).max(500),
      })
      .parse(request.body);
    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      include: { refunds: true },
    });
    if (
      !payment ||
      !['CAPTURED', 'PARTIALLY_REFUNDED'].includes(payment.status)
    ) {
      throw new AuthError('Captured payment not found', 404);
    }
    const refunded = payment.refunds
      .filter((refund) => refund.status === 'SUCCEEDED')
      .reduce((sum, refund) => sum + Number(refund.amount), 0);
    if (input.amount > Number(payment.amount) - refunded) {
      throw new AuthError('Refund exceeds the remaining captured amount', 400);
    }
    const gateway = getPaymentGateway(
      payment.method === 'STRIPE' ? 'stripe' : 'development',
    );
    const providerRefund = await gateway.refund({
      paymentId: payment.id,
      amount: input.amount.toFixed(2),
    });
    const refund = await prisma.$transaction(async (transaction) => {
      const created = await transaction.refund.create({
        data: {
          paymentId,
          amount: input.amount,
          reason: input.reason,
          status: 'SUCCEEDED',
          providerReference: providerRefund.providerReference,
          requestedBy: request.authUser!.id,
          processedAt: new Date(),
        },
      });
      await transaction.payment.update({
        where: { id: paymentId },
        data: {
          status:
            input.amount === Number(payment.amount) - refunded
              ? 'REFUNDED'
              : 'PARTIALLY_REFUNDED',
        },
      });
      return created;
    });
    await prisma.auditLog.create({
      data: {
        actorUserId: request.authUser!.id,
        action: 'ADMIN_REFUND_CREATED',
        entityType: 'REFUND',
        entityId: refund.id,
        afterData: { paymentId, amount: input.amount, reason: input.reason },
      },
    });
    response.status(201).json({ data: refund });
  } catch (error) {
    next(error);
  }
});

export default router;
