import { NotificationChannel, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';

type EventPayload = {
  bookingId?: string;
  providerAccountId?: string;
  paymentId?: string;
};

function messageForEvent(eventType: string) {
  switch (eventType) {
    case 'BOOKING_CREATED':
      return {
        type: eventType,
        title: 'Booking request created',
        body: 'Your booking request was sent to available providers.',
      };
    case 'BOOKING_ACCEPTED':
      return {
        type: eventType,
        title: 'Booking accepted',
        body: 'A provider accepted your booking request.',
      };
    case 'PAYMENT_CAPTURED':
      return {
        type: eventType,
        title: 'Payment received',
        body: 'Your payment was received successfully.',
      };
    case 'PAYMENT_FAILED':
      return {
        type: eventType,
        title: 'Payment failed',
        body: 'Your payment could not be completed.',
      };
    default:
      return null;
  }
}

export async function createInAppNotification(
  transaction: Prisma.TransactionClient,
  input: {
    eventId: string;
    userId: string;
    bookingId?: string;
    eventType: string;
    payload?: EventPayload;
  },
) {
  const message = messageForEvent(input.eventType);
  if (!message) return;
  await transaction.notification.upsert({
    where: {
      sourceEventId_userId: {
        sourceEventId: input.eventId,
        userId: input.userId,
      },
    },
    create: {
      sourceEventId: input.eventId,
      userId: input.userId,
      bookingId: input.bookingId,
      channel: NotificationChannel.IN_APP,
      status: 'PENDING',
      type: message.type,
      title: message.title,
      body: message.body,
      data: input.payload,
    },
    update: {},
  });
}

export async function publishBookingNotifications() {
  const events = await prisma.outboxEvent.findMany({
    where: {
      publishedAt: null,
      eventType: { in: ['BOOKING_CREATED', 'BOOKING_ACCEPTED'] },
    },
    include: { notifications: true },
    orderBy: { occurredAt: 'asc' },
    take: 100,
  });

  for (const event of events) {
    const payload = event.payload as EventPayload;
    const booking = payload.bookingId
      ? await prisma.booking.findUnique({
          where: { id: payload.bookingId },
          select: { customerId: true },
        })
      : null;
    if (!booking) {
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          publishedAt: new Date(),
          lastError: 'Booking no longer exists',
        },
      });
      continue;
    }
    await prisma.$transaction(async (transaction) => {
      await createInAppNotification(transaction, {
        eventId: event.id,
        userId: booking.customerId,
        bookingId: payload.bookingId,
        eventType: event.eventType,
        payload,
      });
      await transaction.outboxEvent.update({
        where: { id: event.id },
        data: { publishedAt: new Date(), attempts: { increment: 1 } },
      });
    });
  }
}
