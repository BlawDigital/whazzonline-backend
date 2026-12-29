import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from 'prisma/prisma.service';
import { AdminAnalyticsService } from './admin-analytics.service';
import { AdminAuthorizationService } from './admin-authorization.service';
import { AdminOperationsService } from './admin-operations.service';
import type { UpdateAdminReportSettingsDto } from './admin-scheduled-reports.dto';
import { dueReportPeriods, reportSchedule } from './admin-report-schedule';

const SETTINGS_ID = 1;
const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 5 * 60 * 1000;
const STALE_PROCESSING_MS = 10 * 60 * 1000;
const DELIVERY_BATCH_SIZE = 20;

interface ReportSnapshot {
  generatedAt: string;
  periodType: 'DAILY' | 'WEEKLY';
  periodKey: string;
  metrics: {
    activeUsers: number;
    newUsersLast30Days: number;
    totalPurchasers?: number;
    repeatPurchaseRate: number;
    transactionCount?: number;
    paidOrders: number;
    grossMerchandiseValue: number;
    failedPaymentRate: number;
    totalDeliveries: number;
    delayedDeliveries: number;
  };
}

@Injectable()
export class AdminScheduledReportsService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AdminScheduledReportsService.name);
  private interval: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AdminAuthorizationService,
    private readonly analytics: AdminAnalyticsService,
    private readonly operations: AdminOperationsService,
  ) {}

  onModuleInit() {
    this.interval = setInterval(() => {
      void this.processDueReports();
    }, 60_000);
    void this.processDueReports();
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
  }

  async getSettings(actorUserId: string) {
    await this.authorization.assertPermission(actorUserId, 'admin:manage');
    const settings = await this.prisma.adminReportSettings.findUnique({
      where: { id: SETTINGS_ID },
    });
    return {
      recipients: settings?.recipients ?? [],
      ...reportSchedule,
      updatedAt: settings?.updatedAt ?? null,
    };
  }

  async updateSettings(
    actorUserId: string,
    dto: UpdateAdminReportSettingsDto,
  ) {
    await this.authorization.assertPermission(actorUserId, 'admin:manage');
    const recipients = [
      ...new Set(dto.recipients.map((email) => email.trim().toLowerCase())),
    ];
    const settings = await this.prisma.adminReportSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, recipients, updatedByUserId: actorUserId },
      update: { recipients, updatedByUserId: actorUserId },
    });
    await this.prisma.adminAuditEvent.create({
      data: {
        actorUserId,
        action: 'ADMIN_REPORT_RECIPIENTS_UPDATED',
        entityType: 'ADMIN_REPORT_SETTINGS',
        entityId: String(SETTINGS_ID),
        afterData: { recipients },
      },
    });
    await this.prisma.adminReportDelivery.updateMany({
      where: {
        status: 'FAILED',
        attempts: 0,
        recipients: { isEmpty: true },
      },
      data: { recipients },
    });
    await this.processDueReports();
    return {
      recipients: settings.recipients,
      ...reportSchedule,
      updatedAt: settings.updatedAt,
    };
  }

  async listDeliveries(actorUserId: string) {
    await this.authorization.assertPermission(actorUserId, 'admin:manage');
    return this.prisma.adminReportDelivery.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
      select: {
        id: true,
        scheduleType: true,
        periodKey: true,
        recipients: true,
        status: true,
        attempts: true,
        lastAttemptAt: true,
        sentAt: true,
        lastError: true,
        createdAt: true,
      },
    });
  }

  async retryDelivery(actorUserId: string, deliveryId: string) {
    await this.authorization.assertPermission(actorUserId, 'admin:manage');
    const settings = await this.prisma.adminReportSettings.findUnique({
      where: { id: SETTINGS_ID },
    });
    const delivery = await this.prisma.adminReportDelivery.findUnique({
      where: { id: deliveryId },
    });
    if (!delivery || delivery.status !== 'FAILED') {
      throw new NotFoundException('Retryable report delivery not found.');
    }
    if (!delivery.recipients.length && !settings?.recipients.length) {
      throw new ConflictException(
        'Configure at least one report recipient before retrying.',
      );
    }

    await this.prisma.adminReportDelivery.update({
      where: { id: deliveryId },
      data: {
        status: 'PENDING',
        attempts: 0,
        lastAttemptAt: null,
        lastError: null,
        recipients: delivery.recipients.length
          ? delivery.recipients
          : settings?.recipients ?? [],
      },
    });
    await this.processDueReports();
    return this.prisma.adminReportDelivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: { id: true, status: true, attempts: true, sentAt: true, lastError: true },
    });
  }

  async processDueReports(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      const settings = await this.prisma.adminReportSettings.findUnique({
        where: { id: SETTINGS_ID },
      });
      if (!settings) return;

      const duePeriods = dueReportPeriods(now);
      for (const periodKey of duePeriods.daily) {
        await this.prisma.adminReportDelivery.upsert({
          where: {
            scheduleType_periodKey: { scheduleType: 'DAILY', periodKey },
          },
          create: {
            scheduleType: 'DAILY',
            periodKey,
            recipients: settings.recipients,
          },
          update: {},
        });
      }
      for (const periodKey of duePeriods.weekly) {
        await this.prisma.adminReportDelivery.upsert({
          where: {
            scheduleType_periodKey: { scheduleType: 'WEEKLY', periodKey },
          },
          create: {
            scheduleType: 'WEEKLY',
            periodKey,
            recipients: settings.recipients,
          },
          update: {},
        });
      }

      const staleBefore = new Date(now.getTime() - STALE_PROCESSING_MS);
      await this.prisma.adminReportDelivery.updateMany({
        where: { status: 'PROCESSING', lastAttemptAt: { lt: staleBefore } },
        data: {
          status: 'FAILED',
          lastError: 'The previous delivery attempt did not finish.',
        },
      });

      if (!settings.recipients.length) {
        await this.prisma.adminReportDelivery.updateMany({
          where: {
            status: 'PENDING',
            attempts: 0,
            recipients: { isEmpty: true },
          },
          data: {
            status: 'FAILED',
            lastError: 'No report recipients are configured.',
          },
        });
        return;
      }

      const retryable = await this.prisma.adminReportDelivery.findMany({
        where: {
          status: { in: ['PENDING', 'FAILED'] },
          attempts: { lt: MAX_ATTEMPTS },
          recipients: { isEmpty: false },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: DELIVERY_BATCH_SIZE,
      });
      for (const delivery of retryable) {
        const retryDelay =
          RETRY_BASE_MS * 2 ** Math.max(0, delivery.attempts - 1);
        if (
          delivery.lastAttemptAt &&
          now.getTime() - delivery.lastAttemptAt.getTime() < retryDelay
        ) {
          continue;
        }
        await this.deliver(delivery.id, delivery.status, delivery.attempts, now);
      }
    } catch (error) {
      this.logger.error(
        `Scheduled report processing failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  private async deliver(
    deliveryId: string,
    expectedStatus: string,
    expectedAttempts: number,
    now: Date,
  ) {
    const claim = await this.prisma.adminReportDelivery.updateMany({
      where: {
        id: deliveryId,
        status: expectedStatus,
        attempts: expectedAttempts,
      },
      data: {
        status: 'PROCESSING',
        attempts: { increment: 1 },
        lastAttemptAt: now,
        lastError: null,
      },
    });
    if (!claim.count) return;

    try {
      const delivery = await this.prisma.adminReportDelivery.findUniqueOrThrow({
        where: { id: deliveryId },
      });
      const apiKey = process.env.RESEND_API_KEY?.trim();
      const from = process.env.EMAIL_FROM?.trim();
      if (!apiKey || !from) {
        throw new ServiceUnavailableException(
          'Report email delivery is not configured. Set RESEND_API_KEY and EMAIL_FROM.',
        );
      }

      let snapshot: ReportSnapshot;
      if (delivery.reportData) {
        snapshot = JSON.parse(delivery.reportData) as ReportSnapshot;
      } else {
        snapshot = await this.createSnapshot(
          delivery.scheduleType,
          delivery.periodKey,
        );
        await this.prisma.adminReportDelivery.update({
          where: { id: deliveryId },
          data: { reportData: JSON.stringify(snapshot) },
        });
      }

      const subject = `${delivery.scheduleType === 'DAILY' ? 'Daily' : 'Weekly'} Whazzonline Admin Report - ${delivery.periodKey}`;
      const { text, html } = renderReport(snapshot);
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `admin-report-${deliveryId}`,
        },
        body: JSON.stringify({
          from,
          to: delivery.recipients,
          subject,
          text,
          html,
        }),
      });
      if (!response.ok) {
        throw new ServiceUnavailableException(
          `Report email provider returned HTTP ${response.status}.`,
        );
      }
      const responseBody: unknown = await response.json();
      const providerId =
        typeof responseBody === 'object' &&
        responseBody !== null &&
        'id' in responseBody &&
        typeof responseBody.id === 'string'
          ? responseBody.id
          : null;
      await this.prisma.adminReportDelivery.update({
        where: { id: deliveryId },
        data: { status: 'SENT', sentAt: new Date(), lastError: null, providerId },
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown report delivery error.';
      await this.prisma.adminReportDelivery.update({
        where: { id: deliveryId },
        data: { status: 'FAILED', lastError: message.slice(0, 1000) },
      });
      this.logger.error(`Report delivery ${deliveryId} failed: ${message}`);
    }
  }

  private async createSnapshot(
    periodType: 'DAILY' | 'WEEKLY',
    periodKey: string,
  ): Promise<ReportSnapshot> {
    const [users, purchasers, finance, deliveries] = await Promise.all([
      this.analytics.users(),
      this.analytics.purchasers(),
      this.operations.financeSummary(),
      this.operations.deliveryMetrics(),
    ]);
    return {
      generatedAt: new Date().toISOString(),
      periodType,
      periodKey,
      metrics: {
        activeUsers: users.activeUsers,
        newUsersLast30Days: users.newUsersLast30Days,
        totalPurchasers: purchasers.totalBuyers,
        repeatPurchaseRate: purchasers.repeatPurchaseRate,
        transactionCount: finance.transactionCount,
        paidOrders: finance.paidOrders,
        grossMerchandiseValue: finance.grossMerchandiseValue,
        failedPaymentRate: finance.failedPaymentRate,
        totalDeliveries: deliveries.totalDeliveries,
        delayedDeliveries: deliveries.delayedDeliveries,
      },
    };
  }
}

function renderReport(snapshot: ReportSnapshot) {
  const { metrics } = snapshot;
  const currency = (amount: number) => `NGN ${amount.toLocaleString('en-NG')}`;
  const rows: Array<[string, string]> = [
    ['Active users', metrics.activeUsers.toLocaleString()],
    ['New users (30 days)', metrics.newUsersLast30Days.toLocaleString()],
    ['Purchasers', metrics.totalPurchasers?.toLocaleString() ?? 'Not available'],
    ['Transactions', metrics.transactionCount?.toLocaleString() ?? 'Not available'],
    ['Repeat purchase rate', `${metrics.repeatPurchaseRate.toFixed(2)}%`],
    ['Paid orders', metrics.paidOrders.toLocaleString()],
    ['Paid order GMV', currency(metrics.grossMerchandiseValue)],
    ['Failed payment rate', `${metrics.failedPaymentRate.toFixed(2)}%`],
    ['Deliveries monitored', metrics.totalDeliveries.toLocaleString()],
    ['Delayed deliveries', metrics.delayedDeliveries.toLocaleString()],
  ];
  const text = [
    `${snapshot.periodType === 'DAILY' ? 'Daily' : 'Weekly'} Whazzonline Admin Report`,
    `Scheduled period: ${snapshot.periodKey}`,
    `Generated: ${snapshot.generatedAt}`,
    '',
    'Current platform snapshot:',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    'New user count is for the last 30 days. Other values are current aggregate snapshots.',
  ].join('\n');
  const htmlRows = rows
    .map(
      ([label, value]) =>
        `<tr><th align="left" style="padding:8px;border-bottom:1px solid #e2e8f0">${label}</th><td style="padding:8px;border-bottom:1px solid #e2e8f0">${value}</td></tr>`,
    )
    .join('');
  const html = `<h1>${snapshot.periodType === 'DAILY' ? 'Daily' : 'Weekly'} Whazzonline Admin Report</h1><p>Scheduled period: ${snapshot.periodKey}<br>Generated: ${snapshot.generatedAt}</p><h2>Current platform snapshot</h2><table style="border-collapse:collapse">${htmlRows}</table><p>New user count is for the last 30 days. Other values are current aggregate snapshots.</p>`;
  return { text, html };
}
