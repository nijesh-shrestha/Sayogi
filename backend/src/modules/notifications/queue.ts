import { Queue } from 'bullmq';
import IORedis from 'ioredis';

const connection = new IORedis(
  process.env.REDIS_URL ?? 'redis://localhost:6379',
  { maxRetriesPerRequest: null },
);

export const notificationQueue = new Queue('kaamsathi-notifications', {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  },
});

export async function enqueueOutboxEvent(eventId: string) {
  await notificationQueue.add(
    'outbox-event',
    { eventId },
    { jobId: `outbox:${eventId}` },
  );
}

export async function closeNotificationQueue() {
  await notificationQueue.close();
  await connection.quit();
}
