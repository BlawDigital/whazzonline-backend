import {
  BadRequestException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { createHmac } from 'crypto';
import {
  AdminAuthChallengePurpose,
  AdminAuthVerificationProvider,
} from '../../generated/prisma/client';
import { AdminAuthService } from './admin-auth.service';

describe('AdminAuthService', () => {
  const transaction = {
    adminAuthChallenge: {
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    adminLoginSession: {
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    adminInvitation: {
      findFirst: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    adminRoleAssignment: {
      create: jest.fn(),
    },
    user: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  };
  const prisma = {
    $transaction: jest.fn(),
    adminAuthChallenge: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    adminLoginSession: {
      updateMany: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
  };
  const jwtService = {
    signAsync: jest.fn(),
  };
  const service = new AdminAuthService(prisma as never, jwtService as never);
  const originalEnvironment = {
    JWT_SECRET: process.env.JWT_SECRET,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN,
    TWILIO_VERIFY_SERVICE_SID: process.env.TWILIO_VERIFY_SERVICE_SID,
    OTP_TURN_ON: process.env.OTP_TURN_ON,
    NODE_ENV: process.env.NODE_ENV,
    HOST: process.env.HOST,
  };
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = 'test-admin-jwt-secret';
    process.env.RESEND_API_KEY = 'test-resend-key';
    process.env.EMAIL_FROM = 'Admin <admin@example.com>';
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_VERIFY_SERVICE_SID;
    delete process.env.OTP_TURN_ON;
    process.env.NODE_ENV = 'test';
    process.env.HOST = '127.0.0.1';
    prisma.$transaction.mockImplementation(
      (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    );
    jwtService.signAsync.mockResolvedValue('admin-access-token');
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: true, status: 200 } as Response);
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('creates an email challenge after verifying an active admin password', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@example.com',
      role: 'ADMIN',
      isActive: true,
      passwordHash: await bcrypt.hash('Admin#1234', 4),
    });
    prisma.adminAuthChallenge.findFirst.mockResolvedValue(null);
    transaction.adminAuthChallenge.updateMany.mockResolvedValue({ count: 0 });
    transaction.adminAuthChallenge.create.mockResolvedValue({});

    await expect(
      service.login({ email: 'ADMIN@example.com', password: 'Admin#1234' }),
    ).resolves.toMatchObject({
      requiresTwoFactor: true,
      email: 'a***@example.com',
    });

    expect(transaction.adminAuthChallenge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'admin-1',
          purpose: AdminAuthChallengePurpose.ADMIN_LOGIN,
          codeHash: expect.any(String),
        }),
      }),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('starts a Twilio email verification and stores no locally generated code', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'ACtest';
    process.env.TWILIO_AUTH_TOKEN = 'test-twilio-token';
    process.env.TWILIO_VERIFY_SERVICE_SID = 'VAtest';
    prisma.user.findUnique.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@example.com',
      role: 'ADMIN',
      isActive: true,
      passwordHash: await bcrypt.hash('Admin#1234', 4),
    });
    prisma.adminAuthChallenge.findFirst.mockResolvedValue(null);
    transaction.adminAuthChallenge.updateMany.mockResolvedValue({ count: 0 });
    transaction.adminAuthChallenge.create.mockResolvedValue({});

    await service.login({ email: 'admin@example.com', password: 'Admin#1234' });

    expect(transaction.adminAuthChallenge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          verificationProvider:
            AdminAuthVerificationProvider.TWILIO_VERIFY,
          codeHash: null,
        }),
      }),
    );
    const [url, options] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://verify.twilio.com/v2/Services/VAtest/Verifications',
    );
    expect(options.headers).toMatchObject({
      Authorization: `Basic ${Buffer.from('ACtest:test-twilio-token').toString('base64')}`,
    });
    expect(options.body).toEqual(
      new URLSearchParams({ To: 'admin@example.com', Channel: 'email' }),
    );
  });

  it('does not fall back to Resend when Twilio configuration is incomplete', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'ACtest';
    prisma.user.findUnique.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@example.com',
      role: 'ADMIN',
      isActive: true,
      passwordHash: await bcrypt.hash('Admin#1234', 4),
    });
    prisma.adminAuthChallenge.findFirst.mockResolvedValue(null);

    await expect(
      service.login({ email: 'admin@example.com', password: 'Admin#1234' }),
    ).rejects.toMatchObject({ status: 503 });

    expect(transaction.adminAuthChallenge.create).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not disclose or issue a challenge for invalid admin credentials', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@example.com',
      role: 'ADMIN',
      isActive: true,
      passwordHash: await bcrypt.hash('Admin#1234', 4),
    });

    await expect(
      service.login({ email: 'admin@example.com', password: 'Wrong#1234' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(prisma.adminAuthChallenge.findFirst).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts any six-digit code only in local OTP bypass mode', async () => {
    process.env.OTP_TURN_ON = 'false';
    process.env.NODE_ENV = 'development';
    process.env.HOST = '127.0.0.1';
    prisma.user.findUnique.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@example.com',
      role: 'ADMIN',
      isActive: true,
      passwordHash: await bcrypt.hash('Admin#1234', 4),
    });
    prisma.adminAuthChallenge.findFirst.mockResolvedValue(null);
    transaction.adminAuthChallenge.updateMany.mockResolvedValue({ count: 0 });
    transaction.adminAuthChallenge.create.mockResolvedValue({});
    const challenge = makeChallenge(
      AdminAuthChallengePurpose.ADMIN_LOGIN,
      '000000',
      {
        verificationProvider: AdminAuthVerificationProvider.DEV_BYPASS,
        codeHash: null,
        verifiedAt: null,
      },
    );
    prisma.adminAuthChallenge.findUnique.mockResolvedValue(challenge);
    transaction.adminLoginSession.create.mockResolvedValue({
      id: 'session-1',
    });
    transaction.adminAuthChallenge.updateMany.mockResolvedValue({ count: 1 });

    const login = await service.login({
      email: 'admin@example.com',
      password: 'Admin#1234',
    });
    await expect(
      service.verifyLogin({
        challengeId: login.challengeId,
        code: '839274',
      }),
    ).resolves.toMatchObject({ accessToken: 'admin-access-token' });

    expect(login.message).toContain('Local OTP bypass is active');
    expect(transaction.adminAuthChallenge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          verificationProvider: AdminAuthVerificationProvider.DEV_BYPASS,
          codeHash: null,
        }),
      }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses to start when OTP is disabled outside loopback development', () => {
    process.env.OTP_TURN_ON = 'false';
    process.env.NODE_ENV = 'production';
    process.env.HOST = '127.0.0.1';

    expect(() => service.onModuleInit()).toThrow(
      'OTP_TURN_ON=false is allowed only in development',
    );

    process.env.NODE_ENV = 'development';
    process.env.HOST = '0.0.0.0';
    expect(() => service.onModuleInit()).toThrow(
      'OTP_TURN_ON=false is allowed only in development',
    );
  });

  it('creates an admin session only after consuming a valid login code', async () => {
    const challenge = makeChallenge(
      AdminAuthChallengePurpose.ADMIN_LOGIN,
      '123456',
      { verifiedAt: null },
    );
    prisma.adminAuthChallenge.findUnique.mockResolvedValue(challenge);
    transaction.adminAuthChallenge.updateMany.mockResolvedValue({ count: 1 });
    transaction.adminLoginSession.create.mockResolvedValue({
      id: 'session-1',
    });

    await expect(
      service.verifyLogin({ challengeId: challenge.id, code: '123456' }),
    ).resolves.toMatchObject({
      accessToken: 'admin-access-token',
      user: { id: 'admin-1', role: 'ADMIN' },
    });

    expect(transaction.adminLoginSession.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: 'admin-1' }),
      }),
    );
    expect(jwtService.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: 'admin-1',
        adminSessionId: 'session-1',
      }),
    );
  });

  it('checks a Twilio code before creating the admin session', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'ACtest';
    process.env.TWILIO_AUTH_TOKEN = 'test-twilio-token';
    process.env.TWILIO_VERIFY_SERVICE_SID = 'VAtest';
    const challenge = makeChallenge(
      AdminAuthChallengePurpose.ADMIN_LOGIN,
      '123456',
      {
        verificationProvider: AdminAuthVerificationProvider.TWILIO_VERIFY,
        codeHash: null,
        verifiedAt: null,
      },
    );
    prisma.adminAuthChallenge.findUnique.mockResolvedValue(challenge);
    transaction.adminAuthChallenge.updateMany.mockResolvedValue({ count: 1 });
    transaction.adminLoginSession.create.mockResolvedValue({
      id: 'session-1',
    });
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: 'approved' }),
    } as Response);

    await expect(
      service.verifyLogin({ challengeId: challenge.id, code: '123456' }),
    ).resolves.toMatchObject({ accessToken: 'admin-access-token' });

    const [url, options] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://verify.twilio.com/v2/Services/VAtest/VerificationCheck',
    );
    expect(options.body).toEqual(
      new URLSearchParams({ To: 'admin@example.com', Code: '123456' }),
    );
    expect(transaction.adminLoginSession.create).toHaveBeenCalled();
  });

  it('counts an unapproved Twilio code as a failed attempt', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'ACtest';
    process.env.TWILIO_AUTH_TOKEN = 'test-twilio-token';
    process.env.TWILIO_VERIFY_SERVICE_SID = 'VAtest';
    const challenge = makeChallenge(
      AdminAuthChallengePurpose.ADMIN_LOGIN,
      '123456',
      {
        verificationProvider: AdminAuthVerificationProvider.TWILIO_VERIFY,
        codeHash: null,
        verifiedAt: null,
      },
    );
    prisma.adminAuthChallenge.findUnique.mockResolvedValue(challenge);
    prisma.adminAuthChallenge.updateMany.mockResolvedValue({ count: 1 });
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: 'pending' }),
    } as Response);

    await expect(
      service.verifyLogin({ challengeId: challenge.id, code: '000000' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.adminAuthChallenge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: challenge.id }),
        data: { attempts: { increment: 1 } },
      }),
    );
    expect(transaction.adminLoginSession.create).not.toHaveBeenCalled();
  });

  it('counts incorrect codes and does not create a session', async () => {
    const challenge = makeChallenge(
      AdminAuthChallengePurpose.ADMIN_LOGIN,
      '123456',
      { verifiedAt: null },
    );
    prisma.adminAuthChallenge.findUnique.mockResolvedValue(challenge);
    prisma.adminAuthChallenge.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.verifyLogin({ challengeId: challenge.id, code: '000000' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.adminAuthChallenge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: challenge.id }),
        data: { attempts: { increment: 1 } },
      }),
    );
    expect(transaction.adminLoginSession.create).not.toHaveBeenCalled();
  });

  it('enforces a resend cooldown for login challenges', async () => {
    const challenge = makeChallenge(
      AdminAuthChallengePurpose.ADMIN_LOGIN,
      '123456',
      { verifiedAt: null, lastSentAt: new Date() },
    );
    prisma.adminAuthChallenge.findUnique.mockResolvedValue(challenge);

    await expect(service.resendLoginCode(challenge.id)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resends a fresh code after the cooldown and resets failed attempts', async () => {
    const challenge = makeChallenge(
      AdminAuthChallengePurpose.ADMIN_LOGIN,
      '123456',
      { verifiedAt: null, attempts: 2 },
    );
    prisma.adminAuthChallenge.findUnique.mockResolvedValue(challenge);
    prisma.adminAuthChallenge.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.resendLoginCode(challenge.id),
    ).resolves.toEqual({ message: 'A new verification code has been sent.' });

    expect(prisma.adminAuthChallenge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: challenge.id }),
        data: expect.objectContaining({
          attempts: 0,
          codeHash: expect.any(String),
        }),
      }),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('verifies a reset code, updates the password, and revokes prior sessions', async () => {
    const challenge = makeChallenge(
      AdminAuthChallengePurpose.PASSWORD_RESET,
      '123456',
      { verifiedAt: null },
    );
    prisma.adminAuthChallenge.findUnique
      .mockResolvedValueOnce(challenge)
      .mockResolvedValueOnce({ ...challenge, verifiedAt: new Date() });
    prisma.adminAuthChallenge.updateMany.mockResolvedValue({ count: 1 });
    transaction.adminAuthChallenge.updateMany.mockResolvedValue({ count: 1 });
    transaction.user.update.mockResolvedValue({});
    transaction.adminLoginSession.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.verifyPasswordReset({
        challengeId: challenge.id,
        code: '123456',
      }),
    ).resolves.toEqual({ verified: true });
    await expect(
      service.updatePassword({
        challengeId: challenge.id,
        code: '123456',
        password: 'NewAdmin#1234',
      }),
    ).resolves.toMatchObject({ message: expect.stringContaining('updated') });

    expect(transaction.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'admin-1' },
        data: { passwordHash: expect.any(String) },
      }),
    );
    expect(transaction.adminLoginSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'admin-1', revokedAt: null },
      }),
    );
  });

  it('returns a generic reset response without sending mail for unknown accounts', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.requestPasswordReset('unknown@example.com'),
    ).resolves.toMatchObject({
      challengeId: expect.any(String),
      message: expect.stringContaining('If these details are linked'),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts an admin invitation and assigns the invited role', async () => {
    transaction.adminInvitation.findFirst.mockResolvedValue({
      id: 'invitation-1',
      role: 'FINANCE',
      createdByUserId: 'inviter-1',
    });
    transaction.adminInvitation.updateMany.mockResolvedValue({ count: 1 });
    transaction.adminInvitation.update.mockResolvedValue({});
    transaction.user.findUnique.mockResolvedValue(null);
    transaction.user.create.mockResolvedValue({ id: 'admin-new' });
    transaction.adminRoleAssignment.create.mockResolvedValue({});

    await expect(
      service.acceptInvitation({
        email: ' New.Admin@example.com ',
        token: 'a'.repeat(64),
        password: 'StrongAdminPassword#123',
      }),
    ).resolves.toMatchObject({
      message: expect.stringContaining('Administrator account created.'),
    });

    expect(transaction.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'new.admin@example.com',
          role: 'ADMIN',
          passwordHash: expect.any(String),
        }),
      }),
    );
    expect(transaction.adminRoleAssignment.create).toHaveBeenCalledWith({
      data: {
        userId: 'admin-new',
        role: 'FINANCE',
        assignedByUserId: 'inviter-1',
      },
    });
  });

  function makeChallenge(
    purpose: AdminAuthChallengePurpose,
    code: string,
    overrides: Record<string, unknown> = {},
  ) {
    const id = 'c8c0ce50-25e8-4a2f-92de-82f6c6d14811';
    const userId = 'admin-1';
    const codeHash = createHmac('sha256', 'test-admin-jwt-secret')
      .update(`${id}:${userId}:${purpose}:${code}`)
      .digest('hex');
    return {
      id,
      userId,
      email: 'admin@example.com',
      purpose,
      verificationProvider: AdminAuthVerificationProvider.RESEND,
      codeHash,
      expiresAt: new Date(Date.now() + 60_000),
      attempts: 0,
      verifiedAt: null,
      consumedAt: null,
      createdAt: new Date(),
      lastSentAt: new Date(Date.now() - 60_000),
      user: {
        id: userId,
        email: 'admin@example.com',
        role: 'ADMIN',
        isActive: true,
        firstName: 'Admin',
        lastName: null,
      },
      ...overrides,
    };
  }
});
