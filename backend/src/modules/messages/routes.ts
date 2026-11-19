import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';

const router = Router();
const uuid = z.string().uuid();

const createMessageSchema = z.object({
  content: z.string().trim().min(1).max(5000),
  attachmentIds: z.array(z.string()).optional(),
});

const createConversationSchema = z.object({
  bookingId: z.string().uuid().optional(),
  providerAccountId: z.string().uuid(),
  initialMessage: z.string().trim().min(1).max(5000),
});

// Check if user can access a conversation
async function canAccessConversation(
  userId: string,
  conversationId: string,
): Promise<{ canAccess: boolean; conversation: any }> {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      providerAccount: {
        include: {
          individualProfile: true,
          business: {
            include: {
              memberships: {
                where: { userId, status: 'ACTIVE' },
              },
            },
          },
        },
      },
    },
  });

  if (!conversation) {
    return { canAccess: false, conversation: null };
  }

  // Customer can access their own conversations
  if (conversation.customerId === userId) {
    return { canAccess: true, conversation };
  }

  // Individual provider can access
  if (conversation.providerAccount.individualProfile?.userId === userId) {
    return { canAccess: true, conversation };
  }

  // Business member can access
  if (
    conversation.providerAccount.business?.memberships &&
    conversation.providerAccount.business.memberships.length > 0
  ) {
    return { canAccess: true, conversation };
  }

  return { canAccess: false, conversation: null };
}

// Create or get conversation
router.post('/conversations', requireAuth, async (request, response, next) => {
  try {
    const input = createConversationSchema.parse(request.body);

    // Verify user is the customer
    let booking = null;
    if (input.bookingId) {
      booking = await prisma.booking.findUnique({
        where: { id: input.bookingId },
      });

      if (!booking || booking.customerId !== request.authUser!.id) {
        throw new AuthError('Booking not found or unauthorized', 404);
      }

      if (booking.providerAccountId !== input.providerAccountId) {
        throw new AuthError('Provider account mismatch', 400);
      }

      // Check if conversation already exists for this booking
      const existingConversation = await prisma.conversation.findUnique({
        where: { bookingId: input.bookingId },
        include: {
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });

      if (existingConversation) {
        return response.json({ data: existingConversation });
      }
    }

    // Verify provider account exists
    const providerAccount = await prisma.providerAccount.findUnique({
      where: { id: input.providerAccountId },
    });

    if (!providerAccount) {
      throw new AuthError('Provider not found', 404);
    }

    // Create conversation with initial message
    const conversation = await prisma.conversation.create({
      data: {
        customerId: request.authUser!.id,
        providerAccountId: input.providerAccountId,
        bookingId: input.bookingId,
        lastMessageAt: new Date(),
        messages: {
          create: {
            senderId: request.authUser!.id,
            content: input.initialMessage,
            status: 'SENT',
          },
        },
      },
      include: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        customer: {
          select: { id: true, fullName: true },
        },
        providerAccount: {
          select: { id: true },
        },
      },
    });

    response.status(201).json({ data: conversation });
  } catch (error) {
    next(error);
  }
});

// List user's conversations
router.get('/conversations', requireAuth, async (request, response, next) => {
  try {
    const userId = request.authUser!.id;

    // Get conversations where user is customer
    const customerConversations = await prisma.conversation.findMany({
      where: { customerId: userId },
      include: {
        providerAccount: {
          select: {
            id: true,
            individualProfile: {
              select: {
                user: {
                  select: { fullName: true },
                },
              },
            },
            business: {
              select: { name: true },
            },
          },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        _count: {
          select: {
            messages: {
              where: {
                senderId: { not: userId },
                readAt: null,
              },
            },
          },
        },
      },
      orderBy: { lastMessageAt: 'desc' },
    });

    // Get conversations where user is provider (individual or business member)
    const providerConversations = await prisma.conversation.findMany({
      where: {
        providerAccount: {
          OR: [
            { individualProfile: { userId } },
            {
              business: {
                memberships: {
                  some: { userId, status: 'ACTIVE' },
                },
              },
            },
          ],
        },
      },
      include: {
        customer: {
          select: { id: true, fullName: true },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        _count: {
          select: {
            messages: {
              where: {
                senderId: { not: userId },
                readAt: null,
              },
            },
          },
        },
      },
      orderBy: { lastMessageAt: 'desc' },
    });

    const allConversations = [...customerConversations, ...providerConversations];

    response.json({ data: allConversations });
  } catch (error) {
    next(error);
  }
});

// Get conversation details
router.get(
  '/conversations/:conversationId',
  requireAuth,
  async (request, response, next) => {
    try {
      const conversationId = uuid.parse(request.params.conversationId);

      const { canAccess, conversation } = await canAccessConversation(
        request.authUser!.id,
        conversationId,
      );

      if (!canAccess || !conversation) {
        throw new AuthError('Conversation not found', 404);
      }

      response.json({ data: conversation });
    } catch (error) {
      next(error);
    }
  },
);

// Send message in conversation
router.post(
  '/conversations/:conversationId/messages',
  requireAuth,
  async (request, response, next) => {
    try {
      const conversationId = uuid.parse(request.params.conversationId);
      const input = createMessageSchema.parse(request.body);

      const { canAccess } = await canAccessConversation(
        request.authUser!.id,
        conversationId,
      );

      if (!canAccess) {
        throw new AuthError('Conversation not found', 404);
      }

      const message = await prisma.message.create({
        data: {
          conversationId,
          senderId: request.authUser!.id,
          content: input.content,
          attachmentIds: input.attachmentIds || [],
          status: 'SENT',
        },
        include: {
          sender: {
            select: { id: true, fullName: true },
          },
        },
      });

      // Update conversation lastMessageAt
      await prisma.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: new Date() },
      });

      response.status(201).json({ data: message });
    } catch (error) {
      next(error);
    }
  },
);

// Get messages in conversation
router.get(
  '/conversations/:conversationId/messages',
  requireAuth,
  async (request, response, next) => {
    try {
      const conversationId = uuid.parse(request.params.conversationId);
      const limit = Math.min(parseInt(request.query.limit as string) || 50, 100);
      const before = request.query.before as string | undefined;

      const { canAccess } = await canAccessConversation(
        request.authUser!.id,
        conversationId,
      );

      if (!canAccess) {
        throw new AuthError('Conversation not found', 404);
      }

      const messages = await prisma.message.findMany({
        where: {
          conversationId,
          ...(before && { createdAt: { lt: new Date(before) } }),
        },
        include: {
          sender: {
            select: { id: true, fullName: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });

      response.json({ data: messages });
    } catch (error) {
      next(error);
    }
  },
);

// Mark messages as read
router.post(
  '/conversations/:conversationId/mark-read',
  requireAuth,
  async (request, response, next) => {
    try {
      const conversationId = uuid.parse(request.params.conversationId);

      const { canAccess } = await canAccessConversation(
        request.authUser!.id,
        conversationId,
      );

      if (!canAccess) {
        throw new AuthError('Conversation not found', 404);
      }

      // Mark all unread messages as read
      await prisma.message.updateMany({
        where: {
          conversationId,
          senderId: { not: request.authUser!.id },
          readAt: null,
        },
        data: {
          readAt: new Date(),
          status: 'READ',
        },
      });

      response.json({ success: true });
    } catch (error) {
      next(error);
    }
  },
);

// Archive conversation
router.post(
  '/conversations/:conversationId/archive',
  requireAuth,
  async (request, response, next) => {
    try {
      const conversationId = uuid.parse(request.params.conversationId);

      const { canAccess, conversation } = await canAccessConversation(
        request.authUser!.id,
        conversationId,
      );

      if (!canAccess || !conversation) {
        throw new AuthError('Conversation not found', 404);
      }

      const updated = await prisma.conversation.update({
        where: { id: conversationId },
        data: { status: 'ARCHIVED' },
      });

      response.json({ data: updated });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
