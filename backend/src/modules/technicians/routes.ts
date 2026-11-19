import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';

const router = Router();
const uuid = z.string().uuid();

const assignTechnicianSchema = z.object({
  technicianUserId: z.string().uuid(),
  notes: z.string().trim().max(1000).optional(),
});

const updateAssignmentSchema = z.object({
  status: z.enum(['ACCEPTED', 'DECLINED', 'IN_PROGRESS', 'COMPLETED']),
  notes: z.string().trim().max(1000).optional(),
});

// Check if user has business management permissions
async function canManageBusinessAssignments(
  userId: string,
  providerAccountId: string,
): Promise<boolean> {
  const providerAccount = await prisma.providerAccount.findFirst({
    where: {
      id: providerAccountId,
      business: {
        memberships: {
          some: {
            userId,
            status: 'ACTIVE',
            role: { in: ['OWNER', 'MANAGER', 'DISPATCHER'] },
          },
        },
      },
    },
  });
  return !!providerAccount;
}

// Check if user is the assigned technician
async function isAssignedTechnician(
  userId: string,
  assignmentId: string,
): Promise<boolean> {
  const assignment = await prisma.bookingAssignment.findFirst({
    where: {
      id: assignmentId,
      technicianUserId: userId,
    },
  });
  return !!assignment;
}

// Assign technician to a booking
router.post(
  '/bookings/:bookingId/assignments',
  requireAuth,
  async (request, response, next) => {
    try {
      const bookingId = uuid.parse(request.params.bookingId);
      const input = assignTechnicianSchema.parse(request.body);

      const booking = await prisma.booking.findUnique({
        where: { id: bookingId },
        include: { providerAccount: true },
      });

      if (!booking || !booking.providerAccountId) {
        throw new AuthError('Booking not found', 404);
      }

      // Only business owners/admins can assign technicians
      const canManage = await canManageBusinessAssignments(
        request.authUser!.id,
        booking.providerAccountId,
      );
      if (!canManage) {
        throw new AuthError('Not authorized to assign technicians', 403);
      }

      // Verify technician belongs to the business
      const technician = await prisma.technicianProfile.findFirst({
        where: {
          membership: {
            userId: input.technicianUserId,
            businessId: booking.providerAccount?.businessId ?? undefined,
            status: 'ACTIVE',
          },
          isActive: true,
        },
      });

      if (!technician) {
        throw new AuthError('Technician not found in this business', 404);
      }

      // Create assignment
      const assignment = await prisma.bookingAssignment.create({
        data: {
          bookingId,
          providerAccountId: booking.providerAccountId,
          technicianUserId: input.technicianUserId,
          assignedBy: request.authUser!.id,
          notes: input.notes,
          status: 'ASSIGNED',
        },
        include: {
          assignedUser: {
            select: { id: true, fullName: true, phone: true },
          },
          assigner: {
            select: { id: true, fullName: true },
          },
        },
      });

      response.status(201).json({ data: assignment });
    } catch (error) {
      next(error);
    }
  },
);

// Get assignments for a booking
router.get(
  '/bookings/:bookingId/assignments',
  requireAuth,
  async (request, response, next) => {
    try {
      const bookingId = uuid.parse(request.params.bookingId);

      const booking = await prisma.booking.findUnique({
        where: { id: bookingId },
      });

      if (!booking) {
        throw new AuthError('Booking not found', 404);
      }

      // Only customer, assigned technicians, or business managers can view
      const isCustomer = booking.customerId === request.authUser!.id;
      const canManage = booking.providerAccountId
        ? await canManageBusinessAssignments(
            request.authUser!.id,
            booking.providerAccountId,
          )
        : false;

      const assignments = await prisma.bookingAssignment.findMany({
        where: { bookingId },
        include: {
          assignedUser: {
            select: { id: true, fullName: true },
          },
          assigner: {
            select: { id: true, fullName: true },
          },
        },
        orderBy: { assignedAt: 'desc' },
      });

      // Technicians can only see their own assignments
      const filteredAssignments = assignments.filter((assignment) => {
        const isTechnician = assignment.technicianUserId === request.authUser!.id;
        return isCustomer || canManage || isTechnician;
      });

      response.json({ data: filteredAssignments });
    } catch (error) {
      next(error);
    }
  },
);

// Update assignment status (for technicians)
router.patch(
  '/assignments/:assignmentId',
  requireAuth,
  async (request, response, next) => {
    try {
      const assignmentId = uuid.parse(request.params.assignmentId);
      const input = updateAssignmentSchema.parse(request.body);

      const assignment = await prisma.bookingAssignment.findUnique({
        where: { id: assignmentId },
      });

      if (!assignment) {
        throw new AuthError('Assignment not found', 404);
      }

      // Technician can update their own assignment
      const isTechnician = await isAssignedTechnician(
        request.authUser!.id,
        assignmentId,
      );

      // Business managers can also update
      const canManage = await canManageBusinessAssignments(
        request.authUser!.id,
        assignment.providerAccountId,
      );

      if (!isTechnician && !canManage) {
        throw new AuthError('Not authorized to update this assignment', 403);
      }

      // Validate status transitions
      if (assignment.status === 'COMPLETED') {
        throw new AuthError('Cannot modify completed assignment', 409);
      }

      const updated = await prisma.bookingAssignment.update({
        where: { id: assignmentId },
        data: {
          status: input.status,
          notes: input.notes,
          completedAt: input.status === 'COMPLETED' ? new Date() : undefined,
        },
        include: {
          assignedUser: {
            select: { id: true, fullName: true },
          },
        },
      });

      response.json({ data: updated });
    } catch (error) {
      next(error);
    }
  },
);

// Reassign technician (business managers only)
router.put(
  '/assignments/:assignmentId/reassign',
  requireAuth,
  async (request, response, next) => {
    try {
      const assignmentId = uuid.parse(request.params.assignmentId);
      const input = assignTechnicianSchema.parse(request.body);

      const assignment = await prisma.bookingAssignment.findUnique({
        where: { id: assignmentId },
        include: {
      booking: {
        include: { providerAccount: true },
      },
    },
      });

      if (!assignment) {
        throw new AuthError('Assignment not found', 404);
      }

      const canManage = await canManageBusinessAssignments(
        request.authUser!.id,
        assignment.providerAccountId,
      );
      if (!canManage) {
        throw new AuthError('Not authorized to reassign technicians', 403);
      }

      if (assignment.status === 'COMPLETED') {
        throw new AuthError('Cannot reassign completed assignment', 409);
      }

      // Verify new technician belongs to the business
      const technician = await prisma.technicianProfile.findFirst({
        where: {
          membership: {
            userId: input.technicianUserId,
            businessId: assignment.booking.providerAccount?.businessId ?? undefined,
            status: 'ACTIVE',
          },
          isActive: true,
        },
      });

      if (!technician) {
        throw new AuthError('Technician not found in this business', 404);
      }

      const updated = await prisma.bookingAssignment.update({
        where: { id: assignmentId },
        data: {
          technicianUserId: input.technicianUserId,
          assignedBy: request.authUser!.id,
          notes: input.notes,
          assignedAt: new Date(),
        },
        include: {
          assignedUser: {
            select: { id: true, fullName: true },
          },
          assigner: {
            select: { id: true, fullName: true },
          },
        },
      });

      response.json({ data: updated });
    } catch (error) {
      next(error);
    }
  },
);

// Get technician's assigned bookings
router.get(
  '/technicians/me/assignments',
  requireAuth,
  async (request, response, next) => {
    try {
      const assignments = await prisma.bookingAssignment.findMany({
        where: {
          technicianUserId: request.authUser!.id,
          status: { in: ['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS'] },
        },
        include: {
          booking: {
            include: {
              customer: {
                select: { id: true, fullName: true, phone: true },
              },
              service: true,
              address: true,
            },
          },
          assigner: {
            select: { id: true, fullName: true },
          },
        },
        orderBy: { assignedAt: 'desc' },
      });

      response.json({ data: assignments });
    } catch (error) {
      next(error);
    }
  },
);

// Get business technicians list
router.get(
  '/businesses/:businessId/technicians',
  requireAuth,
  async (request, response, next) => {
    try {
      const businessId = uuid.parse(request.params.businessId);

      // Verify user has access to this business
      const membership = await prisma.businessMembership.findFirst({
        where: {
          businessId,
          userId: request.authUser!.id,
          status: 'ACTIVE',
        },
      });

      if (!membership) {
        throw new AuthError('Not authorized to view business technicians', 403);
      }

      const technicians = await prisma.technicianProfile.findMany({
        where: {
          membership: {
            businessId,
            status: 'ACTIVE',
          },
          isActive: true,
        },
        include: {
          membership: {
            include: {
              user: {
                select: {
                  id: true,
                  fullName: true,
                  phone: true,
                },
              },
            },
          },
        },
      });

      response.json({ data: technicians });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
