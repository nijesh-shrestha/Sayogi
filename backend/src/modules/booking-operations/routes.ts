import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';

const router = Router();
const uuid = z.string().uuid();
const notesSchema = z.object({ notes: z.string().trim().max(2000).optional() });

async function businessProvider(businessId: string) {
  const provider = await prisma.providerAccount.findFirst({
    where: { businessId, providerType: 'BUSINESS' },
  });
  if (!provider) throw new AuthError('Business provider not found', 404);
  return provider;
}

async function activeMembership(businessId: string, userId: string) {
  const membership = await prisma.businessMembership.findFirst({
    where: { businessId, userId, status: 'ACTIVE' },
  });
  if (!membership) throw new AuthError('Business access denied', 403);
  return membership;
}

async function managerMembership(businessId: string, userId: string) {
  const membership = await activeMembership(businessId, userId);
  if (!['OWNER', 'MANAGER'].includes(membership.role)) {
    throw new AuthError('Manager permission required', 403);
  }
  return membership;
}

router.get('/businesses/:businessId/bookings', requireAuth, async (request, response, next) => {
  try {
    const businessId = uuid.parse(request.params.businessId);
    await activeMembership(businessId, request.authUser!.id);
    const provider = await businessProvider(businessId);
    const bookings = await prisma.booking.findMany({
      where: { providerAccountId: provider.id },
      include: {
        service: { select: { id: true, name: true } },
        assignments: {
          include: {
            assignedUser: { select: { id: true, fullName: true } },
          },
          orderBy: { assignedAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    response.json({ data: bookings });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/businesses/:businessId/bookings/:bookingId/assignments',
  requireAuth,
  async (request, response, next) => {
    try {
      const businessId = uuid.parse(request.params.businessId);
      const bookingId = uuid.parse(request.params.bookingId);
      const input = z
        .object({ businessMembershipId: uuid, notes: z.string().trim().max(2000).optional() })
        .parse(request.body);
      await managerMembership(businessId, request.authUser!.id);
      const provider = await businessProvider(businessId);
      const booking = await prisma.booking.findFirst({
        where: {
          id: bookingId,
          providerAccountId: provider.id,
          status: { in: ['CONFIRMED', 'TECHNICIAN_ASSIGNED'] },
        },
      });
      if (!booking) throw new AuthError('Eligible booking not found', 404);
      const technician = await prisma.businessMembership.findFirst({
        where: {
          id: input.businessMembershipId,
          businessId,
          status: 'ACTIVE',
          technician: { is: { isActive: true } },
        },
        include: { technician: true },
      });
      if (!technician) throw new AuthError('Eligible technician not found', 409);
      const existing = await prisma.bookingAssignment.findFirst({
        where: {
          bookingId,
          status: { in: ['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS'] },
        },
      });
      if (existing) throw new AuthError('Booking already has an active assignment', 409);
      const start = booking.scheduledStartAt;
      const end = booking.scheduledEndAt;
      if (!start || !end) throw new AuthError('Booking schedule is incomplete', 409);
      const assignment = await prisma.$transaction(async (transaction) => {
        const conflict = await transaction.bookingAssignment.findFirst({
          where: {
            technicianUserId: technician.userId,
            status: { in: ['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS'] },
            booking: {
              scheduledStartAt: { lt: end },
              scheduledEndAt: { gt: start },
            },
          },
        });
        if (conflict) throw new AuthError('Technician has a conflicting assignment', 409);
        const created = await transaction.bookingAssignment.create({
          data: {
            bookingId,
            providerAccountId: provider.id,
            technicianUserId: technician.userId,
            assignedBy: request.authUser!.id,
            notes: input.notes,
          },
          include: { assignedUser: { select: { id: true, fullName: true } } },
        });
        await transaction.booking.update({
          where: { id: bookingId, status: 'CONFIRMED' },
          data: { status: 'TECHNICIAN_ASSIGNED' },
        });
        if (booking.status === 'CONFIRMED') {
          await transaction.bookingStatusHistory.create({
            data: {
              bookingId,
              from: 'CONFIRMED',
              to: 'TECHNICIAN_ASSIGNED',
              changedBy: request.authUser!.id,
            },
          });
        }
        return created;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      response.status(201).json({ data: assignment });
    } catch (error) {
      next(error);
    }
  },
);

router.get(
  '/businesses/:businessId/bookings/:bookingId/assignments',
  requireAuth,
  async (request, response, next) => {
    try {
      const businessId = uuid.parse(request.params.businessId);
      const bookingId = uuid.parse(request.params.bookingId);
      await activeMembership(businessId, request.authUser!.id);
      const provider = await businessProvider(businessId);
      const assignments = await prisma.bookingAssignment.findMany({
        where: { bookingId, providerAccountId: provider.id },
        include: { assignedUser: { select: { id: true, fullName: true } } },
        orderBy: { assignedAt: 'asc' },
      });
      response.json({ data: assignments });
    } catch (error) {
      next(error);
    }
  },
);

async function ownAssignment(assignmentId: string, userId: string) {
  const assignment = await prisma.bookingAssignment.findUnique({
    where: { id: assignmentId },
    include: { booking: true },
  });
  if (!assignment || assignment.technicianUserId !== userId) {
    throw new AuthError('Assignment not found', 404);
  }
  return assignment;
}

router.post('/assignments/:assignmentId/accept', requireAuth, async (request, response, next) => {
  try {
    const assignment = await ownAssignment(uuid.parse(request.params.assignmentId), request.authUser!.id);
    if (assignment.status !== 'ASSIGNED') throw new AuthError('Assignment is not actionable', 409);
    const updated = await prisma.bookingAssignment.update({
      where: { id: assignment.id },
      data: { status: 'ACCEPTED' },
    });
    response.json({ data: updated });
  } catch (error) {
    next(error);
  }
});

router.post('/assignments/:assignmentId/decline', requireAuth, async (request, response, next) => {
  try {
    const assignment = await ownAssignment(uuid.parse(request.params.assignmentId), request.authUser!.id);
    if (assignment.status !== 'ASSIGNED') throw new AuthError('Assignment is not actionable', 409);
    await prisma.bookingAssignment.update({
      where: { id: assignment.id },
      data: { status: 'DECLINED' },
    });
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

router.post('/assignments/:assignmentId/complete', requireAuth, async (request, response, next) => {
  try {
    const assignment = await ownAssignment(uuid.parse(request.params.assignmentId), request.authUser!.id);
    if (assignment.status !== 'ACCEPTED') throw new AuthError('Assignment is not ready for completion', 409);
    const input = notesSchema.parse(request.body);
    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.bookingAssignment.update({
        where: { id: assignment.id },
        data: { status: 'COMPLETED', completedAt: new Date(), notes: input.notes ?? undefined },
      });
      await transaction.booking.update({
        where: { id: assignment.bookingId, status: 'TECHNICIAN_ASSIGNED' },
        data: { status: 'COMPLETION_REQUESTED' },
      });
      await transaction.bookingStatusHistory.create({
        data: {
          bookingId: assignment.bookingId,
          from: 'TECHNICIAN_ASSIGNED',
          to: 'COMPLETION_REQUESTED',
          changedBy: request.authUser!.id,
        },
      });
      return result;
    });
    response.json({ data: updated });
  } catch (error) {
    next(error);
  }
});

export default router;
