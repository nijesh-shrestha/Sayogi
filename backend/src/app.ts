import cors from 'cors';
import cookieParser from 'cookie-parser';
import express from 'express';
import pinoHttp from 'pino-http';
import authRouter from './modules/auth/routes.js';
import { AuthError } from './modules/auth/errors.js';
import providerRouter, {
  businessRouter,
  categoryRouter,
} from './modules/providers/routes.js';
import bookingRouter from './modules/bookings/routes.js';
import paymentRouter from './modules/payments/routes.js';
import notificationRouter from './modules/notifications/routes.js';
import adminRouter from './modules/admin/routes.js';
import { prisma } from './lib/prisma.js';
import customerRouter from './modules/customers/routes.js';

export function createApp() {
  const app = express();

  const allowedOrigin = process.env.FRONTEND_ORIGIN ?? 'http://localhost:3000';
  app.use(
    cors({
      origin: allowedOrigin,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );
  app.use((_request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    response.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  app.use(
    express.json({
      verify: (request, _response, buffer) => {
        (request as express.Request & { rawBody?: string }).rawBody =
          buffer.toString('utf8');
      },
    }),
  );
  app.use(cookieParser());
  app.use(pinoHttp());

  app.get('/api/v1/health', (_request, response) => {
    response.status(200).json({ status: 'ok' });
  });
  app.get('/api/v1/ready', async (_request, response) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      response.status(200).json({ status: 'ready' });
    } catch {
      response.status(503).json({ status: 'not_ready' });
    }
  });
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/providers', providerRouter);
  app.use('/api/v1/businesses', businessRouter);
  app.use('/api/v1/service-categories', categoryRouter);
  app.use('/api/v1/bookings', bookingRouter);
  app.use('/api/v1/payments', paymentRouter);
  app.use('/api/v1/notifications', notificationRouter);
  app.use('/api/v1/admin', adminRouter);
  app.use('/api/v1/customers', customerRouter);

  app.use(
    (
      error: unknown,
      _request: express.Request,
      response: express.Response,
      next: express.NextFunction,
    ) => {
      void next;
      console.error(error);
      if (error instanceof AuthError) {
        response.status(error.statusCode).json({ error: error.message });
        return;
      }
      if (error instanceof Error && error.name === 'ZodError') {
        response.status(400).json({ error: 'Invalid request' });
        return;
      }
      response.status(500).json({ error: 'Internal server error' });
    },
  );

  return app;
}
