import { MerchantBillingService } from './merchant-billing.service';

describe('MerchantBillingService.releaseApprovedReferralRewards', () => {
  it('releases each held reward milestone once after admin approval', async () => {
    const payment = {
      id: 'payment-4',
      period: 4,
      amount: 5000,
      paidAt: new Date('2026-03-01T00:00:00.000Z'),
      reward: null as { id: string } | null,
    };
    const referral = {
      id: 'referral-1',
      status: 'PENDING',
      reviewedAt: new Date('2026-03-02T00:00:00.000Z'),
      referrer: { isActive: true, isVerified: true },
      referee: {
        isActive: true,
        isVerified: true,
        vendorProfile: { setupCompleted: true },
        merchantSubscription: { payments: [payment] },
      },
    };
    const walletUpsert = jest.fn().mockResolvedValue({ id: 'wallet-1' });
    const transactionCreate = jest
      .fn()
      .mockResolvedValue({ id: 'wallet-transaction-1' });
    const tx = {
      referral: {
        findUnique: jest.fn().mockResolvedValue({
          referrerUserId: 'referrer-1',
          refereeUserId: 'merchant-1',
          refereeName: 'Test Store',
          status: 'PENDING',
          reviewedAt: referral.reviewedAt,
          completedAt: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      subscriptionPayment: {
        findUnique: jest.fn().mockImplementation(async () => ({
          paidAt: payment.paidAt,
          amount: payment.amount,
          reward: payment.reward,
        })),
      },
      wallet: { upsert: walletUpsert },
      walletTransaction: { create: transactionCreate },
      referralReward: {
        create: jest.fn().mockImplementation(async () => {
          payment.reward = { id: 'reward-1' };
          return payment.reward;
        }),
      },
      referralAuditLog: { create: jest.fn().mockResolvedValue({}) },
      referralEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      referral: { findUnique: jest.fn().mockResolvedValue(referral) },
      $transaction: jest.fn(
        async (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      ),
    };
    const service = new MerchantBillingService(prisma as never);

    await expect(
      service.releaseApprovedReferralRewards('referral-1'),
    ).resolves.toEqual({ released: 1 });
    await expect(
      service.releaseApprovedReferralRewards('referral-1'),
    ).resolves.toEqual({ released: 0 });

    expect(walletUpsert).toHaveBeenCalledTimes(1);
    expect(transactionCreate).toHaveBeenCalledTimes(1);
    expect(tx.referralReward.create).toHaveBeenCalledTimes(1);
    expect(tx.referralAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        event: 'HELD_REWARD_RELEASED_AFTER_REVIEW',
      }),
    });
  });
});
