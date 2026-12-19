import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

jest.mock('prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { VendorsService } from './vendors.service';

describe('VendorsService', () => {
  const prisma = {
    goodsInvoice: { findMany: jest.fn().mockResolvedValue([]) },
    commerceOrderItem: {
      findMany: jest.fn(),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    vendorTrustReview: { groupBy: jest.fn().mockResolvedValue([]) },
    product: {
      create: jest.fn(),
      delete: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
    },
    vendorCategory: {
      create: jest.fn(),
      deleteMany: jest.fn(),
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
    user: { findUnique: jest.fn() },
    wallet: { findUnique: jest.fn(), upsert: jest.fn() },
    walletTransaction: { create: jest.fn() },
    vendorProfile: {
      findUnique: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
    },
  };
  const service = new VendorsService(prisma as never);

  beforeEach(() => jest.clearAllMocks());

  describe('CAC download links', () => {
    const originalEnvironment = { ...process.env };

    beforeEach(() => {
      process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
      process.env.CLOUDINARY_API_KEY = 'test-key';
      process.env.CLOUDINARY_API_SECRET = 'test-secret';
    });

    afterEach(() => {
      process.env = { ...originalEnvironment };
    });

    it('signs a fresh PDF download without changing the stored canonical URL', async () => {
      const canonicalUrl =
        'https://res.cloudinary.com/test-cloud/raw/authenticated/s--old-signature--/v123/whazzonline/vendors/certificate.pdf';
      const profile = { id: 'profile-id', cacUrl: canonicalUrl };
      prisma.user.findUnique.mockResolvedValue({ role: 'BUSINESS' });
      prisma.vendorProfile.findUnique.mockResolvedValue(profile);

      const result = await service.cacDownload('vendor-id');
      const url = new URL(result.url);
      expect(url.origin).toBe('https://api.cloudinary.com');
      expect(url.pathname).toBe('/v1_1/test-cloud/raw/download');
      expect(url.searchParams.get('public_id')).toBe(
        'whazzonline/vendors/certificate.pdf',
      );
      expect(url.searchParams.get('type')).toBe('authenticated');
      expect(url.searchParams.get('signature')).toBeTruthy();
      expect(profile.cacUrl).toBe(canonicalUrl);
      expect(prisma.vendorProfile.update).not.toHaveBeenCalled();
    });

    it('reports that the CAC certificate has not been uploaded', async () => {
      prisma.user.findUnique.mockResolvedValue({ role: 'BUSINESS' });
      prisma.vendorProfile.findUnique.mockResolvedValue({ cacUrl: null });
      await expect(service.cacDownload('vendor-id')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.vendorProfile.update).not.toHaveBeenCalled();
    });

    it('rejects buyer accounts before looking up a CAC certificate', async () => {
      prisma.user.findUnique.mockResolvedValue({ role: 'CUSTOMER' });
      await expect(service.cacDownload('buyer-id')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.vendorProfile.findUnique).not.toHaveBeenCalled();
    });
  });

  it('uses safe defaults for optional product fields when called directly', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      id: 'profile-id',
      setupCompleted: true,
    });
    await service.createProduct(
      'vendor-id',
      {
        category: 'Watches',
        name: 'Watch',
        unitPrice: 10000,
        quantity: 3,
        variants: [],
      } as never,
      ['/uploads/products/watch.png'],
    );
    expect(prisma.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        specifications: {},
        status: 'ACTIVE',
        subCategories: [],
        variants: [],
      }),
    });
    const write = prisma.product.create.mock.calls[0][0].data;
    expect(write.specifications).toEqual({});
  });

  it('rejects a product variant without a distinguishing value before writing', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      id: 'profile-id',
      setupCompleted: true,
    });
    await expect(
      service.createProduct(
        'vendor-id',
        {
          category: 'Watches',
          name: 'Watch',
          quantity: 1,
          unitPrice: 100,
          variants: [{ imageIndexes: [], quantity: 1 }],
        } as never,
        [],
      ),
    ).rejects.toThrow('needs a color, size, or variant name');
    expect(prisma.product.create).not.toHaveBeenCalled();
  });

  it('rejects buyer accounts from vendor setup', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'CUSTOMER' });

    await expect(
      service.saveProfile('buyer-id', {
        address: '1 Market Road',
        category: 'Fashion & Accessories',
        city: 'Ikeja',
        description: 'Clothing and shoes',
        lga: 'Ikeja',
        state: 'Lagos',
        storeName: 'Example Store',
        subCategory: 'Clothing',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('calculates vendor finance from delivered order items and payouts', async () => {
    prisma.user.findUnique.mockResolvedValue({
      firstName: 'Ada',
      lastName: 'Vendor',
      role: 'VENDOR',
    });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      bankAccountName: 'Ada Vendor',
      bankAccountNumber: '0123456789',
      bankCode: '011',
      bankName: 'First Bank',
      storeName: 'Ada Store',
    });
    prisma.commerceOrderItem.findMany.mockResolvedValue([
      {
        createdAt: new Date('2026-09-14T10:00:00.000Z'),
        id: 'item-id',
        orderId: 'order-123456',
        quantity: 2,
        unitPrice: 5000,
      },
    ]);
    prisma.wallet.upsert.mockResolvedValue({
      transactions: [
        {
          amount: -1000,
          createdAt: new Date(),
          id: 'payout-id',
          status: 'COMPLETED',
        },
      ],
    });

    await expect(service.finance('vendor-id')).resolves.toMatchObject({
      availableBalance: 0,
      completedPayouts: 1000,
      grossSales: 10000,
      minimumWithdrawalAmount: 100,
      netEarnings: 10000,
      platformFees: 0,
      totalSales: 10000,
    });
  });

  it('rejects a withdrawal larger than the available seller balance', async () => {
    jest.spyOn(service, 'finance').mockResolvedValueOnce({
      availableBalance: 500,
      bankAccount: { accountNumber: '0123456789', bankName: 'First Bank' },
    } as never);

    await expect(service.requestWithdrawal('vendor-id', 600)).rejects.toThrow(
      'Goods payments settle directly',
    );
    expect(prisma.walletTransaction.create).not.toHaveBeenCalled();
  });

    it.each(['AB', 'A'.repeat(33), '   '])(
      'rejects a business name outside 3–32 characters: %s',
      async (storeName) => {
        prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });

        await expect(
          service.saveProfile('vendor-id', {
            address: '1 Market Road',
            category: 'Fashion & Accessories',
            city: 'Ikeja',
            description: 'Clothing and shoes',
            lga: 'Ikeja',
            state: 'Lagos',
            storeName,
            subCategory: 'Clothing',
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(prisma.vendorProfile.upsert).not.toHaveBeenCalled();
      },
    );

  it('upserts a profile for a vendor account', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.upsert.mockResolvedValue({ id: 'profile-id' });

    await service.saveProfile('vendor-id', {
      address: '1 Market Road',
      category: 'Fashion & Accessories',
      city: 'Ikeja',
      description: 'Clothing and shoes',
      lga: 'Ikeja',
      state: 'Lagos',
      storeName: 'Example Store',
      subCategory: 'Clothing',
    });

    expect(prisma.vendorProfile.upsert).toHaveBeenCalledWith({
      create: {
        address: '1 Market Road',
        category: 'Fashion & Accessories',
        city: 'Ikeja',
        description: 'Clothing and shoes',
        lga: 'Ikeja',
        state: 'Lagos',
        storeName: 'Example Store',
        subCategory: 'Clothing',
        userId: 'vendor-id',
      },
      update: {
        address: '1 Market Road',
        category: 'Fashion & Accessories',
        city: 'Ikeja',
        description: 'Clothing and shoes',
        lga: 'Ikeja',
        reviewStatus: 'DRAFT',
        setupCompleted: false,
        state: 'Lagos',
        storeName: 'Example Store',
        subCategory: 'Clothing',
        submittedAt: null,
        termsAcceptedAt: null,
      },
      where: { userId: 'vendor-id' },
    });
  });

  it('requires profile details before image upload', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'BUSINESS' });
    prisma.vendorProfile.findUnique.mockResolvedValue(null);

    await expect(
      service.saveIdentity('business-id', {
        logoUrl: '/uploads/vendors/logo.png',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updates the representative photo without changing seller verification or setup', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      representativePhotoUrl: null,
      setupCompleted: true,
      reviewStatus: 'APPROVED',
    });
    prisma.vendorProfile.update.mockResolvedValue({
      representativePhotoUrl: '/uploads/vendors/representative.png',
      setupCompleted: true,
    });
    await service.saveRepresentativePhoto(
      'vendor-id',
      '/uploads/vendors/representative.png',
    );
    expect(prisma.vendorProfile.update).toHaveBeenCalledWith({
      where: { userId: 'vendor-id' },
      data: { representativePhotoUrl: '/uploads/vendors/representative.png' },
    });
  });

  it('requires an existing merchant profile before saving a representative photo', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue(null);
    await expect(
      service.saveRepresentativePhoto(
        'vendor-id',
        '/uploads/vendors/representative.png',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.vendorProfile.update).not.toHaveBeenCalled();
  });

  it('keeps setup in draft after identity uploads', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      bannerUrl: '/uploads/vendors/banner.png',
      logoUrl: null,
    });
    prisma.vendorProfile.update.mockResolvedValue({ setupCompleted: false });

    await service.saveIdentity('vendor-id', {
      logoUrl: '/uploads/vendors/logo.png',
    });

    expect(prisma.vendorProfile.update).toHaveBeenCalledWith({
      data: {
        logoUrl: '/uploads/vendors/logo.png',
        reviewStatus: 'DRAFT',
        setupCompleted: false,
        submittedAt: null,
        termsAcceptedAt: null,
      },
      where: { userId: 'vendor-id' },
    });
  });

  it('stores validated payout details without completing setup', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      id: 'profile-id',
      storeName: 'Ada Store',
    });
    prisma.vendorProfile.update.mockResolvedValue({ setupCompleted: false });
    jest.spyOn(service, 'payoutBanks').mockResolvedValue([
      { code: '058', name: 'Guaranty Trust Bank' },
    ]);
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        json: async () => ({
          data: { account_name: 'Ada Verified', account_number: '0123456789' },
          status: true,
        }),
        ok: true,
      } as Response);
    const previousSecret = process.env.PAYSTACK_SECRET_KEY;
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_example';

    try {
      await service.saveBank('vendor-id', {
        accountName: 'Ada Vendor',
        accountNumber: '0123456789',
        bankCode: '058',
        bankName: 'Incorrect client-side name',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.paystack.co/bank/resolve?account_number=0123456789&bank_code=058',
        expect.objectContaining({
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
          }),
        }),
      );
    } finally {
      if (previousSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
      else process.env.PAYSTACK_SECRET_KEY = previousSecret;
      fetchMock.mockRestore();
    }

    expect(prisma.vendorProfile.update).toHaveBeenCalledWith({
      data: {
        bankAccountName: 'Ada Verified',
        bankAccountNumber: '0123456789',
        bankCode: '058',
        bankName: 'Guaranty Trust Bank',
        paystackSubaccountCode: null,
        reviewStatus: 'DRAFT',
        setupCompleted: false,
        submittedAt: null,
        termsAcceptedAt: null,
      },
      where: { userId: 'vendor-id' },
    });
  });

  it('rejects an unsupported client-provided bank code before account resolution', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({ id: 'profile-id' });
    jest.spyOn(service, 'payoutBanks').mockResolvedValue([
      { code: '058', name: 'Guaranty Trust Bank' },
    ]);

    await expect(
      service.saveBank('vendor-id', {
        accountName: 'Ada Vendor',
        accountNumber: '0123456789',
        bankCode: '000013',
        bankName: 'GTBank Plc',
      }),
    ).rejects.toThrow('not currently available for payouts');
    expect(prisma.vendorProfile.update).not.toHaveBeenCalled();
  });

  it('gives a customer-safe error when the provider cannot resolve an account', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({ id: 'profile-id' });
    jest.spyOn(service, 'payoutBanks').mockResolvedValue([
      { code: '100033', name: 'PalmPay' },
    ]);
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      json: async () => ({ message: 'Unknown code 100033', status: false }),
      ok: false,
    } as Response);
    const previousSecret = process.env.PAYSTACK_SECRET_KEY;
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_example';

    try {
      await expect(
        service.saveBank('vendor-id', {
          accountName: 'Ada Vendor',
          accountNumber: '0123456789',
          bankCode: '100033',
          bankName: 'PalmPay',
        }),
      ).rejects.toThrow('We could not verify that account number');
    } finally {
      if (previousSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
      else process.env.PAYSTACK_SECRET_KEY = previousSecret;
      fetchMock.mockRestore();
    }
  });

  it('rejects submission until identity and payout details are complete', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      bannerUrl: '/uploads/vendors/banner.png',
      logoUrl: '/uploads/vendors/logo.png',
    });

    await expect(
      service.submitProfile('vendor-id', {
        sellerType: 'RETAILER',
        termsAccepted: true,
        representativeName: 'Ada Vendor',
        representativeRole: 'CEO',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('submits a complete vendor profile for review', async () => {
    prisma.user.findUnique.mockResolvedValue({
      registrationType: 'SELLER',
      role: 'VENDOR',
    });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      bankAccountName: 'Ada Vendor',
      bankAccountNumber: '0123456789',
      bankCode: '011',
      bankName: 'First Bank of Nigeria',
      bannerUrl: '/uploads/vendors/banner.png',
      cacUrl: '/uploads/vendors/cac.png',
      logoUrl: '/uploads/vendors/logo.png',
    });
    prisma.vendorProfile.update.mockResolvedValue({
      reviewStatus: 'PENDING',
      setupCompleted: true,
    });

    await service.submitProfile('vendor-id', {
      sellerType: 'BOTH',
      termsAccepted: true,
      representativeName: 'Ada Vendor',
      representativeRole: 'CEO',
    });

    expect(prisma.vendorProfile.update).toHaveBeenCalledWith({
      data: {
        user: expect.objectContaining({
          update: expect.objectContaining({
            merchantSubscription: expect.any(Object),
          }),
        }),
        reviewStatus: 'PENDING',
        representativeName: 'Ada Vendor',
        representativeRole: 'CEO',
        sellerType: 'BOTH',
        setupCompleted: true,
        // Jest asymmetric matchers are intentionally typed as any.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        submittedAt: expect.any(Date),
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        termsAcceptedAt: expect.any(Date),
      },
      where: { userId: 'vendor-id' },
    });
  });

  it('does not require a CAC document for an individual seller', async () => {
    prisma.user.findUnique.mockResolvedValue({
      registrationType: 'SELLER',
      role: 'VENDOR',
    });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      bankAccountName: 'Ada Vendor',
      bankAccountNumber: '0123456789',
      bankCode: '011',
      bankName: 'First Bank of Nigeria',
      bannerUrl: '/uploads/vendors/banner.png',
      cacUrl: null,
      logoUrl: '/uploads/vendors/logo.png',
    });
    prisma.vendorProfile.update.mockResolvedValue({ setupCompleted: true });

    await expect(
      service.submitProfile('vendor-id', {
        sellerType: 'RETAILER',
        termsAccepted: true,
        representativeName: 'Ada Vendor',
        representativeRole: 'CEO',
      }),
    ).resolves.toEqual({ setupCompleted: true });
  });

  it('still requires a CAC document for a business account', async () => {
    prisma.user.findUnique.mockResolvedValue({
      registrationType: 'BUSINESS',
      role: 'BUSINESS',
    });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      bankAccountName: 'Whazz Business',
      bankAccountNumber: '0123456789',
      bankCode: '011',
      bankName: 'First Bank of Nigeria',
      bannerUrl: '/uploads/vendors/banner.png',
      cacUrl: null,
      logoUrl: '/uploads/vendors/logo.png',
    });

    await expect(
      service.submitProfile('business-id', {
        sellerType: 'BOTH',
        termsAccepted: true,
        representativeName: 'Ada Vendor',
        representativeRole: 'CEO',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns the vendor storefront with active products', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      _count: { trustReviews: 0 },
      id: 'profile-id',
      products: [{ id: 'product-id', likeCount: 0, status: 'ACTIVE' }],
      storeName: 'Example Store',
      trustReviews: [],
      user: { avatarUrl: '/uploads/users/avatar.png' },
      userId: 'vendor-id',
    });

    await expect(service.findStorefront('vendor-id')).resolves.toEqual({
      categories: [],
      products: [
        { id: 'product-id', likeCount: 0, salesCount: 0, status: 'ACTIVE' },
      ],
      profile: {
        avatarUrl: '/uploads/users/avatar.png',
        bankAccountName: undefined,
        bankAccountNumber: undefined,
        bankCode: undefined,
        bankName: undefined,
        cacUrl: undefined,
        isBusiness: false,
        id: 'profile-id',
        storeName: 'Example Store',
        trustReviewCount: 0,
        trusteeCount: 0,
        trustReviews: [],
        userId: 'vendor-id',
      },
    });
  });

  it('rejects product creation until vendor setup is complete', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      id: 'profile-id',
      setupCompleted: false,
    });

    await expect(
      service.createProduct(
        'vendor-id',
        {
          category: 'Fashion & Apparel',
          subCategories: [],
          specifications: {},
          name: 'Jorani air sneakers',
          quantity: 3,
          unitPrice: 134000,
          variants: [],
        },
        ['/uploads/products/shoe.png'],
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('creates an active product for a completed vendor', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'VENDOR' });
    prisma.vendorProfile.findUnique.mockResolvedValue({
      id: 'profile-id',
      setupCompleted: true,
    });
    prisma.product.create.mockResolvedValue({ id: 'product-id' });
    prisma.vendorCategory.upsert.mockResolvedValue({ id: 'category-id' });

    await service.createProduct(
      'vendor-id',
      {
        category: 'Fashion & Apparel',
        mainCategory: 'Men Fashion',
        subCategories: [],
        specifications: {},
        name: 'Jorani air sneakers',
        quantity: 3,
        unitPrice: 134000,
        variants: [{ quantity: 2, type: 'Black / 42', imageIndexes: [] }],
      },
      ['/uploads/products/shoe.png'],
    );

    expect(prisma.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        category: 'Fashion & Apparel',
        description: undefined,
        imageUrls: ['/uploads/products/shoe.png'],
        mainCategory: 'Men Fashion',
        subCategories: [],
        specifications: {},
        name: 'Jorani air sneakers',
        quantity: 3,

        unitPrice: 134000,
        variants: [
          {
            color: undefined,
            imageIndexes: [],
            quantity: 2,
            size: undefined,
            type: 'Black / 42',
          },
        ],
        vendorProfileId: 'profile-id',
      }),
    });
  });
});
