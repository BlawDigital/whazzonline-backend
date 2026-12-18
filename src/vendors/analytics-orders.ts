import { createHash } from 'node:crypto';
import { normalizeOrderStatus } from '../commerce/order-status';
import type { AnalyticsOrderStatus } from './analytics.types';

const excludedStatuses = ['rejected', 'cancelled', 'canceled', 'returned', 'refunded'];

type SellerOrder = {
  status: string;
  paymentStatus: string;
  invoices: { status: string }[];
  fulfillments: { status: string }[];
};

export function analyticsStatus(status: string): AnalyticsOrderStatus {
  const normalized = normalizeOrderStatus(status);
  if (['rejected', 'returned', 'refunded'].includes(normalized))
    return 'returned_or_cancelled';
  if (normalized === 'delivered') return 'delivered';
  if (normalized === 'out_for_delivery') return 'out_for_delivery';
  if (['processing', 'ready'].includes(normalized)) return 'processing';
  return 'new';
}

export function analyticsOrderPaid(order: Pick<SellerOrder, 'invoices' | 'paymentStatus'>) {
  return order.invoices.length > 0
    ? order.invoices.some((invoice) => invoice.status === 'PAID')
    : order.paymentStatus === 'paid';
}

export function analyticsOrderEligible(order: SellerOrder) {
  return analyticsOrderPaid(order) &&
    analyticsStatus(order.fulfillments[0]?.status ?? order.status) !== 'returned_or_cancelled';
}

export function analyticsCustomerId(order: {
  id: string;
  userId: string | null;
  guestEmail: string | null;
  guestPhone: string | null;
}) {
  const guestKey = order.guestEmail?.trim().toLowerCase() || order.guestPhone?.trim() || order.id;
  return order.userId ?? `guest-${createHash('sha256').update(guestKey).digest('hex').slice(0, 24)}`;
}

/** Seller invoices and fulfillments take precedence over a mixed order's global state. */
export function paidAnalyticsOrderWhere(userId: string, endExclusive: Date) {
  return {
    createdAt: { lt: endExclusive },
    items: { some: { vendorId: userId } },
    AND: [
      {
        OR: [
          { invoices: { some: { vendorId: userId, status: 'PAID' } } },
          { invoices: { none: { vendorId: userId } }, paymentStatus: 'paid' },
        ],
      },
      {
        OR: [
          {
            fulfillments: {
              some: {
                vendorId: userId,
                status: { notIn: excludedStatuses, mode: 'insensitive' as const },
              },
            },
          },
          {
            fulfillments: { none: { vendorId: userId } },
            status: { notIn: excludedStatuses, mode: 'insensitive' as const },
          },
        ],
      },
    ],
  };
}
