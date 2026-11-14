import { Router } from 'express';
import { z } from 'zod';
import { AuthTokenType, OtpPurpose, SocialProvider } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { normalizePhone } from './phone.js';
import {
  ConsoleOtpSender,
  consumeOtpChallenge,
  createOtpChallenge,
} from './otp.js';
import { createSession, revokeSession } from './session.js';
import { requireAuth } from './authorization.js';
import { rateLimit } from '../../lib/rate-limit.js';
import { AuthError } from './errors.js';
import {
  consumeAuthToken,
  hashPassword,
  issueAuthToken,
  verifyPassword,
} from './password.js';
import { getNotificationProvider } from '../notifications/channels.js';
import { resolveSocialIdentity } from './social.js';

const router = Router();
const otpSender = new ConsoleOtpSender();

const requestOtpSchema = z.object({
  phone: z.string().min(8).max(30),
});

const verifyOtpSchema = requestOtpSchema.extend({
  code: z.string().regex(/^\d{6}$/),
  fullName: z.string().trim().min(2).max(160).optional(),
});
const credentialsSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(12).max(128),
  fullName: z.string().trim().min(2).max(160).optional(),
});
const emailSchema = z.object({ email: z.string().email().max(320) });
const tokenSchema = z.object({ token: z.string().min(32).max(200) });
const socialSchema = z.object({
  accessToken: z.string().min(20).max(5000),
});

async function sendEmail(
  email: string,
  title: string,
  body: string,
): Promise<void> {
  await getNotificationProvider('EMAIL').send({
    recipient: email,
    title,
    body,
  });
}

router.post(
  '/register',
  rateLimit({
    name: 'auth-register-ip',
    limit: 5,
    windowSeconds: 900,
    key: (request) => request.ip ?? 'unknown',
  }),
  async (request, response, next) => {
    try {
      const input = credentialsSchema.parse(request.body);
      const email = input.email.toLowerCase();
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) throw new AuthError('Unable to create account', 409);
      const passwordHash = await hashPassword(input.password);
      const user = await prisma.$transaction(async (transaction) => {
        const created = await transaction.user.create({
          data: {
            email,
            passwordHash,
            fullName: input.fullName ?? 'KaamSathi user',
            status: 'PENDING',
          },
        });
        const role = await transaction.role.findUniqueOrThrow({
          where: { code: 'CUSTOMER' },
        });
        await transaction.userRole.create({
          data: { userId: created.id, roleId: role.id },
        });
        return created;
      });
      const token = await issueAuthToken(
        prisma,
        user.id,
        AuthTokenType.EMAIL_VERIFICATION,
      );
      await sendEmail(
        email,
        'Verify your KaamSathi email',
        `Use this verification token to activate your account: ${token}`,
      );
      response.status(201).json({
        data: { id: user.id, email: user.email, fullName: user.fullName },
      });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/login',
  rateLimit({
    name: 'auth-login-ip',
    limit: 10,
    windowSeconds: 900,
    key: (request) => request.ip ?? 'unknown',
  }),
  async (request, response, next) => {
    try {
      const input = credentialsSchema.pick({ email: true, password: true }).parse(
        request.body,
      );
      const user = await prisma.user.findUnique({
        where: { email: input.email.toLowerCase() },
      });
      const valid = user?.passwordHash
        ? await verifyPassword(input.password, user.passwordHash)
        : false;
      if (!user || !valid || user.status !== 'ACTIVE') {
        throw new AuthError('Invalid email or password', 401);
      }
      await createSession(prisma, user, request, response);
      response.json({
        data: { id: user.id, email: user.email, fullName: user.fullName },
      });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/email/verify',
  rateLimit({
    name: 'auth-email-verify-ip',
    limit: 10,
    windowSeconds: 900,
    key: (request) => request.ip ?? 'unknown',
  }),
  async (request, response, next) => {
    try {
      const { token } = tokenSchema.parse(request.body);
      const userId = await consumeAuthToken(
        prisma,
        token,
        AuthTokenType.EMAIL_VERIFICATION,
      );
      const user = await prisma.user.update({
        where: { id: userId },
        data: { status: 'ACTIVE', emailVerifiedAt: new Date() },
      });
      response.json({
        data: { id: user.id, email: user.email, fullName: user.fullName },
      });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/password/reset/request',
  rateLimit({
    name: 'auth-reset-request-ip',
    limit: 5,
    windowSeconds: 900,
    key: (request) => request.ip ?? 'unknown',
  }),
  async (request, response, next) => {
    try {
      const { email } = emailSchema.parse(request.body);
      const user = await prisma.user.findUnique({
        where: { email: email.toLowerCase() },
      });
      if (user?.email) {
        const token = await issueAuthToken(
          prisma,
          user.id,
          AuthTokenType.PASSWORD_RESET,
        );
        await sendEmail(
          user.email,
          'Reset your KaamSathi password',
          `Use this password reset token: ${token}`,
        );
      }
      response.status(202).json({
        message: 'If an account exists, password reset instructions have been sent.',
      });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/password/reset/complete',
  rateLimit({
    name: 'auth-reset-complete-ip',
    limit: 10,
    windowSeconds: 900,
    key: (request) => request.ip ?? 'unknown',
  }),
  async (request, response, next) => {
    try {
      const input = tokenSchema
        .extend({ password: z.string().min(12).max(128) })
        .parse(request.body);
      const userId = await consumeAuthToken(
        prisma,
        input.token,
        AuthTokenType.PASSWORD_RESET,
      );

      router.post(
        '/social/:provider',
        rateLimit({
          name: 'auth-social-ip',
          limit: 10,
          windowSeconds: 900,
          key: (request) => request.ip ?? 'unknown',
        }),
        async (request, response, next) => {
          try {
            const provider = z
              .enum(['google', 'facebook'])
              .parse(request.params.provider)
              .toUpperCase() as SocialProvider;
            const { accessToken } = socialSchema.parse(request.body);
            const identity = await resolveSocialIdentity(provider, accessToken);
            const user = await prisma.$transaction(async (transaction) => {
              const linked = await transaction.socialAccount.findUnique({
                where: {
                  provider_providerUserId: {
                    provider: identity.provider,
                    providerUserId: identity.providerUserId,
                  },
                },
                include: { user: true },
              });
              if (linked) return linked.user;

              const existing = identity.email && identity.emailVerified
                ? await transaction.user.findUnique({ where: { email: identity.email } })
                : null;
              const user =
                existing ??
                (await transaction.user.create({
                  data: {
                    email: identity.email,
                    fullName: identity.fullName,
                    status: 'ACTIVE',
                    emailVerifiedAt: identity.emailVerified ? new Date() : null,
                  },
                }));
              const role = await transaction.role.findUniqueOrThrow({
                where: { code: 'CUSTOMER' },
              });
              await transaction.userRole.upsert({
                where: { userId_roleId: { userId: user.id, roleId: role.id } },
                update: {},
                create: { userId: user.id, roleId: role.id },
              });
              await transaction.socialAccount.create({
                data: {
                  userId: user.id,
                  provider: identity.provider,
                  providerUserId: identity.providerUserId,
                  email: identity.email,
                },
              });
              return user;
            });
            await createSession(prisma, user, request, response);
            response.json({
              data: { id: user.id, email: user.email, fullName: user.fullName },
            });
          } catch (error) {
            next(error);
          }
        },
      );
      await prisma.$transaction([
        prisma.user.update({
          where: { id: userId },
          data: { passwordHash: await hashPassword(input.password) },
        }),
        prisma.userSession.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        }),
      ]);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/otp/request',
  rateLimit({
    name: 'auth-otp-request-ip',
    limit: 5,
    windowSeconds: 300,
    key: (request) => request.ip ?? 'unknown',
  }),
  rateLimit({
    name: 'auth-otp-request-phone',
    limit: 3,
    windowSeconds: 300,
    key: (request) => {
      const phone =
        typeof request.body?.phone === 'string'
          ? request.body.phone.trim()
          : 'missing';
      return phone;
    },
  }),
  async (request, response, next) => {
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
  },
);

router.post(
  '/otp/verify',
  rateLimit({
    name: 'auth-otp-verify-ip',
    limit: 10,
    windowSeconds: 300,
    key: (request) => request.ip ?? 'unknown',
  }),
  rateLimit({
    name: 'auth-otp-verify-phone',
    limit: 5,
    windowSeconds: 300,
    key: (request) => {
      const phone =
        typeof request.body?.phone === 'string'
          ? request.body.phone.trim()
          : 'missing';
      return phone;
    },
  }),
  async (request, response, next) => {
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
  },
);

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
    select: {
      id: true,
      phone: true,
      email: true,
      fullName: true,
      status: true,
      roles: { select: { role: { select: { code: true } } } },
    },
  });
  response.json({
    data: user
      ? {
          ...user,
          roles: user.roles.map(({ role }) => role.code),
        }
      : null,
  });
});

export default router;
