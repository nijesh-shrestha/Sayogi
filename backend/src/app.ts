import cors from 'cors';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import express from 'express';
import pinoHttp from 'pino-http';
import { ZodError } from 'zod';
import authRouter from './modules/auth/routes.js';
import { AuthError } from './modules/auth/errors.js';
import providerRouter, {
  businessRouter,
  categoryRouter,
} from './modules/providers/routes.js';
import bookingRouter from './modules/bookings/routes.js';
import bookingRequestRouter, {
  quotationRouter,
} from './modules/booking-requests/routes.js';
import bookingOperationsRouter from './modules/booking-operations/routes.js';
import paymentRouter from './modules/payments/routes.js';
import notificationRouter from './modules/notifications/routes.js';
import adminRouter from './modules/admin/routes.js';
import { prisma } from './lib/prisma.js';
import customerRouter from './modules/customers/routes.js';
import userRouter from './modules/users/routes.js';
import reviewRouter from './modules/reviews/routes.js';

export function createApp() {
  const app = express();

  app.use((request, response, next) => {
    const requestId = request.get('X-Request-Id')?.trim() || randomUUID();
    response.setHeader('X-Request-Id', requestId);
    response.locals.requestId = requestId;
    next();
  });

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
  app.use('/api/v1/booking-requests', bookingRequestRouter);
  app.use('/api/v1/quotations', quotationRouter);
  app.use('/api/v1', bookingOperationsRouter);
  app.use('/api/v1/payments', paymentRouter);
  app.use('/api/v1/notifications', notificationRouter);
  app.use('/api/v1/admin', adminRouter);
  app.use('/api/v1/customers', customerRouter);
  app.use('/api/v1/users', userRouter);
  app.use('/api/v1', reviewRouter);

  app.use(
    (
      error: unknown,
      request: express.Request,
      response: express.Response,
      next: express.NextFunction,
    ) => {
      void next;
      const requestId = response.locals.requestId as string;
      request.log?.error({ err: error, requestId }, 'request failed');
      if (error instanceof AuthError) {
        response.status(error.statusCode).json({
          error: {
            code: error.statusCode === 401 ? 'UNAUTHORIZED' : 'REQUEST_ERROR',
            message: error.message,
            requestId,
          },
        });
        return;
      }
      if (error instanceof ZodError) {
        response.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'The request contains invalid fields.',
            details: error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
            requestId,
          },
        });
        return;
      }
      response.status(500).json({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
          requestId,
        },
      });
    },
  );

  return app;
}
