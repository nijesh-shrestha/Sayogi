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
  database: typeof prisma | Prisma.TransactionClient,
  providerAccountId: string,
  serviceId: string,
  start: Date,
  end: Date,
  excludeBookingId?: string,
) {
  const dayOfWeek = start.getUTCDay();
  const rule = await database.providerAvailabilityRule.findFirst({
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

  const exception = await database.providerAvailabilityException.findFirst({
    where: {
      providerAccountId,
      startsAt: { lt: end },
      endsAt: { gt: start },
    },
  });
  if (exception) {
    throw new AuthError('Provider is unavailable at the requested time', 409);
  }

  const overlap = await database.booking.findFirst({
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
  let idempotencyKey: string | undefined;
  let customerId = '';
  try {
    const input = createBookingSchema.parse(request.body);
    customerId = request.authUser!.id;
    const rawIdempotencyKey = request.get('Idempotency-Key');
    if (rawIdempotencyKey !== undefined) {
      idempotencyKey = z.string().trim().min(1).max(200).parse(rawIdempotencyKey);
    }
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

    const booking = await prisma.$transaction(
      async (transaction) => {
        if (providerAccountId && serviceId) {
          await assertAvailability(
            transaction,
            providerAccountId,
            serviceId,
            input.scheduledStartAt,
            end,
          );
        }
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
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002' &&
      idempotencyKey
    ) {
      const existing = await prisma.booking.findUnique({
        where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
        include: bookingInclude(),
      });
      if (existing) {
        response.status(200).json({ data: existing });
        return;
      }
    }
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
        await prisma.booking.updateMany({
          where: { id: bookingId, status: 'PENDING' },
          data: { status: 'EXPIRED' },
        });
        throw new AuthError('Booking offer has expired', 409);
      }
      const start = offer.booking.scheduledStartAt;
      const end = offer.booking.scheduledEndAt;
      if (!start || !end)
        throw new AuthError('Booking schedule is incomplete', 409);
      await prisma.$transaction(
        async (transaction) => {
          await assertAvailability(
            transaction,
            offer.providerAccountId,
            offer.serviceId,
            start,
            end,
            bookingId,
          );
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
      await prisma.$transaction(
        async (transaction) => {
          const rejected = await transaction.bookingDispatchOffer.updateMany({
            where: { id: offer.id, status: 'OFFERED' },
            data: { status: 'REJECTED', respondedAt: new Date() },
          });
          if (rejected.count !== 1) {
            throw new AuthError('Booking offer was already answered', 409);
          }
          const remaining = await transaction.bookingDispatchOffer.count({
            where: { bookingId, status: 'OFFERED' },
          });
          if (remaining === 0) {
            const expired = await transaction.booking.updateMany({
              where: { id: bookingId, status: 'PENDING' },
              data: { status: 'EXPIRED' },
            });
            if (expired.count === 1) {
              await transaction.bookingStatusHistory.create({
                data: {
                  bookingId,
                  from: 'PENDING',
                  to: 'EXPIRED',
                  reason: 'All provider offers rejected',
                  changedBy: userId,
                },
              });
            }
          }
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/:bookingId/status',
  requireAuth,
  async (request, response, next) => {
    try {
      const bookingId = uuid.parse(request.params.bookingId);
      const input = z
        .object({
          status: z.enum(['IN_PROGRESS', 'COMPLETION_REQUESTED']),
        })
        .parse(request.body);
      const booking = await prisma.booking.findUnique({
        where: { id: bookingId },
        include: bookingInclude(),
      });
      if (!booking) throw new AuthError('Booking not found', 404);
      if (!booking.providerAccountId) {
        throw new AuthError('Booking has no assigned provider', 409);
      }
      await providerCanAct(booking.providerAccountId, request.authUser!.id);
      const providerAccount = await prisma.providerAccount.findUnique({
        where: { id: booking.providerAccountId },
        select: { providerType: true },
      });
      if (providerAccount?.providerType === 'BUSINESS') {
        throw new AuthError(
          'Business provider jobs must use technician assignments',
          409,
        );
      }
      const allowedTransitions: Record<string, string[]> = {
        CONFIRMED: ['IN_PROGRESS'],
        IN_PROGRESS: ['COMPLETION_REQUESTED'],
      };
      if (!allowedTransitions[booking.status]?.includes(input.status)) {
        throw new AuthError('Booking cannot move to that status', 409);
      }

      const updated = await prisma.$transaction(async (transaction) => {
        const result = await transaction.booking.updateMany({
          where: { id: bookingId, status: booking.status },
          data: { status: input.status as BookingStatus },
        });
        if (result.count !== 1) {
          throw new AuthError('Booking changed before the status update', 409);
        }
        await transaction.bookingStatusHistory.create({
          data: {
            bookingId,
            from: booking.status,
            to: input.status as BookingStatus,
            changedBy: request.authUser!.id,
          },
        });
        return transaction.booking.findUniqueOrThrow({
          where: { id: bookingId },
          include: bookingInclude(),
        });
      });
      response.json({ data: updated });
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
      assertBookingStatus(booking, ['PENDING', 'CONFIRMED', 'TECHNICIAN_ASSIGNED']);
      if (
        booking.status === 'TECHNICIAN_ASSIGNED' &&
        booking.providerAccountId &&
        booking.customerId !== request.authUser!.id
      ) {
        throw new AuthError('Booking cancellation is not authorized', 403);
      }
      await prisma.$transaction(async (transaction) => {
        const result = await transaction.booking.updateMany({
          where: { id: bookingId, status: booking.status },
          data: { status: 'CANCELLED', cancelledAt: new Date() },
        });
        if (result.count !== 1) {
          throw new AuthError('Booking changed before cancellation', 409);
        }
        await transaction.bookingStatusHistory.create({
          data: {
            bookingId,
            from: booking.status,
            to: 'CANCELLED',
            changedBy: request.authUser!.id,
          },
        });
      });
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/:bookingId/confirm-completion',
  requireAuth,
  async (request, response, next) => {
    try {
      const bookingId = uuid.parse(request.params.bookingId);
      const booking = await prisma.booking.findFirst({
        where: { id: bookingId, customerId: request.authUser!.id },
      });
      if (!booking) throw new AuthError('Booking not found', 404);
      if (booking.status !== 'COMPLETION_REQUESTED') {
        throw new AuthError('Booking is not awaiting completion confirmation', 409);
      }
      const updated = await prisma.$transaction(async (transaction) => {
        const result = await transaction.booking.updateMany({
          where: { id: bookingId, status: 'COMPLETION_REQUESTED' },
          data: { status: 'COMPLETED', completedAt: new Date() },
        });
        if (result.count !== 1) throw new AuthError('Booking was already completed', 409);
        await transaction.bookingStatusHistory.create({
          data: {
            bookingId,
            from: 'COMPLETION_REQUESTED',
            to: 'COMPLETED',
            changedBy: request.authUser!.id,
          },
        });
        return transaction.booking.findUniqueOrThrow({
          where: { id: bookingId },
          include: bookingInclude(),
        });
      });
      response.json({ data: updated });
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
      const booking = await prisma.booking.findUnique({
        where: { id: bookingId },
        select: {
          id: true,
          customerId: true,
          providerAccountId: true,
        },
      });
      if (!booking) throw new AuthError('Booking not found', 404);
      const isProvider = booking.providerAccountId
        ? await providerCanAct(booking.providerAccountId, request.authUser!.id)
            .then(() => true)
            .catch(() => false)
        : false;
      if (booking.customerId !== request.authUser!.id && !isProvider) {
        throw new AuthError('Booking access denied', 403);
      }
      const history = await prisma.bookingStatusHistory.findMany({
        where: { bookingId },
        orderBy: { createdAt: 'asc' },
      });
      const assignments = await prisma.bookingAssignment.findMany({
        where: { bookingId },
        select: {
          id: true,
          status: true,
          notes: true,
          assignedAt: true,
          completedAt: true,
          technicianUserId: true,
        },
        orderBy: { assignedAt: 'asc' },
      });
      response.json({
        data: [
          ...history.map((event) => ({ type: 'STATUS', at: event.createdAt, event })),
          ...assignments.map((event) => ({ type: 'ASSIGNMENT', at: event.assignedAt, event })),
        ].sort((a, b) => a.at.getTime() - b.at.getTime()),
      });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
