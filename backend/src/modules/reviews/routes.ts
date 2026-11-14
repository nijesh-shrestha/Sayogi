import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';

const router = Router();
const uuid = z.string().uuid();
const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(5000).optional(),
});
const responseSchema = z.object({
  response: z.string().trim().min(1).max(5000),
});
const reportSchema = z.object({
  reason: z.string().trim().min(1).max(1000),
});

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
  if (!provider) throw new AuthError('Provider access denied', 403);
}

router.post('/bookings/:bookingId/reviews', requireAuth, async (request, response, next) => {
  try {
    const bookingId = uuid.parse(request.params.bookingId);
    const input = reviewSchema.parse(request.body);
    const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking || booking.customerId !== request.authUser!.id) {
      throw new AuthError('Booking not found', 404);
    }
    if (booking.status !== 'COMPLETED' || !booking.providerAccountId) {
      throw new AuthError('Only completed provider bookings can be reviewed', 409);
    }
    const review = await prisma.review.create({
      data: {
        bookingId,
        customerId: request.authUser!.id,
        providerAccountId: booking.providerAccountId,
        rating: input.rating,
        comment: input.comment,
      },
    });
    response.status(201).json({ data: review });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      next(new AuthError('A review already exists for this booking', 409));
      return;
    }
    next(error);
  }
});

router.get('/providers/:providerAccountId/reviews', async (request, response, next) => {
  try {
    const providerAccountId = uuid.parse(request.params.providerAccountId);
    const reviews = await prisma.review.findMany({
      where: { providerAccountId, status: 'PUBLISHED' },
      include: {
        customer: { select: { id: true, fullName: true } },
        response: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    const averageRating = reviews.length
      ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length
      : null;
    response.json({
      data: {
        reviews,
        averageRating,
        reviewCount: reviews.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post('/reviews/:reviewId/responses', requireAuth, async (request, response, next) => {
  try {
    const reviewId = uuid.parse(request.params.reviewId);
    const input = responseSchema.parse(request.body);
    const review = await prisma.review.findUnique({ where: { id: reviewId } });
    if (!review) throw new AuthError('Review not found', 404);
    await providerCanAct(review.providerAccountId, request.authUser!.id);
    const result = await prisma.reviewResponse.upsert({
      where: { reviewId },
      update: { response: input.response, respondedBy: request.authUser!.id },
      create: {
        reviewId,
        providerAccountId: review.providerAccountId,
        respondedBy: request.authUser!.id,
        response: input.response,
      },
    });
    response.json({ data: result });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      next(new AuthError('This review has already been reported by the user', 409));
      return;
    }
    next(error);
  }
});

router.post('/reviews/:reviewId/report', requireAuth, async (request, response, next) => {
  try {
    const reviewId = uuid.parse(request.params.reviewId);
    const input = reportSchema.parse(request.body);
    const review = await prisma.review.findUnique({ where: { id: reviewId } });
    if (!review) throw new AuthError('Review not found', 404);
    const report = await prisma.reviewReport.create({
      data: { reviewId, reporterId: request.authUser!.id, reason: input.reason },
    });
    response.status(201).json({ data: report });
  } catch (error) {
    next(error);
  }
});

export default router;
