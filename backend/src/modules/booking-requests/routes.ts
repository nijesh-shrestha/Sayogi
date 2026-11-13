import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';

const router = Router();
export const quotationRouter = Router();
const uuid = z.string().uuid();
const decimal = z.string().trim().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/);

const requestSchema = z
  .object({
    serviceId: uuid.optional(),
    categoryId: uuid.optional(),
    addressId: uuid,
    description: z.string().trim().min(1).max(5000),
    preferredAt: z.coerce.date().optional(),
    attachmentIds: z.array(uuid).max(20).default([]),
  })
  .superRefine((input, context) => {
    if (!input.serviceId && !input.categoryId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['categoryId'],
        message: 'A service or category is required',
      });
    }
    if (input.preferredAt && input.preferredAt <= new Date()) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['preferredAt'],
        message: 'Preferred time must be in the future',
      });
    }
  });

const quotationSchema = z.object({
  serviceId: uuid.optional(),
  items: z
    .array(
      z.object({
        description: z.string().trim().min(1).max(500),
        quantity: decimal,
        unitPrice: decimal,
      }),
    )
    .min(1)
    .max(50),
  taxAmount: decimal.default('0'),
  currency: z.string().length(3).default('NPR'),
  scopeDescription: z.string().trim().min(1).max(5000),
  validUntil: z.coerce.date(),
  scheduledStartAt: z.coerce.date(),
  scheduledEndAt: z.coerce.date().optional(),
});

function requestInclude() {
  return {
    service: { select: { id: true, name: true, estimatedDurationMinutes: true } },
    category: { select: { id: true, name: true } },
    address: {
      select: {
        id: true,
        label: true,
        municipality: true,
        district: true,
        streetAddress: true,
      },
    },
    quotations: {
      include: { items: true },
      orderBy: { createdAt: 'desc' as const },
    },
  } satisfies Prisma.BookingRequestInclude;
}

async function assertAddressOwnership(userId: string, addressId: string) {
  const owned = await prisma.customerAddress.findUnique({
    where: { userId_addressId: { userId, addressId } },
  });
  if (!owned) throw new AuthError('Address is not available to this customer', 403);
}

async function getProviderForUser(providerId: string, userId: string) {
  const provider = await prisma.providerAccount.findFirst({
    where: {
      id: providerId,
      verificationStatus: 'APPROVED',
      listingStatus: 'ACTIVE',
      OR: [
        { individualProfile: { userId } },
        { business: { memberships: { some: { userId, status: 'ACTIVE' } } } },
      ],
    },
  });
  if (!provider) throw new AuthError('Provider access denied', 403);
  return provider;
}

async function getEligibleService(
  request: {
    serviceId: string | null;
    categoryId: string | null;
  },
  providerId: string,
  serviceId?: string,
) {
  if (serviceId && request.serviceId && serviceId !== request.serviceId) {
    throw new AuthError('Quotation service does not match the request', 400);
  }
  const service = await prisma.service.findFirst({
    where: {
      id: serviceId ?? request.serviceId ?? undefined,
      providerAccountId: providerId,
      isActive: true,
      ...(request.categoryId ? { categoryId: request.categoryId } : {}),
      ...(request.serviceId ? { id: request.serviceId } : {}),
      providerAccount: { verificationStatus: 'APPROVED', listingStatus: 'ACTIVE' },
    },
  });
  if (!service) throw new AuthError('Provider does not offer a matching service', 403);
  return service;
}

async function getAuthorizedRequest(requestId: string, userId: string) {
  const bookingRequest = await prisma.bookingRequest.findUnique({
    where: { id: requestId },
    include: requestInclude(),
  });
  if (!bookingRequest) throw new AuthError('Booking request not found', 404);
  if (bookingRequest.customerId === userId) return bookingRequest;
  const eligible = await prisma.service.findFirst({
    where: {
      providerAccount: {
        verificationStatus: 'APPROVED',
        listingStatus: 'ACTIVE',
        OR: [
          { individualProfile: { userId } },
          { business: { memberships: { some: { userId, status: 'ACTIVE' } } } },
        ],
      },
      isActive: true,
      ...(bookingRequest.serviceId
        ? { id: bookingRequest.serviceId }
        : { categoryId: bookingRequest.categoryId! }),
    },
  });
  if (!eligible) throw new AuthError('Booking request access denied', 403);
  return bookingRequest;
}

router.post('/', requireAuth, async (request, response, next) => {
  try {
    const input = requestSchema.parse(request.body);
    const customerId = request.authUser!.id;
    await assertAddressOwnership(customerId, input.addressId);
    const serviceId = input.serviceId;
    let categoryId = input.categoryId;
    if (serviceId) {
      const service = await prisma.service.findFirst({
        where: { id: serviceId, isActive: true, category: { isActive: true } },
      });
      if (!service) throw new AuthError('Service is not available', 409);
      if (categoryId && categoryId !== service.categoryId) {
        throw new AuthError('Service and category do not match', 400);
      }
      categoryId = service.categoryId;
    } else {
      const category = await prisma.serviceCategory.findFirst({
        where: { id: categoryId, isActive: true },
      });
      if (!category) throw new AuthError('Service category not found', 404);
    }
    const created = await prisma.bookingRequest.create({
      data: {
        customerId,
        serviceId,
        categoryId,
        addressId: input.addressId,
        description: input.description,
        preferredAt: input.preferredAt,
        attachmentIds: input.attachmentIds,
      },
      include: requestInclude(),
    });
    response.status(201).json({ data: created });
  } catch (error) {
    next(error);
  }
});

router.get('/me', requireAuth, async (request, response, next) => {
  try {
    const requests = await prisma.bookingRequest.findMany({
      where: { customerId: request.authUser!.id },
      include: requestInclude(),
      orderBy: { createdAt: 'desc' },
    });
    response.json({ data: requests });
  } catch (error) {
    next(error);
  }
});

router.get('/:requestId', requireAuth, async (request, response, next) => {
  try {
    const bookingRequest = await getAuthorizedRequest(
      uuid.parse(request.params.requestId),
      request.authUser!.id,
    );
    response.json({ data: bookingRequest });
  } catch (error) {
    next(error);
  }
});

router.post('/:requestId/cancel', requireAuth, async (request, response, next) => {
  try {
    const requestId = uuid.parse(request.params.requestId);
    const bookingRequest = await prisma.bookingRequest.findFirst({
      where: { id: requestId, customerId: request.authUser!.id },
    });
    if (!bookingRequest) throw new AuthError('Booking request not found', 404);
    if (bookingRequest.status !== 'OPEN') {
      throw new AuthError('Only open requests can be cancelled', 409);
    }
    await prisma.$transaction([
      prisma.bookingRequest.update({
        where: { id: requestId },
        data: { status: 'CANCELLED' },
      }),
      prisma.quotation.updateMany({
        where: { bookingRequestId: requestId, status: 'SUBMITTED' },
        data: { status: 'REJECTED' },
      }),
    ]);
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

router.get('/:requestId/quotations', requireAuth, async (request, response, next) => {
  try {
    const bookingRequest = await getAuthorizedRequest(
      uuid.parse(request.params.requestId),
      request.authUser!.id,
    );
    const quotations = await prisma.quotation.findMany({
      where: {
        bookingRequestId: bookingRequest.id,
        ...(bookingRequest.customerId === request.authUser!.id
          ? {}
          : { providerAccount: { OR: [
            { individualProfile: { userId: request.authUser!.id } },
            { business: { memberships: { some: { userId: request.authUser!.id, status: 'ACTIVE' } } } },
          ] } }),
      },
      include: { items: true, service: true },
      orderBy: { createdAt: 'desc' },
    });
    response.json({ data: quotations });
  } catch (error) {
    next(error);
  }
});

router.post('/:requestId/quotations', requireAuth, async (request, response, next) => {
  try {
    const requestId = uuid.parse(request.params.requestId);
    const input = quotationSchema.parse(request.body);
    if (input.validUntil <= new Date()) {
      throw new AuthError('Quotation validity must be in the future', 400);
    }
    if (input.scheduledStartAt <= new Date()) {
      throw new AuthError('Quotation schedule must be in the future', 400);
    }
    if (input.scheduledEndAt && input.scheduledEndAt <= input.scheduledStartAt) {
      throw new AuthError('Quotation end time must be after start time', 400);
    }
    const bookingRequest = await prisma.bookingRequest.findUnique({
      where: { id: requestId },
    });
    if (!bookingRequest || bookingRequest.status !== 'OPEN') {
      throw new AuthError('Booking request is not open', 409);
    }
    const provider = await prisma.providerAccount.findFirst({
      where: {
        verificationStatus: 'APPROVED',
        listingStatus: 'ACTIVE',
        OR: [
          { individualProfile: { userId: request.authUser!.id } },
          { business: { memberships: { some: { userId: request.authUser!.id, status: 'ACTIVE' } } } },
        ],
      },
    });
    if (!provider) throw new AuthError('Provider access denied', 403);
    const service = await getEligibleService(
      bookingRequest,
      provider.id,
      input.serviceId,
    );
    const existing = await prisma.quotation.findFirst({
      where: { bookingRequestId: requestId, providerAccountId: provider.id, status: 'SUBMITTED' },
    });
    if (existing) throw new AuthError('An active quotation already exists', 409);
    const items = input.items.map((item) => {
      const quantity = new Prisma.Decimal(item.quantity);
      const unitPrice = new Prisma.Decimal(item.unitPrice);
      return {
        ...item,
        quantity,
        unitPrice,
        lineTotal: quantity.mul(unitPrice),
      };
    });
    const subtotal = items.reduce(
      (total, item) => total.add(item.lineTotal),
      new Prisma.Decimal(0),
    );
    const taxAmount = new Prisma.Decimal(input.taxAmount);
    const totalAmount = subtotal.add(taxAmount);
    const scheduledEndAt =
      input.scheduledEndAt ??
      new Date(
        input.scheduledStartAt.getTime() +
          (service.estimatedDurationMinutes ?? 60) * 60_000,
      );
    const quotation = await prisma.quotation.create({
      data: {
        bookingRequestId: requestId,
        providerAccountId: provider.id,
        serviceId: service.id,
        subtotal,
        taxAmount,
        totalAmount,
        currency: input.currency,
        scopeDescription: input.scopeDescription,
        validUntil: input.validUntil,
        scheduledStartAt: input.scheduledStartAt,
        scheduledEndAt,
        items: { create: items },
      },
      include: { items: true, service: true },
    });
    response.status(201).json({ data: quotation });
  } catch (error) {
    next(error);
  }
});

quotationRouter.get('/:quotationId', requireAuth, async (request, response, next) => {
  try {
    const quotation = await prisma.quotation.findUnique({
      where: { id: uuid.parse(request.params.quotationId) },
      include: { items: true, bookingRequest: true, service: true, providerAccount: true },
    });
    if (!quotation) throw new AuthError('Quotation not found', 404);
    const authorized =
      quotation.bookingRequest.customerId === request.authUser!.id ||
      (await getProviderForUser(quotation.providerAccountId, request.authUser!.id)
        .then(() => true)
        .catch(() => false));
    if (!authorized) throw new AuthError('Quotation access denied', 403);
    response.json({ data: quotation });
  } catch (error) {
    next(error);
  }
});

quotationRouter.post('/:quotationId/accept', requireAuth, async (request, response, next) => {
  try {
    const quotationId = uuid.parse(request.params.quotationId);
    const customerId = request.authUser!.id;
    const quotation = await prisma.quotation.findUnique({
      where: { id: quotationId },
      include: { bookingRequest: true, service: true },
    });
    if (!quotation || quotation.bookingRequest.customerId !== customerId) {
      throw new AuthError('Quotation not found', 404);
    }
    if (quotation.status !== 'SUBMITTED' || quotation.validUntil <= new Date()) {
      throw new AuthError('Quotation is no longer eligible', 409);
    }
    if (quotation.bookingRequest.status !== 'OPEN') {
      throw new AuthError('Booking request is no longer open', 409);
    }
    const booking = await prisma.$transaction(async (transaction) => {
      const accepted = await transaction.quotation.updateMany({
        where: { id: quotationId, status: 'SUBMITTED' },
        data: { status: 'ACCEPTED' },
      });
      if (accepted.count !== 1) throw new AuthError('Quotation was already processed', 409);
      const created = await transaction.booking.create({
        data: {
          bookingNumber: `KS-${new Date().getUTCFullYear()}-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
          customerId,
          providerAccountId: quotation.providerAccountId,
          serviceId: quotation.serviceId,
          serviceCategoryId: quotation.service.categoryId,
          addressId: quotation.bookingRequest.addressId,
          bookingRequestId: quotation.bookingRequestId,
          quotationId,
          bookingMethod: 'QUOTATION',
          status: 'CONFIRMED',
          scheduledStartAt: quotation.scheduledStartAt,
          scheduledEndAt: quotation.scheduledEndAt,
          agreedAmount: quotation.totalAmount,
          currency: quotation.currency,
          confirmedAt: new Date(),
        },
      });
      await transaction.bookingRequest.update({
        where: { id: quotation.bookingRequestId },
        data: { status: 'QUOTATION_ACCEPTED' },
      });
      await transaction.quotation.updateMany({
        where: {
          bookingRequestId: quotation.bookingRequestId,
          id: { not: quotationId },
          status: 'SUBMITTED',
        },
        data: { status: 'REJECTED' },
      });
      await transaction.bookingStatusHistory.create({
        data: { bookingId: created.id, to: 'CONFIRMED', changedBy: customerId },
      });
      await transaction.outboxEvent.create({
        data: {
          aggregateType: 'BOOKING',
          aggregateId: created.id,
          eventType: 'QUOTATION_ACCEPTED',
          payload: { bookingId: created.id, quotationId },
          actorUserId: customerId,
        },
      });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    response.status(201).json({ data: booking });
  } catch (error) {
    next(error);
  }
});

quotationRouter.post('/:quotationId/reject', requireAuth, async (request, response, next) => {
  try {
    const quotation = await prisma.quotation.findUnique({
      where: { id: uuid.parse(request.params.quotationId) },
      include: { bookingRequest: true },
    });
    if (!quotation || quotation.bookingRequest.customerId !== request.authUser!.id) {
      throw new AuthError('Quotation not found', 404);
    }
    if (quotation.status !== 'SUBMITTED') throw new AuthError('Quotation is not actionable', 409);
    await prisma.quotation.update({ where: { id: quotation.id }, data: { status: 'REJECTED' } });
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

quotationRouter.post('/:quotationId/withdraw', requireAuth, async (request, response, next) => {
  try {
    const quotation = await prisma.quotation.findUnique({
      where: { id: uuid.parse(request.params.quotationId) },
    });
    if (!quotation) throw new AuthError('Quotation not found', 404);
    await getProviderForUser(quotation.providerAccountId, request.authUser!.id);
    if (quotation.status !== 'SUBMITTED') throw new AuthError('Quotation is not withdrawable', 409);
    await prisma.quotation.update({ where: { id: quotation.id }, data: { status: 'WITHDRAWN' } });
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

export default router;
