import { ensureReferralCode, referralCodeCandidates } from '../referrals/referral-code';
import { recordReferralEvent } from '../referrals/referral-events';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import { OtpService } from './otp/otp.service';
import { PrismaService } from 'prisma/prisma.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import * as bcrypt from 'bcrypt';
import { normalizePhone, phoneLookupCandidates } from './phone/normalize-phone';
import { UpdateProfileDto } from './dto/update-profile';
import { ADMIN_IDLE_TIMEOUT_MS } from './guards/admin-session.guard';
import { createHash } from 'crypto';
import { AcceptAdminInvitationDto } from './dto/accept-admin-invitation.dto';
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otpService: OtpService,
    private readonly jwtService: JwtService,
  ) { }

  private generateToken(user: {
    id: string;
    phone: string | null;
    email: string | null;
  }, adminSessionId?: string) {
    return this.jwtService.signAsync({
      sub: user.id,
      phone: user.phone,
      email: user.email,
      ...(adminSessionId ? { adminSessionId } : {}),
    });
  }

  // ============================================================
  // PHONE OTP
  // ============================================================

  async sendPhoneOtp(phone: string) {
    return this.otpService.sendPhoneOtp(phone);
  }

  async verifyPhoneOtp(phone: string, code: string) {
    const normalizedPhone = normalizePhone(phone);
    const verification = await this.otpService.verifyPhoneOtp(
      normalizedPhone,
      code,
    );
    const user = await this.prisma.user.findFirst({
      where: { phone: { in: phoneLookupCandidates(normalizedPhone) } },
      include: {
        vendorProfile: { select: { setupCompleted: true, storeName: true } },
      },
    });

    const publicUser = user ? this.toPublicUser(user) : null;
    const accessToken = user ? await this.generateToken(user) : null;

    return {
      ...verification,
      accessToken,
      user: publicUser,
    };
  }

  async sendEmailRegistrationOtp(email: string) {
    const normalizedEmail = email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (existing) {
      throw new ConflictException('An account with this email already exists.');
    }
    return this.otpService.sendEmailOtp(normalizedEmail, 'REGISTRATION');
  }

  async verifyEmailRegistrationOtp(email: string, code: string) {
    const normalizedEmail = email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (existing) {
      throw new ConflictException('An account with this email already exists.');
    }
    await this.otpService.verifyEmailOtp(normalizedEmail, code, 'REGISTRATION');
    return { message: 'Email verified successfully.', verified: true };
  }

  async requestEmailChange(userId: string, email: string) {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found.');
    if (user.email?.toLowerCase() === normalizedEmail) {
      throw new ConflictException('This is already the email on your account.');
    }
    const existing = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (existing)
      throw new ConflictException('An account with this email already exists.');
    return this.otpService.sendEmailOtp(
      normalizedEmail,
      'EMAIL_CHANGE',
      userId,
    );
  }

  async confirmEmailChange(userId: string, email: string, code: string) {
    const normalizedEmail = email.trim().toLowerCase();

    const existing = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (existing && existing.id !== userId) {
      throw new ConflictException(
        'An account with this email already exists.',
      );
    }

    const otpId = await this.otpService.verifyEmailOtp(
      normalizedEmail,
      code,
      'EMAIL_CHANGE',
      userId,
    );

    return this.prisma.$transaction(async (tx) => {
      const consumed = await tx.emailOtp.updateMany({
        where: {
          id: otpId,
          email: normalizedEmail,
          userId,
          purpose: 'EMAIL_CHANGE',
          verified: true,
          consumedAt: null,
          expiresAt: { gt: new Date() },
          attempts: { lt: 5 },
        },
        data: {
          consumedAt: new Date(),
        },
      });

      if (consumed.count !== 1) {
        throw new BadRequestException(
          'This verification code has expired or has already been used.',
        );
      }
      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: { email: normalizedEmail },
        include: {
          vendorProfile: {
            select: {
              setupCompleted: true,
              storeName: true,
            },
          },
        },
      });
      return this.toPublicUser(updatedUser);
    });
  }

  async requestPhoneChange(userId: string, phone: string) {
    const normalizedPhone = normalizePhone(phone);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found.');
    if (user.phone === normalizedPhone) {
      throw new ConflictException(
        'This is already the phone number on your account.',
      );
    }
    const existing = await this.prisma.user.findFirst({
      where: { phone: { in: phoneLookupCandidates(normalizedPhone) } },
    });
    if (existing)
      throw new ConflictException(
        'An account with this phone number already exists.',
      );
    return this.otpService.sendPhoneOtp(normalizedPhone, 'PHONE_CHANGE');
  }

  async confirmPhoneChange(userId: string, phone: string, code: string) {
    const normalizedPhone = normalizePhone(phone);
    const existing = await this.prisma.user.findFirst({
      where: { phone: { in: phoneLookupCandidates(normalizedPhone) } },
    });
    if (existing && existing.id !== userId) {
      throw new ConflictException(
        'An account with this phone number already exists.',
      );
    }
    await this.otpService.verifyPhoneOtp(normalizedPhone, code, 'PHONE_CHANGE');
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { phone: normalizedPhone },
      include: {
        vendorProfile: { select: { setupCompleted: true, storeName: true } },
      },
    });
    await this.prisma.phoneOtp.updateMany({
      where: {
        phone: normalizedPhone,
        purpose: 'PHONE_CHANGE',
        verified: true,
        consumedAt: null,
      },
      data: { consumedAt: new Date() },
    });
    return this.toPublicUser(user);
  }

  private async passwordResetAccount(email?: string, phone?: string) {
    if (Boolean(email?.trim()) === Boolean(phone?.trim())) {
      throw new BadRequestException(
        'Enter either your email address or phone number.',
      );
    }
    const contact = phone ? normalizePhone(phone) : email!.trim().toLowerCase();
    const user = phone
      ? await this.prisma.user.findFirst({
        where: { phone: { in: phoneLookupCandidates(contact) } },
      })
      : await this.prisma.user.findUnique({ where: { email: contact } });
    return { contact, user: user?.isActive === false ? null : user };
  }

  async requestPasswordReset(email?: string, phone?: string) {
    const { contact, user } = await this.passwordResetAccount(email, phone);
    if (user) {
      if (phone) await this.otpService.sendPhoneOtp(contact, 'PASSWORD_RESET');
      else
        await this.otpService.sendEmailOtp(contact, 'PASSWORD_RESET', user.id);
    }
    return {
      message:
        'If these details are linked to an account, a reset code has been sent.',
    };
  }

  async verifyPasswordReset(
    email: string | undefined,
    code: string,
    phone?: string,
  ) {
    const { contact, user } = await this.passwordResetAccount(email, phone);
    if (!user)
      throw new BadRequestException(
        'The reset code is invalid or has expired.',
      );
    if (phone)
      await this.otpService.verifyPhoneOtp(contact, code, 'PASSWORD_RESET');
    else
      await this.otpService.verifyEmailOtp(
        contact,
        code,
        'PASSWORD_RESET',
        user.id,
      );
    return { verified: true };
  }
  async resetPassword(
    email: string | undefined,
    code: string,
    password: string,
    phone?: string,
  ) {
    const { contact, user } = await this.passwordResetAccount(email, phone);

    if (!user) {
      throw new BadRequestException(
        'The reset code is invalid or has expired.',
      );
    }

    const passwordHash = await bcrypt.hash(password, 12);

    if (phone) {
      // Consume the verified Twilio phone OTP.
      await this.otpService.consumeVerifiedPhoneReset(contact, code);

      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash },
      });
    } else {
      // Consume the verified email OTP and update the password atomically.
      await this.prisma.$transaction(async (tx) => {
        const otpRecord = await tx.emailOtp.findFirst({
          where: {
            email: contact,
            userId: user.id,
            purpose: 'PASSWORD_RESET',
            verified: true,
            consumedAt: null,
            expiresAt: { gt: new Date() },
            attempts: { lt: 5 },
          },
          orderBy: { createdAt: 'desc' },
        });

        if (!otpRecord) {
          throw new BadRequestException(
            'Verify a valid reset code before updating your password.',
          );
        }

        const consumed = await tx.emailOtp.updateMany({
          where: {
            id: otpRecord.id,
            email: contact,
            userId: user.id,
            purpose: 'PASSWORD_RESET',
            verified: true,
            consumedAt: null,
            expiresAt: { gt: new Date() },
            attempts: { lt: 5 },
          },
          data: {
            consumedAt: new Date(),
          },
        });

        if (consumed.count !== 1) {
          throw new BadRequestException(
            'This reset code has expired or has already been used.',
          );
        }

        await tx.user.update({
          where: { id: user.id },
          data: { passwordHash },
        });
      });
    }

    return { message: 'Password updated successfully.' };
  }


  // ============================================================
  // REGISTER
  // ============================================================
  // ============================================================
  // REGISTER
  // ============================================================

  async register(registerDto: RegisterDto) {
    const { phone, firstName, lastName, email, registrationType, password } =
      registerDto;

    const normalizedPhone = phone ? normalizePhone(phone) : undefined;
    const normalizedEmail = email?.trim().toLowerCase();

    // At least one contact method is required
    if (!normalizedPhone && !normalizedEmail) {
      throw new ConflictException('Email or phone number is required.');
    }

    // Email registration requires a password
    // if (normalizedEmail && !password) {
    //   throw new ConflictException(
    //     'A password is required for email sign-up.',
    //   );
    // }

    // All new accounts require a password for future sign-in.
    if (!password) {
      throw new BadRequestException(
        'A password is required to create an account.',
      );
    }
    // ============================================================
    // CHECK PHONE
    // ============================================================

    if (normalizedPhone) {
      const existingPhone = await this.prisma.user.findFirst({
        where: {
          phone: {
            in: phoneLookupCandidates(normalizedPhone),
          },
        },
      });

      if (existingPhone) {
        throw new ConflictException(
          'An account with this phone number already exists.',
        );
      }
    }

    // ============================================================
    // CHECK EMAIL
    // ============================================================

    if (normalizedEmail) {
      const existingEmail = await this.prisma.user.findUnique({
        where: {
          email: normalizedEmail,
        },
      });

      if (existingEmail) {
        throw new ConflictException(
          'An account with this email already exists.',
        );
      }
    }

    // ============================================================
    // HASH PASSWORD
    // ============================================================

    const passwordHash = password ? await bcrypt.hash(password, 12) : null;

    // ============================================================
    // DETERMINE ROLE
    // ============================================================

    const roleByRegistrationType = {
      BUYER: 'CUSTOMER',
      SELLER: 'VENDOR',
      BUSINESS: 'BUSINESS',
    } as const;

    const role = roleByRegistrationType[registrationType];
    const referrer = registerDto.referralCode
      ? await this.prisma.user.findFirst({
          where: {
            referralCode: { in: referralCodeCandidates(registerDto.referralCode) },
            isActive: true,
            isVerified: true,
          },
        })
      : null;
    if (registerDto.referralCode && !referrer)
      throw new BadRequestException(
        'This referral link is invalid or no longer active.',
      );
    // A person cannot refer themselves with a second account or their own code.
    if (
      referrer &&
      ((normalizedEmail && referrer.email === normalizedEmail) ||
        (normalizedPhone && referrer.phone === normalizedPhone))
    )
      throw new BadRequestException('You cannot use your own referral code.');

    // ============================================================
    // CREATE ACCOUNT
    // ============================================================

    const user = await this.prisma.$transaction(async (tx) => {
      // Every contact supplied during registration must be verified.
      // Consume the records and create the account atomically.

      if (normalizedEmail) {
        const emailOtp = await tx.emailOtp.findFirst({
          where: {
            email: normalizedEmail,
            purpose: 'REGISTRATION',
            verified: true,
            consumedAt: null,
            expiresAt: { gt: new Date() },
            attempts: { lt: 5 },
          },
          orderBy: { createdAt: 'desc' },
        });

        if (!emailOtp) {
          throw new BadRequestException(
            'Verify your email address before creating your account.',
          );
        }

        const consumedEmailOtp = await tx.emailOtp.updateMany({
          where: {
            id: emailOtp.id,
            verified: true,
            consumedAt: null,
            expiresAt: { gt: new Date() },
            attempts: { lt: 5 },
          },
          data: { consumedAt: new Date() },
        });

        if (consumedEmailOtp.count !== 1) {
          throw new BadRequestException(
            'Your email verification has expired or has already been used.',
          );
        }
      }

      if (normalizedPhone && process.env.BYPASS_PHONE_OTP !== 'true') {
        const phoneOtp = await tx.phoneOtp.findFirst({
          where: {
            phone: normalizedPhone,
            purpose: 'REGISTRATION',
            verified: true,
            consumedAt: null,
            expiresAt: { gt: new Date() },
            attempts: { lt: 5 },
          },
          orderBy: { createdAt: 'desc' },
        });

        if (!phoneOtp) {
          throw new BadRequestException(
            'Verify your phone number before creating your account.',
          );
        }

        const consumedPhoneOtp = await tx.phoneOtp.updateMany({
          where: {
            id: phoneOtp.id,
            verified: true,
            consumedAt: null,
            expiresAt: { gt: new Date() },
            attempts: { lt: 5 },
          },
          data: { consumedAt: new Date() },
        });

        if (consumedPhoneOtp.count !== 1) {
          throw new BadRequestException(
            'Your phone verification has expired or has already been used.',
          );
        }
      }

      return tx.user.create({
        data: {
          phone: normalizedPhone,
          firstName,
          lastName,
          email: normalizedEmail,
          passwordHash,
          registrationType,
          ...(registrationType === 'BUYER' ? { buyerOnboardingStep: 0 } : {}),
          role,
          ...(referrer
            ? {
              referredBy: {
                create: {
                  referrerUserId: referrer.id,
                  refereeName:
                    [firstName, lastName].filter(Boolean).join(' ') ||
                    (registrationType === 'BUYER'
                      ? 'New customer'
                      : 'New merchant'),
                  rewardAmount: 0,
                },
              },
            }
            : {}),

          authProvider: normalizedPhone ? 'PHONE' : 'EMAIL',

          // Account verification is granted only after the supplied
          // contact details have passed OTP verification.
          isVerified: true,
          emailVerified: Boolean(normalizedEmail),
        },
      });
    });

    // The account is verified at creation, so it gets its permanent code now.
    await ensureReferralCode(this.prisma, user.id);
    if (referrer) {
      const referral = await this.prisma.referral.findUnique({
        where: { refereeUserId: user.id },
        select: { id: true },
      });
      await recordReferralEvent(this.prisma, {
        referrerUserId: referrer.id,
        referralId: referral?.id,
        type: 'SIGNED_UP',
        metadata: { registrationType },
      });
    }

    // ============================================================
    // GENERATE LOGIN TOKEN
    // ============================================================

    const accessToken = await this.generateToken(user);

    return {
      message: 'Account created successfully.',
      accessToken,
      user: this.toPublicUser(user),
    };
  }

  // ============================================================
  // LOGIN
  // ============================================================
  async login(loginDto: LoginDto) {
    const { email, phone, password } = loginDto;
    const normalizedEmail = email?.trim().toLowerCase();
    const normalizedPhone = phone ? normalizePhone(phone) : undefined;

    if (!email && !phone) {
      throw new ConflictException('Email or phone number is required.');
    }

    const user = normalizedEmail
      ? await this.prisma.user.findUnique({
        where: {
          email: normalizedEmail,
        },
        include: {
          vendorProfile: {
            select: { setupCompleted: true, storeName: true },
          },
        },
      })
      : await this.prisma.user.findFirst({
        where: {
          phone: { in: phoneLookupCandidates(normalizedPhone!) },
        },
        include: {
          vendorProfile: {
            select: { setupCompleted: true, storeName: true },
          },
        },
      });

    if (!user) {
      throw new UnauthorizedException('Invalid email/phone or password.');
    }

    if (!user.passwordHash) {
      throw new UnauthorizedException('Invalid email/phone or password.');
    }

    const passwordMatches = await bcrypt.compare(password, user.passwordHash);

    if (!passwordMatches) {
      throw new UnauthorizedException('Invalid email/phone or password.');
    }

    if (user.role === 'ADMIN') {
      if (!user.isActive) {
        throw new UnauthorizedException('Invalid email/phone or password.');
      }
      if (!user.email) {
        throw new UnauthorizedException('Administrator email is required for 2FA.');
      }
      await this.otpService.sendEmailOtp(user.email, 'ADMIN_LOGIN', user.id);
      return {
        message: 'A verification code has been sent to your administrator email.',
        requiresTwoFactor: true as const,
        email: this.maskEmail(user.email),
      };
    }

    const accessToken = await this.generateToken(user);

    return {
      message: 'Login successful.',
      accessToken,
      user: this.toPublicUser(user),
    };
  }

  async verifyAdminLogin(
    email: string,
    code: string,
    loginMetadata: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: {
        vendorProfile: { select: { setupCompleted: true, storeName: true } },
      },
    });
    if (!user || user.role !== 'ADMIN' || !user.isActive) {
      throw new UnauthorizedException('Invalid verification code.');
    }

    await this.otpService.verifyEmailOtp(
      normalizedEmail,
      code,
      'ADMIN_LOGIN',
      user.id,
    );
    await this.otpService.consumeVerifiedEmailOtp(
      normalizedEmail,
      code,
      'ADMIN_LOGIN',
      user.id,
    );

    const session = await this.prisma.adminLoginSession.create({
      data: {
        userId: user.id,
        ipAddress: loginMetadata.ipAddress ?? null,
        userAgent: loginMetadata.userAgent ?? null,
      },
    });
    const accessToken = await this.generateToken(user, session.id);
    return {
      message: 'Login successful.',
      accessToken,
      user: this.toPublicUser(user),
    };
  }

  async acceptAdminInvitation(dto: AcceptAdminInvitationDto) {
    const email = dto.email.trim().toLowerCase();
    const tokenHash = createHash('sha256').update(dto.token).digest('hex');
    const now = new Date();

    return this.prisma.$transaction(async (transaction) => {
      const invitation = await transaction.adminInvitation.findFirst({
        where: {
          email,
          tokenHash,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
        },
      });
      if (!invitation) {
        throw new UnauthorizedException(
          'This administrator invitation is invalid or expired.',
        );
      }

      const existing = await transaction.user.findUnique({ where: { email } });
      if (existing) {
        throw new ConflictException(
          'An account already uses this email. Ask a Super Admin to assign its role instead.',
        );
      }

      const claimed = await transaction.adminInvitation.updateMany({
        where: {
          id: invitation.id,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: { acceptedAt: now },
      });
      if (claimed.count !== 1) {
        throw new UnauthorizedException(
          'This administrator invitation is no longer available.',
        );
      }

      const passwordHash = await bcrypt.hash(dto.password, 12);
      const user = await transaction.user.create({
        data: {
          email,
          passwordHash,
          role: 'ADMIN',
          isActive: true,
          isVerified: true,
          emailVerified: true,
        },
        select: { id: true },
      });
      await transaction.adminRoleAssignment.create({
        data: {
          userId: user.id,
          role: invitation.role,
          assignedByUserId: invitation.createdByUserId,
        },
      });
      await transaction.adminInvitation.update({
        where: { id: invitation.id },
        data: { acceptedByUserId: user.id },
      });
      return {
        message:
          'Administrator account created. Sign in with your email and password.',
      };
    });
  }

  async logoutAdmin(userId: string, sessionId?: string) {
    if (!sessionId) return { loggedOut: true };
    await this.prisma.adminLoginSession.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { loggedOut: true };
  }

  private maskEmail(email: string) {
    const [localPart, domain] = email.split('@');
    return localPart && domain
      ? `${localPart[0]}***@${domain}`
      : 'your administrator email';
  }

  async getCurrentUser(userId: string, adminSessionId?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        vendorProfile: { select: { setupCompleted: true, storeName: true } },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    if (user.role === 'ADMIN') {
      if (!adminSessionId) {
        throw new UnauthorizedException('Admin session required. Sign in again.');
      }
      const now = new Date();
      const updated = await this.prisma.adminLoginSession.updateMany({
        where: {
          id: adminSessionId,
          userId,
          revokedAt: null,
          lastActivityAt: { gt: new Date(now.getTime() - ADMIN_IDLE_TIMEOUT_MS) },
        },
        data: { lastActivityAt: now },
      });
      if (updated.count !== 1) {
        throw new UnauthorizedException('Admin session expired. Sign in again.');
      }
    }

    return this.toPublicUser(user);
  }

  async updateProfile(userId: string, updateProfileDto: UpdateProfileDto) {
    const user = await this.prisma.user.findUnique({
      where: {
        id: userId,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    const {
      firstName,
      lastName,
      dateOfBirth,
      state,
      city,
      interests,
      buyerOnboardingStep,
    } = updateProfileDto;

    if (buyerOnboardingStep !== undefined) {
      if (buyerOnboardingStep > (user.buyerOnboardingStep ?? 0) + 1)
        throw new BadRequestException(
          'Complete the current profile step first.',
        );
      if (
        buyerOnboardingStep >= 1 &&
        (!(firstName ?? user.firstName)?.trim() ||
          !(state ?? user.state)?.trim() ||
          !(city ?? user.city)?.trim())
      )
        throw new BadRequestException('Add your name, state, and city.');
      if (buyerOnboardingStep >= 2 && !user.emailVerified)
        throw new BadRequestException('Verify your email before continuing.');
      if (buyerOnboardingStep === 4 && !interests?.length)
        throw new BadRequestException('Choose at least one shopping interest.');
    }

    let interestIds: string[] | undefined;
    if (interests !== undefined) {
      const uniqueSlugs = [
        ...new Set(
          interests.map((slug) => slug.trim().toLowerCase()).filter(Boolean),
        ),
      ];
      const interestRecords = await this.prisma.interest.findMany({
        where: {
          slug: {
            in: uniqueSlugs,
          },
        },
        select: {
          id: true,
          slug: true,
        },
      });
      if (interestRecords.length !== uniqueSlugs.length) {
        throw new BadRequestException(
          'One or more selected interests are invalid.',
        );
      }
      interestIds = interestRecords.map((interest) => interest.id);
    }

    const updatedUser = await this.prisma.user.update({
      where: {
        id: userId,
      },

      data: {
        ...(buyerOnboardingStep !== undefined &&
          (user.buyerOnboardingStep === null ||
            user.buyerOnboardingStep === undefined ||
            buyerOnboardingStep > user.buyerOnboardingStep) && {
          buyerOnboardingStep: Math.max(
            user.buyerOnboardingStep ?? 0,
            buyerOnboardingStep,
          ),
        }),
        ...(firstName !== undefined && {
          firstName: firstName.trim(),
        }),

        ...(lastName !== undefined && {
          lastName: lastName.trim(),
        }),

        ...(dateOfBirth !== undefined && {
          dateOfBirth: dateOfBirth,
        }),

        ...(state !== undefined && {
          state: state.trim(),
        }),

        ...(city !== undefined && {
          city: city.trim(),
        }),
        ...(interestIds !== undefined && {
          interests: {
            set: interestIds.map((id) => ({
              id,
            })),
          },
        }),
      },
      include: {
        interests: true,
      },
    });

    return {
      message: 'Profile updated successfully.',
      user: this.toPublicUser(updatedUser),
    };
  }

  private toPublicUser<
    T extends {
      passwordHash: unknown;
      vendorProfile?: { setupCompleted: boolean; storeName?: string } | null;
    },
  >(user: T) {
    const { passwordHash: _passwordHash, vendorProfile, ...publicUser } = user;
    void _passwordHash;
    return {
      ...publicUser,
      vendorSetupCompleted: vendorProfile?.setupCompleted ?? false,
      merchantStoreName: vendorProfile?.storeName ?? null,
    };
  }
}
