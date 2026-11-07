import { Router } from 'express';
import { z } from 'zod';
import { OtpPurpose } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { normalizePhone } from './phone.js';
import {
  ConsoleOtpSender,
  consumeOtpChallenge,
  createOtpChallenge,
} from './otp.js';
import { createSession, revokeSession } from './session.js';
import { requireAuth } from './authorization.js';

const router = Router();
const otpSender = new ConsoleOtpSender();

const requestOtpSchema = z.object({
  phone: z.string().min(8).max(30),
});

const verifyOtpSchema = requestOtpSchema.extend({
  code: z.string().regex(/^\d{6}$/),
  fullName: z.string().trim().min(2).max(160).optional(),
});

router.post('/otp/request', async (request, response, next) => {
  try {
    const { phone } = requestOtpSchema.parse(request.body);
    await createOtpChallenge(
      prisma,
      otpSender,
      normalizePhone(phone),
      OtpPurpose.SIGN_IN,
    );
    response
      .status(202)
      .json({ message: 'If eligible, an OTP has been sent.' });
  } catch (error) {
    next(error);
  }
});

router.post('/otp/verify', async (request, response, next) => {
  try {
    const input = verifyOtpSchema.parse(request.body);
    const phone = normalizePhone(input.phone);
    await consumeOtpChallenge(prisma, phone, OtpPurpose.SIGN_IN, input.code);

    const user = await prisma.$transaction(async (transaction) => {
      const existing = await transaction.user.findUnique({ where: { phone } });
      const user =
        existing ??
        (await transaction.user.create({
          data: {
            phone,
            fullName: input.fullName ?? 'KaamSathi user',
            status: 'ACTIVE',
            phoneVerifiedAt: new Date(),
          },
        }));

      const customerRole = await transaction.role.findUnique({
        where: { code: 'CUSTOMER' },
      });
      if (!customerRole) {
        throw new Error('Required CUSTOMER role is not seeded');
      }

      await transaction.userRole.upsert({
        where: {
          userId_roleId: { userId: user.id, roleId: customerRole.id },
        },
        update: {},
        create: { userId: user.id, roleId: customerRole.id },
      });

      if (
        !existing ||
        !existing.phoneVerifiedAt ||
        existing.status !== 'ACTIVE'
      ) {
        return transaction.user.update({
          where: { id: user.id },
          data: { phoneVerifiedAt: new Date(), status: 'ACTIVE' },
        });
      }
      return user;
    });

    await createSession(prisma, user, request, response);
    response.status(200).json({
      user: { id: user.id, phone: user.phone, fullName: user.fullName },
    });
  } catch (error) {
    next(error);
  }
});

router.post('/logout', requireAuth, async (request, response, next) => {
  try {
    await revokeSession(prisma, request, response);
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

router.get('/me', requireAuth, async (request, response) => {
  const user = await prisma.user.findUnique({
    where: { id: request.authUser!.id },
    select: { id: true, phone: true, fullName: true, status: true },
  });
  response.json({ user });
});

export default router;
