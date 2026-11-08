import {
  PrismaClient,
  PricingType,
  ProviderType,
  Role,
  UserStatus,
} from '@prisma/client';

const prisma = new PrismaClient();

const roles: Array<Pick<Role, 'code' | 'name' | 'description'>> = [
  { code: 'CUSTOMER', name: 'Customer', description: 'Books services.' },
  {
    code: 'INDIVIDUAL_PROVIDER',
    name: 'Individual provider',
    description: 'Offers services independently.',
  },
  {
    code: 'BUSINESS_OWNER',
    name: 'Business owner',
    description: 'Owns and manages a service business.',
  },
  {
    code: 'BUSINESS_STAFF',
    name: 'Business staff',
    description: 'Works within an authorized business account.',
  },
  {
    code: 'TECHNICIAN',
    name: 'Technician',
    description: 'Performs assigned service jobs.',
  },
  {
    code: 'ADMIN',
    name: 'Administrator',
    description: 'Manages platform operations.',
  },
];

const categories = [
  {
    name: 'Home Cleaning',
    slug: 'home-cleaning',
    description: 'Cleaning and housekeeping services.',
    sortOrder: 1,
  },
];

async function main() {
  for (const role of roles) {
    await prisma.role.upsert({
      where: { code: role.code },
      update: role,
      create: role,
    });
  }

  for (const category of categories) {
    const seededCategory = await prisma.serviceCategory.upsert({
      where: { slug: category.slug },
      update: category,
      create: category,
    });

    const providerUser = await prisma.user.upsert({
      where: { phone: '+9779800000001' },
      update: {
        fullName: 'Staging Provider',
        status: UserStatus.ACTIVE,
        phoneVerifiedAt: new Date(),
      },
      create: {
        phone: '+9779800000001',
        fullName: 'Staging Provider',
        status: UserStatus.ACTIVE,
        phoneVerifiedAt: new Date(),
      },
    });
    const providerProfile = await prisma.providerProfile.upsert({
      where: { userId: providerUser.id },
      update: { displayName: 'Staging Provider' },
      create: {
        userId: providerUser.id,
        displayName: 'Staging Provider',
      },
    });
    const providerAccount = await prisma.providerAccount.upsert({
      where: { individualProfileId: providerProfile.id },
      update: {
        verificationStatus: 'APPROVED',
        listingStatus: 'ACTIVE',
      },
      create: {
        providerType: ProviderType.INDIVIDUAL,
        individualProfileId: providerProfile.id,
        verificationStatus: 'APPROVED',
        listingStatus: 'ACTIVE',
      },
    });
    await prisma.service.upsert({
      where: {
        providerAccountId_slug: {
          providerAccountId: providerAccount.id,
          slug: 'staging-home-cleaning',
        },
      },
      update: {
        categoryId: seededCategory.id,
        isActive: true,
      },
      create: {
        providerAccountId: providerAccount.id,
        categoryId: seededCategory.id,
        name: 'Staging Home Cleaning',
        slug: 'staging-home-cleaning',
        description: 'Seeded service for staging smoke tests.',
        pricingType: PricingType.FIXED,
        basePrice: 1500,
        estimatedDurationMinutes: 60,
      },
    });
  }
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
