import type { NextFunction, Request, Response } from 'express';
import IORedis, { type Redis } from 'ioredis';

type RateLimitOptions = {
  name: string;
  limit: number;
  windowSeconds: number;
  key: (request: Request) => string;
};

let connection: Redis | undefined;

function getConnection(): Redis {
  connection ??= new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: 1,
    lazyConnect: true,
  });
  return connection;
}

const incrementScript = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return { count, redis.call('TTL', KEYS[1]) }
`;

export function rateLimit(options: RateLimitOptions) {
  return async (
    request: Request,
    response: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const redis = getConnection();
      if (redis.status === 'wait') await redis.connect();
      const key = `kaamsathi:rate-limit:${options.name}:${options.key(request)}`;
      const result = (await redis.eval(
        incrementScript,
        1,
        key,
        options.windowSeconds,
      )) as [number, number];
      const count = Number(result[0]);
      const remaining = Math.max(options.limit - count, 0);
      const retryAfter = Number(result[1]);
      response.setHeader('X-RateLimit-Limit', options.limit);
      response.setHeader('X-RateLimit-Remaining', remaining);
      response.setHeader('X-RateLimit-Reset', Math.max(retryAfter, 0));
      if (count > options.limit) {
        response.setHeader('Retry-After', Math.max(retryAfter, 1));
        response.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Please try again later.',
            requestId: response.locals.requestId as string | undefined,
          },
        });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

export async function closeRateLimitConnection() {
  if (connection) {
    await connection.quit();
    connection = undefined;
  }
}
