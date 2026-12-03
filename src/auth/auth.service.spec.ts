
import { ConflictException, UnauthorizedException } from '@nestjs/common';

jest.mock('prisma/prisma.service', () => ({
  PrismaService: class PrismaService { },
}));

import { AuthService } from './auth.service';

describe('AuthService contact credentials', () => {
  const transaction = {
    emailOtp: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    phoneOtp: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    user: {
      create: jest.fn(),
      update: jest.fn(),
    },
  };

  const prisma = {
    $transaction: jest.fn(
      (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    ),
    emailOtp: { update: jest.fn() },
    phoneOtp: { updateMany: jest.fn() },
    user: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  };

  const otpService = {
    consumeVerifiedEmailOtp: jest.fn(),
    sendEmailOtp: jest.fn(),
    sendPhoneOtp: jest.fn(),
    verifyEmailOtp: jest.fn(),
    verifyPhoneOtp: jest.fn(),
  };

  const jwtService = {
    signAsync: jest.fn(),
  };

  const service = new AuthService(
    prisma as never,
    otpService as never,
    jwtService as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    jwtService.signAsync.mockResolvedValue('signed-access-token');
  });

  describe('registration verification', () => {
    it('creates merchant email accounts after consuming verified email OTP', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      transaction.emailOtp.findFirst.mockResolvedValue({
        id: 'email-otp-1',
        email: 'seller@example.com',
      });
      transaction.emailOtp.updateMany.mockResolvedValue({ count: 1 });

      transaction.user.create.mockResolvedValue({
        id: 'seller-email',
        phone: null,
        email: 'seller@example.com',
        role: 'VENDOR',
        registrationType: 'SELLER',
        isActive: true,
        isVerified: true,
        emailVerified: true,
      });

      const result = await service.register({
        email: 'seller@example.com',
        password: 'example-password',
        registrationType: 'SELLER',
      });

      expect(transaction.emailOtp.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            email: 'seller@example.com',
            purpose: 'REGISTRATION',
            verified: true,
            consumedAt: null,
          }),
        }),
      );

      expect(transaction.emailOtp.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'email-otp-1',
          }),
          data: expect.objectContaining({
            consumedAt: expect.any(Date),
          }),
        }),
      );

      expect(transaction.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            role: 'VENDOR',
            registrationType: 'SELLER',
            isVerified: true,
            emailVerified: true,
          }),
        }),
      );

      expect(result.accessToken).toBe('signed-access-token');
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('creates phone-only accounts after consuming verified phone OTP', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      transaction.phoneOtp.findFirst.mockResolvedValue({
        id: 'phone-otp-1',
      });
      transaction.phoneOtp.updateMany.mockResolvedValue({ count: 1 });

      transaction.user.create.mockResolvedValue({
        id: 'buyer-phone',
        phone: '+2348012345678',
        email: null,
        role: 'CUSTOMER',
        registrationType: 'BUYER',
        isActive: true,
        isVerified: true,
        emailVerified: false,
      });

      const result = await service.register({
        phone: '+2348012345678',
        password: 'example-password',
        registrationType: 'BUYER',
      });

      expect(transaction.phoneOtp.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            purpose: 'REGISTRATION',
            verified: true,
            consumedAt: null,
          }),
        }),
      );

      expect(transaction.phoneOtp.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'phone-otp-1',
          }),
        }),
      );

      expect(transaction.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            isVerified: true,
            emailVerified: false,
          }),
        }),
      );

      expect(result.accessToken).toBe('signed-access-token');
    });

    it('requires both email and phone verification when both are supplied', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue(null);

      transaction.emailOtp.findFirst.mockResolvedValue({
        id: 'email-otp-1',
      });
      transaction.emailOtp.updateMany.mockResolvedValue({ count: 1 });

      transaction.phoneOtp.findFirst.mockResolvedValue({
        id: 'phone-otp-1',
      });
      transaction.phoneOtp.updateMany.mockResolvedValue({ count: 1 });

      transaction.user.create.mockResolvedValue({
        id: 'business-1',
        phone: '+2348012345678',
        email: 'business@example.com',
        role: 'BUSINESS',
        registrationType: 'BUSINESS',
        isActive: true,
        isVerified: true,
        emailVerified: true,
      });

      await service.register({
        phone: '+2348012345678',
        email: 'business@example.com',
        password: 'example-password',
        registrationType: 'BUSINESS',
      });

      expect(transaction.emailOtp.updateMany).toHaveBeenCalledTimes(1);
      expect(transaction.phoneOtp.updateMany).toHaveBeenCalledTimes(1);
      expect(transaction.user.create).toHaveBeenCalledTimes(1);
    });

    it('rejects registration when email verification is missing', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      transaction.emailOtp.findFirst.mockResolvedValue(null);

      await expect(
        service.register({
          email: 'seller@example.com',
          password: 'example-password',
          registrationType: 'SELLER',
        }),
      ).rejects.toThrow('Verify your email address before creating your account.');

      expect(transaction.user.create).not.toHaveBeenCalled();
    });

    it('rejects registration when phone verification is missing', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      transaction.phoneOtp.findFirst.mockResolvedValue(null);

      await expect(
        service.register({
          phone: '+2348012345678',
          password: 'example-password',
          registrationType: 'BUYER',
        }),
      ).rejects.toThrow('Verify your phone number before creating your account.');

      expect(transaction.user.create).not.toHaveBeenCalled();
    });

    it('does not create an account when email OTP consumption fails', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      transaction.emailOtp.findFirst.mockResolvedValue({
        id: 'email-otp-1',
      });
      transaction.emailOtp.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.register({
          email: 'seller@example.com',
          password: 'example-password',
          registrationType: 'SELLER',
        }),
      ).rejects.toThrow(
        'Your email verification has expired or has already been used.',
      );

      expect(transaction.user.create).not.toHaveBeenCalled();
    });
  });

  it('issues a token when phone verification restores an existing user', async () => {
    otpService.verifyPhoneOtp.mockResolvedValue({
      message: 'Phone number verified successfully.',
      verified: true,
    });

    prisma.user.findFirst.mockResolvedValue({
      email: null,
      id: 'user-1',
      passwordHash: null,
      phone: '+2348012345678',
      vendorProfile: null,
    });

    const result = await service.verifyPhoneOtp('+2348012345678', '123456');

    expect(jwtService.signAsync).toHaveBeenCalledWith({
      email: null,
      phone: '+2348012345678',
      sub: 'user-1',
    });

    expect(result).toMatchObject({
      accessToken: 'signed-access-token',
      user: { id: 'user-1' },
      verified: true,
    });
  });

  it('does not send an email change code for a credential already in use', async () => {
    prisma.user.findUnique
      .mockResolvedValueOnce({ email: 'old@example.com', id: 'user-1' })
      .mockResolvedValueOnce({ id: 'user-2' });

    await expect(
      service.requestEmailChange('user-1', 'new@example.com'),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(otpService.sendEmailOtp).not.toHaveBeenCalled();
  });

  it('verifies and persists an email change before returning the public user', async () => {
    prisma.user.findUnique.mockResolvedValueOnce(null);
    otpService.verifyEmailOtp.mockResolvedValue('otp-1');

    transaction.emailOtp.updateMany.mockResolvedValue({ count: 1 });

    transaction.user.update.mockResolvedValue({
      email: 'new@example.com',
      id: 'user-1',
      passwordHash: 'hidden',
      vendorProfile: null,
    });

    const user = await service.confirmEmailChange(
      'user-1',
      'New@Example.com',
      '123456',
    );

    expect(otpService.verifyEmailOtp).toHaveBeenCalledWith(
      'new@example.com',
      '123456',
      'EMAIL_CHANGE',
      'user-1',
    );

    expect(transaction.emailOtp.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'otp-1',
          email: 'new@example.com',
          userId: 'user-1',
          purpose: 'EMAIL_CHANGE',
          verified: true,
          consumedAt: null,
        }),
        data: expect.objectContaining({
          consumedAt: expect.any(Date),
        }),
      }),
    );

    expect(transaction.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { email: 'new@example.com' },
        where: { id: 'user-1' },
      }),
    );

    expect(user).toMatchObject({
      email: 'new@example.com',
      id: 'user-1',
    });
    expect(user).not.toHaveProperty('passwordHash');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('consumes a verified password-reset OTP before replacing the hash', async () => {
  prisma.user.findUnique.mockResolvedValue({
    email: 'member@example.com',
    id: 'user-1',
  });

  transaction.emailOtp.findFirst.mockResolvedValue({
    id: 'reset-otp-1',
    email: 'member@example.com',
    userId: 'user-1',
  });

  transaction.emailOtp.updateMany.mockResolvedValue({ count: 1 });
  transaction.user.update.mockResolvedValue({ id: 'user-1' });

  await service.resetPassword(
    'member@example.com',
    '123456',
    'Valid#123',
  );

  expect(transaction.emailOtp.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        email: 'member@example.com',
        userId: 'user-1',
        purpose: 'PASSWORD_RESET',
        verified: true,
        consumedAt: null,
      }),
    }),
  );

  expect(transaction.emailOtp.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        id: 'reset-otp-1',
        userId: 'user-1',
        purpose: 'PASSWORD_RESET',
        consumedAt: null,
      }),
    }),
  );

  expect(transaction.user.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: 'user-1' },
      data: expect.objectContaining({
        passwordHash: expect.any(String),
      }),
    }),
  );

  expect(otpService.consumeVerifiedEmailOtp).not.toHaveBeenCalled();
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
});

  it('rejects an incorrect email password and never returns a session', async () => {
    prisma.user.findUnique.mockResolvedValue({
      email: 'member@example.com',
      id: 'user-1',
      passwordHash:
        '$2b$12$rGa.SrWmAXUGaoTzD86fUO2lnx9XzUcw.7efzHWttLL8vVYZ7.BgS',
      vendorProfile: null,
    });

    await expect(
      service.login({ email: 'MEMBER@example.com', password: 'Wrong#123' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: 'member@example.com' },
      }),
    );
  });
});
