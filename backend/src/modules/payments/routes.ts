import { Router } from 'express';
import { PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';
import { getPaymentGateway } from './gateway.js';
import { createInAppNotification } from '../notifications/service.js';

const router = Router();
const uuid = z.string().uuid();
const paymentRequestSchema = z.object({
  method: z.enum(['STRIPE', 'CASH']),
});

type RawBodyRequest = Express.Request & { rawBody?: string };

function paymentInclude() {
  return {
    booking: {
      select: {
        id: true,
        bookingNumber: true,
        customerId: true,
        providerAccountId: true,
        agreedAmount: true,
        currency: true,
        status: true,
      },
    },
    transactions: { orderBy: { createdAt: 'desc' as const } },
    refunds: { orderBy: { createdAt: 'desc' as const } },
  } satisfies Prisma.PaymentInclude;
}

async function getCustomerPayment(paymentId: string, userId: string) {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, payerUserId: userId },
    include: paymentInclude(),
  });
  if (!payment) throw new AuthError('Payment not found', 404);
  return payment;
}

router.post(
  '/bookings/:bookingId/payments',
  requireAuth,
  async (request, response, next) => {
    try {
      const bookingId = uuid.parse(request.params.bookingId);
      const input = paymentRequestSchema.parse(request.body);
      const customerId = request.authUser!.id;
      const idempotencyKey = request.get('Idempotency-Key');
      const booking = await prisma.booking.findFirst({
        where: { id: bookingId, customerId },
      });
      if (!booking) throw new AuthError('Booking not found', 404);
      if (booking.status !== 'CONFIRMED') {
        throw new AuthError('Payment requires a confirmed booking', 409);
      }
      if (!booking.providerAccountId || !booking.agreedAmount) {
        throw new AuthError('Booking has no payable amount', 409);
      }
      const existing = await prisma.payment.findUnique({
        where: { bookingId },
        include: paymentInclude(),
      });
      if (existing) {
        response.status(200).json({ data: existing });
        return;
      }

      const payment = await prisma.payment.create({
        data: {
          bookingId,
          payerUserId: customerId,
          providerAccountId: booking.providerAccountId,
          amount: booking.agreedAmount,
          currency: booking.currency,
          method:
            input.method === 'STRIPE'
              ? PaymentMethod.STRIPE
              : PaymentMethod.CASH,
          status: PaymentStatus.PENDING,
        },
      });

      if (input.method === 'CASH') {
        response.status(201).json({
          data: await prisma.payment.findUniqueOrThrow({
            where: { id: payment.id },
            include: paymentInclude(),
          }),
        });
        return;
      }

      const gatewayName =
        process.env.NODE_ENV === 'production' ? 'stripe' : 'development';
      const gateway = getPaymentGateway(gatewayName);
      const initiated = await gateway.initiate({
        paymentId: payment.id,
        amount: payment.amount.toString(),
        currency: payment.currency,
      });
      const transaction = await prisma.paymentTransaction.create({
        data: {
          paymentId: payment.id,
          type: 'AUTHORIZE',
          provider: gateway.name,
          idempotencyKey,
          status: PaymentStatus.REQUIRES_ACTION,
          amount: payment.amount,
          providerReference: initiated.providerReference,
        },
      });
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.REQUIRES_ACTION },
      });
      response.status(201).json({
        data: {
          paymentId: payment.id,
          transactionId: transaction.id,
          status: PaymentStatus.REQUIRES_ACTION,
          checkoutUrl: initiated.checkoutUrl,
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

router.get('/me', requireAuth, async (request, response, next) => {
  try {
    const payments = await prisma.payment.findMany({
      where: { payerUserId: request.authUser!.id },
      include: paymentInclude(),
      orderBy: { createdAt: 'desc' },
    });

    response.json({ data: payments });
  } catch (error) {
    next(error);
  }
});

router.post('/webhooks/stripe', async (request, response, next) => {
  try {
    const signature = request.get('Stripe-Signature');
    if (!signature)
      throw new AuthError('Missing payment webhook signature', 401);
    const event = getPaymentGateway('stripe').verifyWebhook(
      (request as RawBodyRequest).rawBody ?? '',
      signature,
    );
    await prisma.$transaction(async (transaction) => {
      const payment = await transaction.payment.findUnique({
        where: { id: event.paymentId },
        include: { booking: { select: { customerId: true, id: true } } },
      });
      if (!payment) throw new AuthError('Payment not found', 404);
      const duplicate = await transaction.paymentTransaction.findUnique({
        where: { providerEventId: event.eventId },
      });
      if (duplicate) return;
      const status =
        event.status === 'CAPTURED'
          ? PaymentStatus.CAPTURED
          : event.status === 'AUTHORIZED'
            ? PaymentStatus.AUTHORIZED
            : PaymentStatus.FAILED;
      await transaction.paymentTransaction.create({
        data: {
          paymentId: payment.id,
          type: 'WEBHOOK',
          provider: 'stripe',
          providerEventId: event.eventId,
          providerReference: event.providerReference,
          status,
          amount: payment.amount,
          providerPayload: {
            eventId: event.eventId,
            paymentId: event.paymentId,
            providerReference: event.providerReference,
            status: event.status,
          },
        },
      });
      await transaction.payment.update({
        where: { id: payment.id },
        data: {
          status,
          providerReference: event.providerReference,
          paidAt: status === PaymentStatus.CAPTURED ? new Date() : undefined,
        },
      });
      const outboxEvent = await transaction.outboxEvent.create({
        data: {
          aggregateType: 'PAYMENT',
          aggregateId: payment.id,
          eventType:
            status === PaymentStatus.CAPTURED
              ? 'PAYMENT_CAPTURED'
              : status === PaymentStatus.FAILED
                ? 'PAYMENT_FAILED'
                : 'PAYMENT_AUTHORIZED',
          payload: { paymentId: payment.id, bookingId: payment.booking.id },
          actorUserId: payment.booking.customerId,
        },
      });
      await createInAppNotification(transaction, {
        eventId: outboxEvent.id,
        userId: payment.booking.customerId,
        bookingId: payment.booking.id,
        eventType: outboxEvent.eventType,
        payload: { paymentId: payment.id, bookingId: payment.booking.id },
      });
    });
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

router.get('/:paymentId', requireAuth, async (request, response, next) => {
  try {
    const payment = await getCustomerPayment(
      uuid.parse(request.params.paymentId),
      request.authUser!.id,
    );
    response.json({ data: payment });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/:paymentId/cancel',
  requireAuth,
  async (request, response, next) => {
    try {
      const payment = await getCustomerPayment(
        uuid.parse(request.params.paymentId),
        request.authUser!.id,
      );
      if (!['PENDING', 'REQUIRES_ACTION'].includes(payment.status)) {
        throw new AuthError(
          'Payment cannot be cancelled in its current state',
          409,
        );
      }
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.CANCELLED },
      });
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/:paymentId/refunds',
  requireAuth,
  async (request, response, next) => {
    try {
      const payment = await getCustomerPayment(
        uuid.parse(request.params.paymentId),
        request.authUser!.id,
      );
      if (!['CAPTURED', 'PARTIALLY_REFUNDED'].includes(payment.status)) {
        throw new AuthError('Payment is not refundable', 409);
      }
      const refunded = payment.refunds
        .filter((refund) => refund.status === 'SUCCEEDED')
        .reduce((sum, refund) => sum + Number(refund.amount), 0);
      const remaining = Number(payment.amount) - refunded;
      const amount = z
        .object({
          amount: z.number().positive().max(remaining),
          reason: z.string().trim().min(1),
        })
        .parse(request.body);
      const gateway = getPaymentGateway(
        payment.method === 'STRIPE' ? 'stripe' : 'development',
      );
      const providerRefund = await gateway.refund({
        paymentId: payment.id,
        amount: amount.amount.toFixed(2),
      });
      const refund = await prisma.refund.create({
        data: {
          paymentId: payment.id,
          amount: amount.amount,
          reason: amount.reason,
          status: 'SUCCEEDED',
          providerReference: providerRefund.providerReference,
          requestedBy: request.authUser!.id,
          processedAt: new Date(),
        },
      });
      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          status:
            amount.amount === remaining
              ? PaymentStatus.REFUNDED
              : PaymentStatus.PARTIALLY_REFUNDED,
        },
      });
      response.status(201).json({ data: refund });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
