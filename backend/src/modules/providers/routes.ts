import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import {
  ProviderType,
  Prisma,
  PricingType,
  VerificationStatus,
} from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { requireAuth, requireRole } from '../auth/authorization.js';
import { AuthError } from '../auth/errors.js';
import {
  createProviderDocumentUpload,
  verifyProviderDocumentUpload,
} from './storage.js';

const router = Router();
export const businessRouter = Router();
export const categoryRouter = Router();

const uuid = z.string().uuid();
const providerType = z.nativeEnum(ProviderType);

const individualApplicationSchema = z.object({
  displayName: z.string().trim().min(2).max(160),
  bio: z.string().trim().max(5000).optional(),
  experienceYears: z.number().int().min(0).max(80).optional(),
});

const businessSchema = z.object({
  name: z.string().trim().min(2).max(180),
  description: z.string().trim().max(5000).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().email().max(320).optional(),
  registrationNumber: z.string().trim().max(100).optional(),
  address: z.object({
    label: z.string().trim().min(1).max(80).default('Business'),
    countryCode: z.string().length(2).default('NP'),
    province: z.string().trim().max(120).optional(),
    district: z.string().trim().max(120).optional(),
    municipality: z.string().trim().max(160).optional(),
    ward: z.string().trim().max(40).optional(),
    streetAddress: z.string().trim().min(1).max(1000),
    landmark: z.string().trim().max(500).optional(),
  }),
});

const serviceSchema = z.object({
  categoryId: uuid,
  name: z.string().trim().min(2).max(180),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(200)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: z.string().trim().min(1).max(5000),
  pricingType: z.nativeEnum(PricingType),
  basePrice: z.number().nonnegative().optional(),
  currency: z.string().length(3).default('NPR'),
  estimatedDurationMinutes: z.number().int().positive().max(1440).optional(),
});

const availabilitySchema = z.object({
  rules: z
    .array(
      z.object({
        serviceId: uuid.optional(),
        dayOfWeek: z.number().int().min(0).max(6),
        startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
        endTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
        timezone: z.string().trim().min(1).max(80).default('Asia/Kathmandu'),
      }),
    )
    .superRefine((rules, context) => {
      rules.forEach((rule, index) => {
        if (rule.startTime >= rule.endTime) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [index, 'endTime'],
            message: 'End time must be after start time',
          });
        }
      });
    }),
});

const coordinateSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
});

const serviceAreaSchema = z.object({
  name: z.string().trim().min(1).max(120),
  center: coordinateSchema,
  radiusMeters: z.number().int().positive().max(100_000),
});

const availabilityExceptionSchema = z
  .object({
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date(),
    reason: z.string().trim().max(500).optional(),
  })
  .superRefine((input, context) => {
    if (input.endsAt <= input.startsAt) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endsAt'],
        message: 'End time must be after start time',
      });
    }
  });

const documentSchema = z.object({
  documentType: z.string().trim().min(2).max(80),
  fileName: z.string().trim().min(1).max(255),
  contentType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  fileSizeBytes: z.number().int().positive().max(10 * 1024 * 1024),
});
const profileUpdateSchema = individualApplicationSchema.partial();

function providerResponse(
  provider: Prisma.ProviderAccountGetPayload<{
    include: {
      individualProfile: true;
      business: true;
    };
  }>,
) {
  return {
    id: provider.id,
    providerType: provider.providerType,
    verificationStatus: provider.verificationStatus,
    listingStatus: provider.listingStatus,
    displayName:
      provider.individualProfile?.displayName ??
      provider.business?.name ??
      null,
  };
}

async function ensureRole(userId: string, code: string) {
  const role = await prisma.role.findUnique({ where: { code } });
  if (!role) {
    throw new AuthError(`Required role ${code} is not configured`, 500);
  }
  await prisma.userRole.upsert({
    where: { userId_roleId: { userId, roleId: role.id } },
    update: {},
    create: { userId, roleId: role.id },
  });
}

async function getOwnedProviderAccount(userId: string, providerId?: string) {
  const provider = await prisma.providerAccount.findFirst({
    where: {
      ...(providerId ? { id: providerId } : {}),
      OR: [
        { individualProfile: { userId } },
        {
          business: {
            memberships: { some: { userId, status: 'ACTIVE' } },
          },
        },
      ],
    },
    include: { individualProfile: true, business: true },
  });
  if (!provider) {
    throw new AuthError('Provider account not found', 404);
  }
  return provider;
}

async function requireProviderManager(providerId: string, userId: string) {
  const provider = await prisma.providerAccount.findUnique({
    where: { id: providerId },
    select: {
      individualProfile: { select: { userId: true } },
      business: {
        select: {
          memberships: {
            where: { userId, status: 'ACTIVE' },
            select: { role: true },
          },
        },
      },
    },
  });

  if (
    provider?.individualProfile?.userId === userId ||
    provider?.business?.memberships.some((membership) =>
      ['OWNER', 'MANAGER'].includes(membership.role),
    )
  ) {
    return;
  }

  throw new AuthError('Provider management permission required', 403);
}

function validateServicePrice(input: {
  pricingType: PricingType;
  basePrice?: number | Prisma.Decimal | null;
}) {
  if (
    (input.pricingType === PricingType.FIXED ||
      input.pricingType === PricingType.STARTING_FROM) &&
    input.basePrice === undefined
  ) {
    throw new AuthError('A price is required for this pricing type', 400);
  }
}

function validateAvailabilityOverlap(
  rules: Array<{
    serviceId?: string;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
  }>,
) {
  const grouped = new Map<string, typeof rules>();
  for (const rule of rules) {
    const key = `${rule.serviceId ?? 'provider'}:${rule.dayOfWeek}`;
    const group = grouped.get(key) ?? [];
    if (
      group.some(
        (existing) =>
          rule.startTime < existing.endTime &&
          existing.startTime < rule.endTime,
      )
    ) {
      throw new AuthError(
        'Availability rules overlap for the same service and day',
        400,
      );
    }
    group.push(rule);
    grouped.set(key, group);
  }
}

router.post(
  '/individual/applications',
  requireAuth,
  requireRole('CUSTOMER', 'INDIVIDUAL_PROVIDER'),
  async (request, response, next) => {
    try {
      const input = individualApplicationSchema.parse(request.body);
      const userId = request.authUser!.id;
      const existing = await prisma.providerProfile.findUnique({
        where: { userId },
      });
      if (existing) {
        throw new AuthError(
          'An individual provider application already exists',
          409,
        );
      }

      const provider = await prisma.$transaction(async (transaction) => {
        const profile = await transaction.providerProfile.create({
          data: { userId, ...input },
        });
        return transaction.providerAccount.create({
          data: {
            providerType: ProviderType.INDIVIDUAL,
            individualProfileId: profile.id,
          },
          include: { individualProfile: true, business: true },
        });
      });

      await ensureRole(userId, 'INDIVIDUAL_PROVIDER');
      response.status(201).json({ data: providerResponse(provider) });
    } catch (error) {
      next(error);
    }
  },
);

router.patch('/me/profile', requireAuth, async (request, response, next) => {
  try {
    const input = profileUpdateSchema.parse(request.body);
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    if (
      provider.providerType !== ProviderType.INDIVIDUAL ||
      !provider.individualProfile
    ) {
      throw new AuthError('Individual provider profile not found', 404);
    }
    const profile = await prisma.providerProfile.update({
      where: { id: provider.individualProfile.id },
      data: input,
    });
    response.json({ data: profile });
  } catch (error) {
    next(error);
  }
});

router.get('/me/documents', requireAuth, async (request, response, next) => {
  try {
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    const documents = await prisma.providerVerificationDocument.findMany({
      where: { providerAccountId: provider.id },
      select: {
        id: true,
        documentType: true,
        fileName: true,
        contentType: true,
        fileSizeBytes: true,
        status: true,
        rejectionReason: true,
        uploadedAt: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    response.json({ data: documents });
  } catch (error) {
    next(error);
  }
});

router.post('/me/documents', requireAuth, async (request, response, next) => {
  try {
    const input = documentSchema.parse(request.body);
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    await requireProviderManager(provider.id, request.authUser!.id);
    if (provider.verificationStatus === VerificationStatus.APPROVED) {
      throw new AuthError(
        'Approved providers cannot replace verification documents',
        409,
      );
    }
    const safeFileName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storageKey = `provider-verification/${provider.id}/${randomUUID()}-${safeFileName}`;
    const upload = await createProviderDocumentUpload(storageKey);
    const document = await prisma.providerVerificationDocument.create({
      data: {
        providerAccountId: provider.id,
        ...input,
        storageKey,
      },
    });
    if (provider.verificationStatus === VerificationStatus.NOT_SUBMITTED) {
      await prisma.providerAccount.update({
        where: { id: provider.id },
        data: { verificationStatus: VerificationStatus.PENDING },
      });
    }
    response.status(201).json({
      data: {
        id: document.id,
        documentType: document.documentType,
        fileName: document.fileName,
        contentType: document.contentType,
        fileSizeBytes: document.fileSizeBytes,
        status: document.status,
        upload,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/me/documents/:documentId/complete',
  requireAuth,
  async (request, response, next) => {
    try {
      const documentId = uuid.parse(request.params.documentId);
      const provider = await getOwnedProviderAccount(request.authUser!.id);
      await requireProviderManager(provider.id, request.authUser!.id);
      const document = await prisma.providerVerificationDocument.findFirst({
        where: { id: documentId, providerAccountId: provider.id },
      });
      if (!document) {
        throw new AuthError('Provider verification document not found', 404);
      }
      if (document.uploadedAt) {
        response.json({ data: { id: document.id, status: document.status } });
        return;
      }
      await verifyProviderDocumentUpload(document.storageKey, {
        contentType: document.contentType,
        fileSizeBytes: document.fileSizeBytes,
      });
      const updated = await prisma.providerVerificationDocument.update({
        where: { id: document.id },
        data: { uploadedAt: new Date() },
        select: {
          id: true,
          documentType: true,
          fileName: true,
          contentType: true,
          fileSizeBytes: true,
          status: true,
          uploadedAt: true,
        },
      });
      response.json({ data: updated });
    } catch (error) {
      next(error);
    }
  },
);

businessRouter.post('/', requireAuth, async (request, response, next) => {
  try {
    const input = businessSchema.parse(request.body);
    const userId = request.authUser!.id;
    const slug = input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    const result = await prisma.$transaction(async (transaction) => {
      const address = await transaction.address.create({
        data: { ...input.address, createdById: userId },
      });
      const business = await transaction.business.create({
        data: {
          name: input.name,
          slug: `${slug}-${randomUUID().slice(0, 8)}`,
          description: input.description,
          phone: input.phone,
          email: input.email,
          registrationNumber: input.registrationNumber,
          addressId: address.id,
        },
      });
      const provider = await transaction.providerAccount.create({
        data: { providerType: ProviderType.BUSINESS, businessId: business.id },
        include: { individualProfile: true, business: true },
      });
      await transaction.businessMembership.create({
        data: {
          businessId: business.id,
          userId,
          role: 'OWNER',
          status: 'ACTIVE',
          joinedAt: new Date(),
        },
      });
      return provider;
    });

    await ensureRole(userId, 'BUSINESS_OWNER');
    response.status(201).json({ data: providerResponse(result) });
  } catch (error) {
    next(error);
  }
});

router.get('/me', requireAuth, async (request, response, next) => {
  try {
    const providers = await prisma.providerAccount.findMany({
      where: {
        OR: [
          { individualProfile: { userId: request.authUser!.id } },
          {
            business: {
              memberships: {
                some: { userId: request.authUser!.id, status: 'ACTIVE' },
              },
            },
          },
        ],
      },
      include: { individualProfile: true, business: true },
    });
    response.json({ data: providers.map(providerResponse) });
  } catch (error) {
    next(error);
  }
});

router.get('/', async (request, response, next) => {
  try {
    const input = z
      .object({
        providerType: providerType.optional(),
        categoryId: uuid.optional(),
        latitude: z.coerce.number().finite().min(-90).max(90).optional(),
        longitude: z.coerce.number().finite().min(-180).max(180).optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20),
      })
      .parse(request.query);
    if (
      (input.latitude === undefined) !==
      (input.longitude === undefined)
    ) {
      throw new AuthError(
        'Latitude and longitude must be provided together',
        400,
      );
    }
    const matchingProviderIds =
      input.latitude === undefined
        ? undefined
        : (
            await prisma.$queryRaw<Array<{ providerAccountId: string }>>(
              Prisma.sql`
                SELECT DISTINCT provider_account_id AS "providerAccountId"
                FROM provider_service_areas
                WHERE ST_DWithin(
                  center,
                  ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography,
                  radius_meters
                )
              `,
            )
          ).map((row) => row.providerAccountId);
    const providers = await prisma.providerAccount.findMany({
      where: {
        providerType: input.providerType,
        verificationStatus: 'APPROVED',
        listingStatus: 'ACTIVE',
        ...(matchingProviderIds
          ? { id: { in: matchingProviderIds } }
          : {}),
        ...(input.categoryId
          ? {
              services: {
                some: { categoryId: input.categoryId, isActive: true },
              },
            }
          : {}),
      },
      include: { individualProfile: true, business: true },
      skip: (input.page - 1) * input.limit,
      take: input.limit,
      orderBy: { createdAt: 'desc' },
    });
    response.json({ data: providers.map(providerResponse) });
  } catch (error) {
    next(error);
  }
});

router.post('/me/services', requireAuth, async (request, response, next) => {
  try {
    const input = serviceSchema.parse(request.body);
    validateServicePrice(input);
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    await requireProviderManager(provider.id, request.authUser!.id);
    const category = await prisma.serviceCategory.findFirst({
      where: { id: input.categoryId, isActive: true },
    });
    if (!category) throw new AuthError('Service category not found', 404);
    const service = await prisma.service.create({
      data: { providerAccountId: provider.id, ...input, isActive: false },
    });
    response.status(201).json({ data: service });
  } catch (error) {
    next(error);
  }
});

router.get('/me/services', requireAuth, async (request, response, next) => {
  try {
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    const services = await prisma.service.findMany({
      where: { providerAccountId: provider.id },
      orderBy: { createdAt: 'desc' },
    });
    response.json({ data: services });
  } catch (error) {
    next(error);
  }
});

router.patch(
  '/me/services/:serviceId',
  requireAuth,
  async (request, response, next) => {
    try {
      const serviceId = uuid.parse(request.params.serviceId);
      const input = serviceSchema.partial().parse(request.body);
      const provider = await getOwnedProviderAccount(request.authUser!.id);
      await requireProviderManager(provider.id, request.authUser!.id);
      const existing = await prisma.service.findFirst({
        where: { id: serviceId, providerAccountId: provider.id },
      });
      if (!existing) throw new AuthError('Service not found', 404);
      const merged = { ...existing, ...input };
      validateServicePrice(merged);
      if (input.categoryId) {
        const category = await prisma.serviceCategory.findFirst({
          where: { id: input.categoryId, isActive: true },
        });
        if (!category) throw new AuthError('Service category not found', 404);
      }
      const service = await prisma.service.update({
        where: { id: serviceId },
        data: input,
      });
      response.json({ data: service });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/me/services/:serviceId/:action',
  requireAuth,
  async (request, response, next) => {
    try {
      const serviceId = uuid.parse(request.params.serviceId);
      const action = z
        .enum(['activate', 'deactivate'])
        .parse(request.params.action);
      const provider = await getOwnedProviderAccount(request.authUser!.id);
      await requireProviderManager(provider.id, request.authUser!.id);
      if (
        action === 'activate' &&
        (provider.verificationStatus !== 'APPROVED' ||
          provider.listingStatus !== 'ACTIVE')
      ) {
        throw new AuthError(
          'Provider must be approved and actively listed before activation',
          403,
        );
      }
      const service = await prisma.service.updateMany({
        where: { id: serviceId, providerAccountId: provider.id },
        data: { isActive: action === 'activate' },
      });
      if (service.count !== 1) throw new AuthError('Service not found', 404);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  },
);

router.get('/me/availability', requireAuth, async (request, response, next) => {
  try {
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    const rules = await prisma.providerAvailabilityRule.findMany({
      where: { providerAccountId: provider.id },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
    });
    response.json({ data: rules });
  } catch (error) {
    next(error);
  }
});

async function replaceAvailability(
  request: Parameters<Parameters<typeof router.put>[1]>[0],
  response: Parameters<Parameters<typeof router.put>[1]>[1],
  next: Parameters<Parameters<typeof router.put>[1]>[2],
) {
  try {
    const input = availabilitySchema.parse(request.body);
    validateAvailabilityOverlap(input.rules);
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    await requireProviderManager(provider.id, request.authUser!.id);
    const serviceIds = input.rules
      .map((rule) => rule.serviceId)
      .filter((id): id is string => Boolean(id));
    const ownedServices = await prisma.service.count({
      where: { id: { in: serviceIds }, providerAccountId: provider.id },
    });
    if (ownedServices !== new Set(serviceIds).size) {
      throw new AuthError('Availability references an unrelated service', 403);
    }
    const rules = await prisma.$transaction(async (transaction) => {
      await transaction.providerAvailabilityRule.deleteMany({
        where: { providerAccountId: provider.id },
      });
      await transaction.providerAvailabilityRule.createMany({
        data: input.rules.map((rule) => ({
          providerAccountId: provider.id,
          ...rule,
        })),
      });
      return transaction.providerAvailabilityRule.findMany({
        where: { providerAccountId: provider.id },
        orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
      });
    });
    response.json({ data: rules });
  } catch (error) {
    next(error);
  }
}

router.put('/me/availability', requireAuth, replaceAvailability);
router.get('/me/availability/exceptions', requireAuth, async (request, response, next) => {
  try {
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    const exceptions = await prisma.providerAvailabilityException.findMany({
      where: { providerAccountId: provider.id },
      orderBy: { startsAt: 'asc' },
    });
    response.json({ data: exceptions });
  } catch (error) {
    next(error);
  }
});

router.post('/me/availability/exceptions', requireAuth, async (request, response, next) => {
  try {
    const input = availabilityExceptionSchema.parse(request.body);
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    await requireProviderManager(provider.id, request.authUser!.id);
    const overlap = await prisma.providerAvailabilityException.findFirst({
      where: {
        providerAccountId: provider.id,
        startsAt: { lt: input.endsAt },
        endsAt: { gt: input.startsAt },
      },
    });
    if (overlap) {
      throw new AuthError('Availability exception overlaps an existing exception', 409);
    }
    const exception = await prisma.providerAvailabilityException.create({
      data: { providerAccountId: provider.id, ...input },
    });
    response.status(201).json({ data: exception });
  } catch (error) {
    next(error);
  }
});

router.delete('/me/availability/exceptions/:exceptionId', requireAuth, async (request, response, next) => {
  try {
    const exceptionId = uuid.parse(request.params.exceptionId);
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    await requireProviderManager(provider.id, request.authUser!.id);
    const deleted = await prisma.providerAvailabilityException.deleteMany({
      where: { id: exceptionId, providerAccountId: provider.id },
    });
    if (deleted.count !== 1) {
      throw new AuthError('Availability exception not found', 404);
    }
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});
router.get('/:providerAccountId/services', async (request, response, next) => {
  try {
    const providerAccountId = uuid.parse(request.params.providerAccountId);
    const services = await prisma.service.findMany({
      where: {
        providerAccountId,
        isActive: true,
        providerAccount: {
          verificationStatus: VerificationStatus.APPROVED,
          listingStatus: 'ACTIVE',
        },
      },
      select: {
        id: true,
        categoryId: true,
        name: true,
        description: true,
        pricingType: true,
        basePrice: true,
        currency: true,
        estimatedDurationMinutes: true,
      },
      orderBy: { name: 'asc' },
    });
    response.json({ data: services });
  } catch (error) {
    next(error);
  }
});
router.get('/me/availability/rules', requireAuth, async (request, response, next) => {
  try {
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    const rules = await prisma.providerAvailabilityRule.findMany({
      where: { providerAccountId: provider.id },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
    });
    response.json({ data: rules });
  } catch (error) {
    next(error);
  }
});
router.put('/me/availability/rules', requireAuth, replaceAvailability);

router.get('/me/service-areas', requireAuth, async (request, response, next) => {
  try {
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    const areas = await prisma.$queryRaw(Prisma.sql`
      SELECT id, name, area_type AS "areaType", radius_meters AS "radiusMeters",
        ST_Y(center::geometry) AS latitude, ST_X(center::geometry) AS longitude
      FROM provider_service_areas
      WHERE provider_account_id = ${provider.id}
      ORDER BY created_at DESC
    `);
    response.json({ data: areas });
  } catch (error) {
    next(error);
  }
});

router.put('/me/service-areas', requireAuth, async (request, response, next) => {
  try {
    const input = z.object({ areas: z.array(serviceAreaSchema).max(20) }).parse(request.body);
    const provider = await getOwnedProviderAccount(request.authUser!.id);
    await requireProviderManager(provider.id, request.authUser!.id);
    const areas = await prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw(
        Prisma.sql`DELETE FROM provider_service_areas WHERE provider_account_id = ${provider.id}`,
      );
      for (const area of input.areas) {
        await transaction.$executeRaw(
          Prisma.sql`
            INSERT INTO provider_service_areas
              (id, provider_account_id, name, area_type, center, radius_meters)
            VALUES
              (${randomUUID()}, ${provider.id}, ${area.name}, 'RADIUS',
               ST_SetSRID(ST_MakePoint(${area.center.longitude}, ${area.center.latitude}), 4326)::geography,
               ${area.radiusMeters})
          `,
        );
      }
      return transaction.$queryRaw(Prisma.sql`
        SELECT id, name, area_type AS "areaType", radius_meters AS "radiusMeters",
          ST_Y(center::geometry) AS latitude, ST_X(center::geometry) AS longitude
        FROM provider_service_areas
        WHERE provider_account_id = ${provider.id}
        ORDER BY created_at DESC
      `);
    });
    response.json({ data: areas });
  } catch (error) {
    next(error);
  }
});

router.get('/:providerAccountId/availability', async (request, response, next) => {
  try {
    const providerAccountId = uuid.parse(request.params.providerAccountId);
    const provider = await prisma.providerAccount.findFirst({
      where: {
        id: providerAccountId,
        verificationStatus: VerificationStatus.APPROVED,
        listingStatus: 'ACTIVE',
      },
    });
    if (!provider) throw new AuthError('Provider not found', 404);
    const rules = await prisma.providerAvailabilityRule.findMany({
      where: {
        providerAccountId,
        isActive: true,
        OR: [{ serviceId: null }, { service: { isActive: true } }],
      },
      select: {
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        timezone: true,
        serviceId: true,
      },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
    });
    response.json({ data: rules });
  } catch (error) {
    next(error);
  }
});

categoryRouter.get('/', async (_request, response, next) => {
  try {
    const categories = await prisma.serviceCategory.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    response.json({ data: categories });
  } catch (error) {
    next(error);
  }
});

export default router;
