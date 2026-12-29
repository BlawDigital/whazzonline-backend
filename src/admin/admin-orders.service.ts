import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';
import type {
  AdminOrderContactDto,
  AdminOrdersQueryDto,
  AdminOrderStatusDto,
} from './admin-orders.dto';
import { resolveAdminDateRange } from './admin-date-range';
import type { AdminDateRangeDto } from './admin-date-range.dto';

const ORDER_TRANSITIONS: Record<string, string[]> = {
  pending: ['processing', 'rejected'],
  processing: ['ready'],
  ready: ['out_for_delivery'],
  out_for_delivery: ['delivered'],
};

function normalizeStatus(status: string) {
  switch (status.toLowerCase().replaceAll('-', '_')) {
    case 'confirmed':
    case 'new':
      return 'pending';
    case 'accepted':
      return 'processing';
    case 'ready_for_pickup':
      return 'ready';
    case 'picked_up':
    case 'in_transit':
      return 'out_for_delivery';
    case 'cancelled':
    case 'canceled':
      return 'rejected';
    default:
      return status.toLowerCase().replaceAll('-', '_');
  }
}

function aggregateOrderStatus(statuses: string[]) {
  const active = statuses.map(normalizeStatus).filter((status) => status !== 'rejected');
  if (!active.length) return 'rejected';
  if (active.every((status) => status === 'delivered')) return 'delivered';
  if (active.some((status) => status === 'pending')) return 'confirmed';
  if (active.some((status) => status === 'processing')) return 'processing';
  if (active.some((status) => status === 'ready')) return 'ready';
  return 'out_for_delivery';
}

function jsonObject(value: Prisma.JsonValue): Prisma.JsonObject {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value;
  }
  return {};
}

function normalizeOptionName(value: string) {
  const key = value.trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').toLowerCase();
  const aliases: Record<string, string> = {
    color: 'color',
    colors: 'color',
    colour: 'color',
    colours: 'color',
    size: 'size',
    sizes: 'size',
    option: 'option',
  };
  return aliases[key] ?? key;
}

function variantIndex(
  variants: Prisma.JsonObject[],
  item: {
    selectedVariants: Prisma.JsonValue;
    selectedColor: string | null;
    selectedSize: string | null;
  },
) {
  const selected: Record<string, string> = {};
  const selectedVariants = jsonObject(item.selectedVariants);
  for (const [key, value] of Object.entries(selectedVariants)) {
    if (typeof value === 'string') selected[normalizeOptionName(key)] = value.trim().toLowerCase();
  }
  if (item.selectedColor) selected.color = item.selectedColor.trim().toLowerCase();
  if (item.selectedSize) selected.size = item.selectedSize.trim().toLowerCase();
  const selection = Object.entries(selected);
  if (!selection.length) return -1;

  return variants.findIndex((variant) => {
    const options: Record<string, string> = {};
    const rawOptions = variant.options;
    if (rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)) {
      for (const [key, value] of Object.entries(rawOptions)) {
        if (typeof value === 'string') {
          options[normalizeOptionName(key)] = value.trim().toLowerCase();
        }
      }
    }
    for (const [key, value] of [
      ['color', variant.color],
      ['size', variant.size],
      ['option', variant.type],
    ] as const) {
      if (typeof value === 'string' && value) options[key] = value.trim().toLowerCase();
    }
    return (
      selection.every(([key, value]) => options[key] === value) &&
      Object.keys(options).every((key) => key in selected)
    );
  });
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character];
  });
}

@Injectable()
export class AdminOrdersService {
  private readonly logger = new Logger(AdminOrdersService.name);

  constructor(private readonly prisma: PrismaService) {}

  async summary(query: AdminDateRangeDto = {}) {
    const range = resolveAdminDateRange(query, 7);
    const createdAtRange = {
      gte: range.start,
      lt: range.endExclusive,
    };
    const [grouped, returnRequests] = await Promise.all([
      this.prisma.commerceOrder.groupBy({
        by: ['status'],
        ...(range.explicit ? { where: { createdAt: createdAtRange } } : {}),
        _count: { _all: true },
      }),
      range.explicit
        ? this.prisma.returnRequest.count({
            where: { createdAt: createdAtRange },
          })
        : this.prisma.returnRequest.count(),
    ]);
    const statusCounts: Record<string, number> = {};
    for (const row of grouped) {
      const status = normalizeStatus(row.status);
      statusCounts[status] = (statusCounts[status] ?? 0) + row._count._all;
    }

    const recent = await this.prisma.commerceOrder.findMany({
      where: { createdAt: createdAtRange },
      select: {
        createdAt: true,
        status: true,
        paymentStatus: true,
        total: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 10001,
    });
    const days = new Map<
      string,
      { orders: number; delivered: number; paidRevenue: number }
    >();
    for (let offset = 0; offset < range.dayCount; offset += 1) {
      const day = new Date(range.start);
      day.setUTCDate(day.getUTCDate() + offset);
      days.set(day.toISOString().slice(0, 10), {
        orders: 0,
        delivered: 0,
        paidRevenue: 0,
      });
    }
    for (const row of recent.slice(0, 10000)) {
      const key = row.createdAt.toISOString().slice(0, 10);
      const day = days.get(key);
      if (!day) continue;
      day.orders += 1;
      if (normalizeStatus(row.status) === 'delivered') day.delivered += 1;
      if (row.paymentStatus.toLowerCase() === 'paid') day.paidRevenue += row.total;
    }

    return {
      totalOrders: grouped.reduce((sum, row) => sum + row._count._all, 0),
      statusCounts,
      returnRequests,
      trend: [...days].map(([date, counts]) => ({ date, ...counts })),
      trendTruncated: recent.length > 10000,
    };
  }

  async list(query: AdminOrdersQueryDto) {
    if (query.from && query.to && new Date(query.from) > new Date(query.to)) {
      throw new BadRequestException('The start date must be before the end date.');
    }
    if (
      query.minAmount !== undefined &&
      query.maxAmount !== undefined &&
      query.minAmount > query.maxAmount
    ) {
      throw new BadRequestException('Minimum amount cannot exceed maximum amount.');
    }

    const conditions: Prisma.CommerceOrderWhereInput[] = [];
    if (query.status) {
      const statusValues: Record<string, string[]> = {
        pending: ['pending', 'confirmed', 'new'],
        processing: ['processing', 'accepted'],
        ready: ['ready', 'ready_for_pickup'],
        out_for_delivery: ['out_for_delivery', 'out-for-delivery', 'picked_up', 'in_transit'],
        delivered: ['delivered'],
        rejected: ['rejected', 'cancelled', 'canceled'],
      };
      conditions.push({
        status: { in: statusValues[query.status], mode: 'insensitive' },
      });
    }
    if (query.from || query.to) {
      conditions.push({
        createdAt: {
          ...(query.from ? { gte: new Date(query.from) } : {}),
          ...(query.to ? { lte: new Date(query.to) } : {}),
        },
      });
    }
    if (query.minAmount !== undefined || query.maxAmount !== undefined) {
      conditions.push({
        total: {
          ...(query.minAmount !== undefined ? { gte: query.minAmount } : {}),
          ...(query.maxAmount !== undefined ? { lte: query.maxAmount } : {}),
        },
      });
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      conditions.push({
        OR: [
          { id: { contains: search, mode: 'insensitive' } },
          { paymentReference: { contains: search, mode: 'insensitive' } },
          { user: { is: { firstName: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { lastName: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { email: { contains: search, mode: 'insensitive' } } } },
          { guestFirstName: { contains: search, mode: 'insensitive' } },
          { guestLastName: { contains: search, mode: 'insensitive' } },
          { guestEmail: { contains: search, mode: 'insensitive' } },
          { items: { some: { vendorName: { contains: search, mode: 'insensitive' } } } },
        ],
      });
    }
    const where: Prisma.CommerceOrderWhereInput = { AND: conditions };
    const [orders, total] = await this.prisma.$transaction([
      this.prisma.commerceOrder.findMany({
        where,
        select: {
          id: true,
          createdAt: true,
          status: true,
          paymentStatus: true,
          paymentMethod: true,
          total: true,
          user: {
            select: { id: true, firstName: true, lastName: true },
          },
          guestFirstName: true,
          guestLastName: true,
          items: {
            select: { vendorId: true, vendorName: true, quantity: true },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.commerceOrder.count({ where }),
    ]);

    return {
      orders: orders.map((order) => ({
        ...order,
        status: normalizeStatus(order.status),
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async detail(orderId: string) {
    const order = await this.prisma.commerceOrder.findUnique({
      where: { id: orderId },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
          },
        },
        items: true,
        fulfillments: {
          include: {
            history: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
            deliveryRequest: true,
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found.');
    return {
      ...order,
      status: normalizeStatus(order.status),
      fulfillments: order.fulfillments.map((fulfillment) => ({
        ...fulfillment,
        status: normalizeStatus(fulfillment.status),
        history: fulfillment.history.map((event) => ({
          ...event,
          status: normalizeStatus(event.status),
        })),
      })),
    };
  }

  async updateStatus(
    actorUserId: string,
    orderId: string,
    dto: AdminOrderStatusDto,
  ) {
    const reason = dto.reason?.trim();
    if (dto.status === 'rejected' && (!reason || reason.length < 3)) {
      throw new BadRequestException('Provide a rejection reason of at least 3 characters.');
    }

    let statusChanged = false;
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CommerceOrder" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.commerceOrder.findUnique({
        where: { id: orderId },
        include: { items: { where: { vendorId: dto.vendorId } } },
      });
      if (!order || !order.items.length) throw new NotFoundException('Order not found.');

      let fulfillment = await tx.sellerFulfillment.findUnique({
        where: {
          orderId_vendorId: { orderId, vendorId: dto.vendorId },
        },
      });
      if (!fulfillment) {
        const initialStatus =
          normalizeStatus(order.status) === 'pending'
            ? 'pending'
            : normalizeStatus(order.status);
        fulfillment = await tx.sellerFulfillment.create({
          data: {
            orderId,
            vendorId: dto.vendorId,
            status: initialStatus,
            history: {
              create: { status: initialStatus, actorUserId: order.userId },
            },
          },
        });
      }

      const currentStatus = normalizeStatus(fulfillment.status);
      if (currentStatus !== dto.status) {
        if (!ORDER_TRANSITIONS[currentStatus]?.includes(dto.status)) {
          throw new ConflictException(`Cannot change ${currentStatus} to ${dto.status}.`);
        }

        const invoice = await tx.goodsInvoice.findFirst({
          where: { orderId, vendorId: dto.vendorId },
        });
        if (invoice?.status === 'VOID') {
          throw new BadRequestException('This invoice has expired or was cancelled.');
        }
        if (
          invoice &&
          ['ready', 'out_for_delivery', 'delivered'].includes(dto.status) &&
          invoice.status !== 'PAID' &&
          invoice.paymentMethod !== 'pay_on_delivery'
        ) {
          throw new BadRequestException(
            'Confirm the merchant invoice payment before dispatching goods.',
          );
        }

        if (dto.status === 'rejected' && invoice && invoice.status !== 'PAID') {
          if (invoice.checkoutReference) {
            throw new BadRequestException(
              'Verify the secure checkout before rejecting this order.',
            );
          }
          await tx.goodsInvoice.update({
            where: { id: invoice.id },
            data: { status: 'VOID' },
          });
          const activeInvoices = await tx.goodsInvoice.findMany({
            where: { orderId, status: { not: 'VOID' } },
            select: { status: true, total: true, subtotal: true, deliveryFee: true },
          });
          await tx.commerceOrder.update({
            where: { id: orderId },
            data: {
              paymentStatus: !activeInvoices.length
                ? 'cancelled'
                : activeInvoices.every((entry) => entry.status === 'PAID')
                  ? 'paid'
                  : activeInvoices.some((entry) => entry.status === 'PAID')
                    ? 'partial'
                    : 'pending',
              total: activeInvoices.reduce((sum, entry) => sum + entry.total, 0),
              subtotal: activeInvoices.reduce((sum, entry) => sum + entry.subtotal, 0),
              deliveryFee: activeInvoices.reduce((sum, entry) => sum + entry.deliveryFee, 0),
            },
          });
          await this.restoreOfferAndProductStock(tx, order.items);
        }

        if (dto.status === 'processing' && !invoice) {
          const quantities = new Map<string, number>();
          for (const item of order.items) {
            quantities.set(
              item.productId,
              (quantities.get(item.productId) ?? 0) + item.quantity,
            );
          }
          for (const [productId, quantity] of [...quantities].sort(([a], [b]) =>
            a.localeCompare(b),
          )) {
            const reserved = await tx.product.updateMany({
              where: {
                id: productId,
                vendorProfile: { is: { userId: dto.vendorId } },
                status: 'ACTIVE',
                quantity: { gte: quantity },
              },
              data: { quantity: { decrement: quantity } },
            });
            if (reserved.count !== 1) {
              throw new ConflictException('Insufficient stock to accept this order.');
            }
          }
        }

        const changed = await tx.sellerFulfillment.updateMany({
          where: { id: fulfillment.id, status: fulfillment.status },
          data: {
            status: dto.status,
            rejectionReason: dto.status === 'rejected' ? reason : null,
          },
        });
        if (changed.count !== 1) {
          throw new ConflictException('The order changed. Refresh and try again.');
        }
        await tx.sellerFulfillmentEvent.create({
          data: {
            fulfillmentId: fulfillment.id,
            actorUserId,
            status: dto.status,
            reason: reason ?? null,
          },
        });
        if (dto.status === 'out_for_delivery' || dto.status === 'delivered') {
          await tx.deliveryRequest.updateMany({
            where: { fulfillmentId: fulfillment.id },
            data: {
              status: dto.status === 'delivered' ? 'delivered' : 'out_for_delivery',
            },
          });
        }

        const fulfillments = await tx.sellerFulfillment.findMany({
          where: { orderId },
          select: { status: true },
        });
        const orderStatus = aggregateOrderStatus(
          fulfillments.map((entry) => entry.status),
        );
        await tx.commerceOrder.update({
          where: { id: orderId },
          data: {
            status: orderStatus,
            completedAt: orderStatus === 'delivered' ? new Date() : null,
          },
        });
        await tx.adminAuditEvent.create({
          data: {
            actorUserId,
            action: 'ORDER_FULFILLMENT_STATUS_UPDATED',
            entityType: 'ORDER',
            entityId: orderId,
            reason: reason ?? null,
            beforeData: { fulfillmentId: fulfillment.id, status: currentStatus },
            afterData: { fulfillmentId: fulfillment.id, status: dto.status },
          },
        });
        statusChanged = true;
      }

      const trackingCode = dto.trackingCode?.trim();
      if (trackingCode) {
        const delivery = await tx.deliveryRequest.findUnique({
          where: { fulfillmentId: fulfillment.id },
          select: { id: true },
        });
        if (!delivery) {
          throw new BadRequestException(
            'Assign a delivery before adding a tracking code.',
          );
        }
        await tx.deliveryRequest.update({
          where: { id: delivery.id },
          data: { trackingCode },
        });
      }
    });

    const updatedOrder = await this.detail(orderId);
    let customerNotification: {
      status: 'sent' | 'failed' | 'not_requested';
      message: string;
    } = {
      status: 'not_requested',
      message: 'Customer email notification was not requested.',
    };
    if (dto.notifyCustomer && statusChanged) {
      try {
        const recipient = updatedOrder.user?.email ?? updatedOrder.guestEmail;
        if (!recipient) {
          throw new BadRequestException(
            'This order has no customer email address.',
          );
        }
        const statusLabel = dto.status.replaceAll('_', ' ');
        const reference = `ORD-${orderId.slice(0, 8).toUpperCase()}`;
        const text = `The status of order ${reference} has been updated to ${statusLabel}.${reason ? `\n\nNote: ${reason}` : ''}`;
        const html = `<p>The status of order <strong>${escapeHtml(reference)}</strong> has been updated to <strong>${escapeHtml(statusLabel)}</strong>.</p>${reason ? `<p>Note: ${escapeHtml(reason).replace(/\r?\n/g, '<br>')}</p>` : ''}`;
        await this.sendCustomerEmail(
          recipient,
          `Order ${reference} status update`,
          text,
          html,
          `admin-order-status-${randomUUID()}`,
        );
        customerNotification = {
          status: 'sent',
          message: 'Customer notified by email.',
        };
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : 'Customer email notification could not be sent.';
        this.logger.error(
          `Order ${orderId} was updated, but customer email notification failed.`,
          error instanceof Error ? error.stack : undefined,
        );
        customerNotification = { status: 'failed', message };
      }
    }

    return { ...updatedOrder, customerNotification };
  }

  async contactCustomer(actorUserId: string, orderId: string, dto: AdminOrderContactDto) {
    const subject = dto.subject.trim();
    const message = dto.message.trim();
    if (subject.length < 3 || message.length < 5) {
      throw new BadRequestException('Add a subject and a message before sending.');
    }
    const order = await this.prisma.commerceOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        user: { select: { email: true } },
        guestEmail: true,
      },
    });
    if (!order) throw new NotFoundException('Order not found.');
    const recipient = order.user?.email ?? order.guestEmail;
    if (!recipient) throw new BadRequestException('This order has no customer email address.');

    await this.sendCustomerEmail(
      recipient,
      `Order ${orderId}: ${subject}`,
      `Regarding order ${orderId}\n\n${message}`,
      `<p>Regarding order <strong>${escapeHtml(orderId)}</strong></p><p>${escapeHtml(message).replace(/\r?\n/g, '<br>')}</p>`,
      `admin-order-contact-${randomUUID()}`,
    );

    await this.prisma.adminAuditEvent.create({
      data: {
        actorUserId,
        action: 'ORDER_CUSTOMER_CONTACTED',
        entityType: 'ORDER',
        entityId: orderId,
        reason: subject,
      },
    });
    return { sent: true, message: 'Your message was sent to the customer.' };
  }

  private async sendCustomerEmail(
    recipient: string,
    subject: string,
    text: string,
    html: string,
    idempotencyKey: string,
  ) {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const from = process.env.EMAIL_FROM?.trim();
    if (!apiKey || !from) {
      throw new ServiceUnavailableException(
        'Customer email delivery is not configured. Set RESEND_API_KEY and EMAIL_FROM.',
      );
    }

    let response: Response;
    try {
      response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({ from, to: [recipient], subject, text, html }),
      });
    } catch (error) {
      throw new ServiceUnavailableException(
        `Customer email provider could not be reached: ${String(error)}`,
      );
    }
    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Customer email provider returned ${response.status}.`,
      );
    }
  }

  private async restoreOfferAndProductStock(
    tx: Prisma.TransactionClient,
    items: Array<{
      productId: string;
      quantity: number;
      appliedOfferId: string | null;
      selectedVariants: Prisma.JsonValue;
      selectedColor: string | null;
      selectedSize: string | null;
    }>,
  ) {
    const productIds = [...new Set(items.map((item) => item.productId))];
    for (const item of items) {
      await tx.product.updateMany({
        where: { id: item.productId },
        data: { quantity: { increment: item.quantity } },
      });
    }

    if (productIds.length) {
      const products = await tx.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, variants: true },
      });
      for (const product of products) {
        const variants = Array.isArray(product.variants)
          ? product.variants
              .filter(
                (value): value is Prisma.JsonObject =>
                  value !== null && typeof value === 'object' && !Array.isArray(value),
              )
              .map((value) => ({ ...value }))
          : [];
        let changed = false;
        for (const item of items.filter((entry) => entry.productId === product.id)) {
          const index = variantIndex(variants, item);
          if (index < 0 || typeof variants[index].quantity !== 'number') continue;
          variants[index].quantity = Number(variants[index].quantity) + item.quantity;
          changed = true;
        }
        if (changed) {
          await tx.product.update({
            where: { id: product.id },
            data: { variants: variants as Prisma.InputJsonValue },
          });
        }
      }
    }

    const offerUnits = new Map<string, number>();
    for (const item of items) {
      if (!item.appliedOfferId) continue;
      offerUnits.set(
        item.appliedOfferId,
        (offerUnits.get(item.appliedOfferId) ?? 0) + item.quantity,
      );
    }
    for (const [id, quantity] of [...offerUnits].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      await tx.offer.updateMany({
        where: { id, stockLimit: { not: null }, unitsClaimed: { gte: quantity } },
        data: { unitsClaimed: { decrement: quantity } },
      });
    }
  }
}
