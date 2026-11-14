import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { prisma } from './lib/prisma.js';
import { createInAppNotification } from './modules/notifications/service.js';
import {
  closeNotificationQueue,
  notificationQueue,
} from './modules/notifications/queue.js';

const connection = new IORedis(
  process.env.REDIS_URL ?? 'redis://localhost:6379',
  { maxRetriesPerRequest: null },
);

type EventPayload = {
  bookingId?: string;
  providerAccountId?: string;
  paymentId?: string;
};

const worker = new Worker(
  'kaamsathi-notifications',
  async (job) => {
    const eventId = job.data.eventId as string;
    const event = await prisma.outboxEvent.findUnique({
      where: { id: eventId },
    });
    if (!event || event.publishedAt) return;

    const payload = event.payload as EventPayload;
    const booking = payload.bookingId
      ? await prisma.booking.findUnique({
          where: { id: payload.bookingId },
          select: {
            customerId: true,
            dispatchOffers: {
              where: { status: { in: ['OFFERED', 'ACCEPTED'] } },
              select: {
                providerAccount: {
                  select: {
                    individualProfile: { select: { userId: true } },
                  },
                },
              },
            },
          },
        })
      : null;
    if (!booking) {
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          publishedAt: new Date(),
          attempts: { increment: 1 },
          lastError: 'Booking no longer exists',
        },
      });
      return;
    }

    const recipientIds = new Set([booking.customerId]);
    if (event.eventType === 'BOOKING_CREATED') {
      for (const offer of booking.dispatchOffers) {
        const userId = offer.providerAccount.individualProfile?.userId;
        if (userId) recipientIds.add(userId);
      }
    }

    await prisma.$transaction(async (transaction) => {
      for (const userId of recipientIds) {
        await createInAppNotification(transaction, {
          eventId: event.id,
          userId,
          bookingId: payload.bookingId,
          eventType: event.eventType,
          payload,
        });
      }
      await transaction.outboxEvent.update({
        where: { id: event.id },
        data: {
          publishedAt: new Date(),
          attempts: { increment: 1 },
          lastError: null,
        },
      });
    });
  },
  { connection, concurrency: 10 },
);

worker.on('completed', (job) => {
  console.info(`Notification job completed: ${job.id}`);
});

worker.on('failed', (job, error) => {
  console.error(`Notification job failed: ${job?.id ?? 'unknown'}`, error);
});

async function enqueuePendingEvents() {
  const events = await prisma.outboxEvent.findMany({
    where: {
      publishedAt: null,
      eventType: {
        in: [
          'BOOKING_CREATED',
          'BOOKING_ACCEPTED',
          'PAYMENT_CAPTURED',
          'PAYMENT_FAILED',
        ],
      },
    },
    select: { id: true },
    orderBy: { occurredAt: 'asc' },
    take: 100,
  });
  for (const event of events) {
    await notificationQueue.add(
      'outbox-event',
      { eventId: event.id },
      {
        jobId: `outbox:${event.id}`,
      },
    );
  }
}

const poller = setInterval(() => {
  void enqueuePendingEvents().catch((error: unknown) => {
    console.error('Notification outbox poll failed', error);
  });
}, 5000);
void enqueuePendingEvents();

async function shutdown(signal: string) {
  console.info(`Received ${signal}; stopping notification worker`);
  clearInterval(poller);
  await worker.close();
  await connection.quit();
  await closeNotificationQueue();
  await prisma.$disconnect();
  process.exit(0);
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
