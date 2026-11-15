import type { Response } from 'express';

export function sendApiError(
  response: Response,
  statusCode: number,
  code: string,
  message: string,
) {
  response.status(statusCode).json({
    error: {
      code,
      message,
      requestId: response.locals.requestId as string | undefined,
    },
  });
}
