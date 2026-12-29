import { Injectable } from '@nestjs/common';
import { PrismaService } from 'prisma/prisma.service';
import { AdminOperationsService } from './admin-operations.service';

type AdminAlertSeverity = 'CRITICAL' | 'WARNING' | 'INFO';

export interface AdminSystemAlert {
  id: string;
  severity: AdminAlertSeverity;
  category: 'PAYMENT' | 'DELIVERY' | 'VENDOR';
  title: string;
  detail: string;
  createdAt: Date;
  entityId: string;
  href: string;
}

@Injectable()
export class AdminAlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly operations: AdminOperationsService,
  ) {}

  async list() {
    const [failedPayments, deliveries, vendorReviews] = await Promise.all([
      this.prisma.commerceOrder.findMany({
        where: { paymentStatus: { in: ['failed', 'FAILED'] } },
        select: {
          id: true,
          updatedAt: true,
          paymentMethod: true,
          total: true,
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: 100,
      }),
      this.operations.listDeliveries(undefined, 0, 1000),
      this.prisma.vendorProfile.findMany({
        where: { reviewStatus: { in: ['DRAFT', 'PENDING'] } },
        select: {
          id: true,
          storeName: true,
          reviewStatus: true,
          updatedAt: true,
        },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: 100,
      }),
    ]);

    const alerts: AdminSystemAlert[] = [
      ...failedPayments.map((order) => ({
        id: `payment-failure:${order.id}`,
        severity: 'WARNING' as const,
        category: 'PAYMENT' as const,
        title: `Payment failed for order ${order.id.slice(0, 8).toUpperCase()}`,
        detail: `${order.paymentMethod} payment failed. Order total: NGN ${order.total.toLocaleString()}.`,
        createdAt: order.updatedAt,
        entityId: order.id,
        href: `/orders/${encodeURIComponent(order.id)}`,
      })),
      ...deliveries
        .filter((delivery) => delivery.stuck)
        .map((delivery) => ({
          id: `delayed-delivery:${delivery.id}`,
          severity: delivery.minutesInStatus >= 240 ? ('CRITICAL' as const) : ('WARNING' as const),
          category: 'DELIVERY' as const,
          title: `Delivery delayed for order ${delivery.fulfillment.order.id.slice(0, 8).toUpperCase()}`,
          detail: `Delivery ${delivery.trackingCode} has remained in ${delivery.status.replaceAll('_', ' ')} for ${delivery.minutesInStatus} minutes.`,
          createdAt: delivery.updatedAt,
          entityId: delivery.fulfillment.order.id,
          href: `/orders/${encodeURIComponent(delivery.fulfillment.order.id)}?panel=tracking`,
        })),
      ...vendorReviews.map((vendor) => {
        const ageDays = Math.floor(
          (Date.now() - vendor.updatedAt.getTime()) / (24 * 60 * 60 * 1000),
        );
        return {
          id: `vendor-review:${vendor.id}`,
          severity:
            vendor.reviewStatus === 'PENDING' && ageDays >= 7
              ? ('WARNING' as const)
              : ('INFO' as const),
          category: 'VENDOR' as const,
          title: `${vendor.storeName} requires vendor review`,
          detail:
            vendor.reviewStatus === 'PENDING'
              ? `Vendor verification has been pending for ${ageDays} days.`
              : 'Vendor setup is still in draft and may require review.',
          createdAt: vendor.updatedAt,
          entityId: vendor.id,
          href: '/vendors',
        };
      }),
    ].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

    const counts = {
      all: alerts.length,
      critical: alerts.filter((alert) => alert.severity === 'CRITICAL').length,
      warning: alerts.filter((alert) => alert.severity === 'WARNING').length,
      info: alerts.filter((alert) => alert.severity === 'INFO').length,
    };
    return {
      alerts,
      counts: { ...counts, resolved: 0 },
      resolvedHistoryAvailable: false,
    };
  }
}
