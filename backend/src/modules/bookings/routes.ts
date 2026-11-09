import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { BookingStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';
import { createInAppNotification } from '../notifications/service.js';

const router = Router();
const uuid = z.string().uuid();
const activeBookingStatuses: BookingStatus[] = [
  'PENDING',
  'CONFIRMED',
  'TECHNICIAN_ASSIGNED',
  'IN_PROGRESS',
  'COMPLETION_REQUESTED',
];
const BOOKING_RESPONSE_WINDOW_MS = 15 * 60 * 1000;

const createBookingSchema = z
  .object({
    serviceId: uuid.optional(),
    categoryId: uuid.optional(),
    providerAccountId: uuid.optional(),
    addressId: uuid,
    scheduledStartAt: z.coerce.date(),
    scheduledEndAt: z.coerce.date().optional(),
    customerNotes: z.string().trim().max(2000).optional(),
  })
  .superRefine((input, context) => {
    if (!input.providerAccountId && !input.categoryId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['categoryId'],
        message: 'A category is required for dispatch',
      });
    }
    if (input.scheduledStartAt <= new Date()) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scheduledStartAt'],
        message: 'Scheduled time must be in the future',
      });
    }
    if (
      input.scheduledEndAt &&
      input.scheduledEndAt <= input.scheduledStartAt
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scheduledEndAt'],
        message: 'End time must be after start time',
      });
    }
  });

function bookingNumber(): string {
  return `KS-${new Date().getUTCFullYear()}-${randomUUID()
    .replaceAll('-', '')
    .slice(0, 12)
    .toUpperCase()}`;
}

function assertBookingStatus(
  booking: { status: BookingStatus },
  allowed: BookingStatus[],
) {
  if (!allowed.includes(booking.status)) {
    throw new AuthError('Booking is not in a valid state for this action', 409);
  }
}

async function assertAddressOwnership(userId: string, addressId: string) {
  const address = await prisma.customerAddress.findUnique({
    where: { userId_addressId: { userId, addressId } },
  });
  if (!address) {
    throw new AuthError('Address is not available to this customer', 403);
  }
}

async function assertAvailability(
  providerAccountId: string,
  serviceId: string,
  start: Date,
  end: Date,
  excludeBookingId?: string,
) {
  const dayOfWeek = start.getUTCDay();
  const rule = await prisma.providerAvailabilityRule.findFirst({
    where: {
      providerAccountId,
      isActive: true,
      dayOfWeek,
      OR: [{ serviceId: null }, { serviceId }],
    },
  });
  const startTime = start.toISOString().slice(11, 16);
  const endTime = end.toISOString().slice(11, 16);
  if (!rule || rule.startTime > startTime || rule.endTime < endTime) {
    throw new AuthError('Provider is not available at the requested time', 409);
  }

  const exception = await prisma.providerAvailabilityException.findFirst({
    where: {
      providerAccountId,
      startsAt: { lt: end },
      endsAt: { gt: start },
    },
  });
  if (exception) {
    throw new AuthError('Provider is unavailable at the requested time', 409);
  }

  const overlap = await prisma.booking.findFirst({
    where: {
      providerAccountId,
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      status: { in: activeBookingStatuses },
      scheduledStartAt: { lt: end },
      scheduledEndAt: { gt: start },
    },
  });
  if (overlap) {
    throw new AuthError(
      'Provider is already booked at the requested time',
      409,
    );
  }
}

async function providerCanAct(providerAccountId: string, userId: string) {
  const provider = await prisma.providerAccount.findFirst({
    where: {
      id: providerAccountId,
      OR: [
        { individualProfile: { userId } },
        { business: { memberships: { some: { userId, status: 'ACTIVE' } } } },
      ],
    },
  });
  if (!provider) {
    throw new AuthError('Provider access denied', 403);
  }
}

function bookingInclude() {
  return {
    service: { select: { id: true, name: true } },
    serviceCategory: { select: { id: true, name: true } },
    providerAccount: {
      include: { individualProfile: true, business: true },
    },
    dispatchOffers: {
      select: { id: true, providerAccountId: true, status: true },
    },
  } satisfies Prisma.BookingInclude;
}

router.post('/', requireAuth, async (request, response, next) => {
  try {
    const input = createBookingSchema.parse(request.body);
    const customerId = request.authUser!.id;
    const idempotencyKey = request.get('Idempotency-Key');
    await assertAddressOwnership(customerId, input.addressId);

    if (idempotencyKey) {
      const existing = await prisma.booking.findUnique({
        where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
        include: bookingInclude(),
      });
      if (existing) {
        response.status(200).json({ data: existing });
        return;
      }
    }

    const end = input.scheduledEndAt ?? new Date(input.scheduledStartAt);
    const serviceId = input.serviceId;
    let categoryId = input.categoryId;
    let providerAccountId = input.providerAccountId;
    let agreedAmount: Prisma.Decimal | undefined;
    let candidateServices: Array<{
      providerAccountId: string;
      id: string;
      basePrice: Prisma.Decimal | null;
    }> = [];

    if (serviceId) {
      const service = await prisma.service.findFirst({
        where: {
          id: serviceId,
          isActive: true,
          providerAccount: {
            verificationStatus: 'APPROVED',
            listingStatus: 'ACTIVE',
            ...(providerAccountId ? { id: providerAccountId } : {}),
          },
        },
        include: { providerAccount: true },
      });
      if (!service) throw new AuthError('Service is not bookable', 409);
      providerAccountId = service.providerAccountId;
      categoryId = service.categoryId;
      agreedAmount = service.basePrice ?? undefined;
      const duration = service.estimatedDurationMinutes ?? 60;
      if (!input.scheduledEndAt) {
        end.setTime(input.scheduledStartAt.getTime() + duration * 60_000);
      }
    } else if (providerAccountId) {
      throw new AuthError('A service is required for provider selection', 400);
    } else if (categoryId) {
      candidateServices = await prisma.service.findMany({
        where: {
          categoryId,
          isActive: true,
          providerAccount: {
            verificationStatus: 'APPROVED',
            listingStatus: 'ACTIVE',
          },
        },
        select: { id: true, providerAccountId: true, basePrice: true },
        distinct: ['providerAccountId'],
      });
      if (candidateServices.length === 0) {
        throw new AuthError('No eligible providers found', 409);
      }
    }

    if (providerAccountId && serviceId) {
      await assertAvailability(
        providerAccountId,
        serviceId,
        input.scheduledStartAt,
        end,
      );
    }

    const booking = await prisma.$transaction(
      async (transaction) => {
        const created = await transaction.booking.create({
          data: {
            bookingNumber: bookingNumber(),
            customerId,
            providerAccountId,
            serviceId,
            serviceCategoryId: categoryId,
            addressId: input.addressId,
            idempotencyKey,
            bookingMethod: 'INSTANT',
            scheduledStartAt: input.scheduledStartAt,
            scheduledEndAt: end,
            expiresAt: new Date(Date.now() + BOOKING_RESPONSE_WINDOW_MS),
            customerNotes: input.customerNotes,
            agreedAmount,
            currency: 'NPR',
            status: 'PENDING',
          },
        });

        if (providerAccountId && serviceId) {
          await transaction.bookingDispatchOffer.create({
            data: {
              bookingId: created.id,
              providerAccountId,
              serviceId,
            },
          });
        } else {
          await transaction.bookingDispatchOffer.createMany({
            data: candidateServices.map((candidate) => ({
              bookingId: created.id,
              providerAccountId: candidate.providerAccountId,
              serviceId: candidate.id,
            })),
          });
        }

        await transaction.bookingStatusHistory.create({
          data: { bookingId: created.id, to: 'PENDING', changedBy: customerId },
        });
        const event = await transaction.outboxEvent.create({
          data: {
            aggregateType: 'BOOKING',
            aggregateId: created.id,
            eventType: 'BOOKING_CREATED',
            payload: { bookingId: created.id },
            actorUserId: customerId,
          },
        });
        await createInAppNotification(transaction, {
          eventId: event.id,
          userId: customerId,
          bookingId: created.id,
          eventType: 'BOOKING_CREATED',
          payload: { bookingId: created.id },
        });
        return created;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    const result = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
      include: bookingInclude(),
    });
    response.status(201).json({ data: result });
  } catch (error) {
    next(error);
  }
});

router.get('/me', requireAuth, async (request, response, next) => {
  try {
    const bookings = await prisma.booking.findMany({
      where: {
        OR: [
          { customerId: request.authUser!.id },
          {
            providerAccount: {
              OR: [
                { individualProfile: { userId: request.authUser!.id } },
                {
                  business: {
                    memberships: {
                      some: { userId: request.authUser!.id, status: 'ACTIVE' },
                    },
                  },
                },
              ],
            },
          },
        ],
      },
      include: bookingInclude(),
      orderBy: { createdAt: 'desc' },
    });
    response.json({ data: bookings });
  } catch (error) {
    next(error);
  }
});

router.get('/:bookingId', requireAuth, async (request, response, next) => {
  try {
    const bookingId = uuid.parse(request.params.bookingId);
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: bookingInclude(),
    });
    if (!booking) throw new AuthError('Booking not found', 404);
    const isCustomer = booking.customerId === request.authUser!.id;
    const isProvider = booking.providerAccountId
      ? await providerCanAct(booking.providerAccountId, request.authUser!.id)
          .then(() => true)
          .catch(() => false)
      : false;
    if (!isCustomer && !isProvider) {
      throw new AuthError('Booking access denied', 403);
    }
    response.json({ data: booking });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/:bookingId/accept',
  requireAuth,
  async (request, response, next) => {
    try {
      const bookingId = uuid.parse(request.params.bookingId);
      const providerId = request.authUser!.id;
      const offer = await prisma.bookingDispatchOffer.findFirst({
        where: {
          bookingId,
          status: 'OFFERED',
          providerAccount: {
            OR: [
              { individualProfile: { userId: providerId } },
              {
                business: {
                  memberships: {
                    some: { userId: providerId, status: 'ACTIVE' },
                  },
                },
              },
            ],
          },
        },
        include: { service: true, booking: true },
      });
      if (!offer) throw new AuthError('Booking offer not found', 404);
      assertBookingStatus(offer.booking, ['PENDING']);
      if (!offer.booking.expiresAt || offer.booking.expiresAt <= new Date()) {
        await prisma.booking.update({
          where: { id: bookingId },
          data: { status: 'EXPIRED' },
        });
        throw new AuthError('Booking offer has expired', 409);
      }
      const start = offer.booking.scheduledStartAt;
      const end = offer.booking.scheduledEndAt;
      if (!start || !end)
        throw new AuthError('Booking schedule is incomplete', 409);
      await assertAvailability(
        offer.providerAccountId,
        offer.serviceId,
        start,
        end,
        bookingId,
      );

      await prisma.$transaction(
        async (transaction) => {
          const updated = await transaction.booking.updateMany({
            where: {
              id: bookingId,
              status: 'PENDING',
              OR: [
                { providerAccountId: null },
                { providerAccountId: offer.providerAccountId },
              ],
            },
            data: {
              providerAccountId: offer.providerAccountId,
              serviceId: offer.serviceId,
              agreedAmount: offer.service.basePrice,
              status: 'CONFIRMED',
              confirmedAt: new Date(),
            },
          });
          if (updated.count !== 1) {
            throw new AuthError('Booking was already accepted', 409);
          }
          await transaction.bookingDispatchOffer.update({
            where: { id: offer.id },
            data: { status: 'ACCEPTED', respondedAt: new Date() },
          });
          await transaction.bookingDispatchOffer.updateMany({
            where: { bookingId, id: { not: offer.id }, status: 'OFFERED' },
            data: { status: 'REJECTED', respondedAt: new Date() },
          });
          await transaction.bookingStatusHistory.create({
            data: {
              bookingId,
              from: 'PENDING',
              to: 'CONFIRMED',
              changedBy: providerId,
            },
          });
          const event = await transaction.outboxEvent.create({
            data: {
              aggregateType: 'BOOKING',
              aggregateId: bookingId,
              eventType: 'BOOKING_ACCEPTED',
              payload: {
                bookingId,
                providerAccountId: offer.providerAccountId,
              },
              actorUserId: providerId,
            },
          });
          await createInAppNotification(transaction, {
            eventId: event.id,
            userId: booking.customerId,
            bookingId,
            eventType: 'BOOKING_ACCEPTED',
            payload: {
              bookingId,
              providerAccountId: offer.providerAccountId,
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

      const booking = await prisma.booking.findUniqueOrThrow({
        where: { id: bookingId },
        include: bookingInclude(),
      });
      response.json({ data: booking });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/:bookingId/reject',
  requireAuth,
  async (request, response, next) => {
    try {
      const bookingId = uuid.parse(request.params.bookingId);
      const userId = request.authUser!.id;
      const offer = await prisma.bookingDispatchOffer.findFirst({
        where: {
          bookingId,
          status: 'OFFERED',
          providerAccount: {
            OR: [
              { individualProfile: { userId } },
              {
                business: {
                  memberships: { some: { userId, status: 'ACTIVE' } },
                },
              },
            ],
          },
        },
      });
      if (!offer) throw new AuthError('Booking offer not found', 404);
      await prisma.bookingDispatchOffer.update({
        where: { id: offer.id },
        data: { status: 'REJECTED', respondedAt: new Date() },
      });
      const remaining = await prisma.bookingDispatchOffer.count({
        where: { bookingId, status: 'OFFERED' },
      });
      if (remaining === 0) {
        await prisma.booking.update({
          where: { id: bookingId, status: 'PENDING' },
          data: { status: 'EXPIRED' },
        });
        await prisma.bookingStatusHistory.create({
          data: {
            bookingId,
            from: 'PENDING',
            to: 'EXPIRED',
            reason: 'All provider offers rejected',
            changedBy: userId,
          },
        });
      }
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/:bookingId/cancel',
  requireAuth,
  async (request, response, next) => {
    try {
      const bookingId = uuid.parse(request.params.bookingId);
      const booking = await prisma.booking.findUnique({
        where: { id: bookingId },
      });
      if (!booking || booking.customerId !== request.authUser!.id) {
        throw new AuthError('Booking not found', 404);
      }
      assertBookingStatus(booking, ['PENDING', 'CONFIRMED']);
      await prisma.$transaction([
        prisma.booking.update({
          where: { id: bookingId },
          data: { status: 'CANCELLED', cancelledAt: new Date() },
        }),
        prisma.bookingStatusHistory.create({
          data: {
            bookingId,
            from: booking.status,
            to: 'CANCELLED',
            changedBy: request.authUser!.id,
          },
        }),
      ]);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  },
);

router.get(
  '/:bookingId/history',
  requireAuth,
  async (request, response, next) => {
    try {
      const bookingId = uuid.parse(request.params.bookingId);
      const booking = await prisma.booking.findFirst({
        where: { id: bookingId, customerId: request.authUser!.id },
        select: { id: true },
      });
      if (!booking) throw new AuthError('Booking not found', 404);
      const history = await prisma.bookingStatusHistory.findMany({
        where: { bookingId },
        orderBy: { createdAt: 'asc' },
      });
      response.json({ data: history });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
