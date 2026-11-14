import { createApp } from './app.js';
import { prisma } from './lib/prisma.js';
import { loadConfig } from './config.js';
import { closeRateLimitConnection } from './lib/rate-limit.js';

const config = loadConfig();
const port = config.BACKEND_PORT;
const app = createApp();

const server = app.listen(port, () => {
  console.log(`KaamSathi API listening on port ${port}`);
});

async function shutdown(signal: string) {
  console.log(`Received ${signal}; shutting down`);
  server.close(async () => {
    await closeRateLimitConnection();
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
