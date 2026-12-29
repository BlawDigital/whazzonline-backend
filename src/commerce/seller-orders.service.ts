import { releaseOfferUnits } from '../vendors/offer-pricing';
import { addOrderToThread } from '../messaging/conversation-thread';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ReferralRewardsService } from '../referrals/referral-rewards.service';
import { PrismaService } from 'prisma/prisma.service';
import { DeliveryProvider, type DeliveryLevel } from './delivery.provider';
import { lockOrder, syncOrder, reconcileInvoicePayments } from './fulfillment';
import { normalizeOrderStatus } from './order-status';
import {
  orderNotificationSelect,
  orderNotices,
  supportReplyNotice,
  supportReplySelect,
} from './order-notifications';

const deliveryCapability = { available: true, mode: 'mock', provider: 'mock' };
const supportCapability = { available: true, liveChat: true };

type SellerOrderDb = Pick<PrismaService, 'commerceOrder' | 'sellerFulfillment'>;

function mapOrderStatusToFulfillmentStatus(status: string) {
  switch (status) {
    case 'confirmed':
    case 'pending':
      return 'pending';
    case 'processing':
      return 'processing';
    case 'ready':
      return 'ready';
    case 'picked-up':
    case 'in-transit':
    case 'out-for-delivery':
    case 'out_for_delivery':
      return 'out_for_delivery';
    case 'delivered':
      return 'delivered';
    case 'rejected':
    case 'cancelled':
      return 'rejected';
    default:
      return 'pending';
  }
}

@Injectable()
export class SellerOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly deliveryProvider: DeliveryProvider,
    @Optional() private readonly referralRewards?: ReferralRewardsService,
  ) {}

  capabilities() {
    return { delivery: deliveryCapability, support: supportCapability };
  }

  private async ensureFulfillment(
    userId: string,
    order: {
      id: string;
      status: string;
      userId: string | null;
    },
    tx: SellerOrderDb = this.prisma,
  ) {
    const existing = await tx.sellerFulfillment.findUnique({
      where: { orderId_vendorId: { orderId: order.id, vendorId: userId } },
      include: {
        history: { orderBy: { createdAt: 'asc' } },
        deliveryRequest: true,
      },
    });
    if (existing) return existing;

    const status = mapOrderStatusToFulfillmentStatus(
      normalizeOrderStatus(order.status),
    );
    const created = await tx.sellerFulfillment.upsert({
      where: { orderId_vendorId: { orderId: order.id, vendorId: userId } },
      update: {},
      create: {
        orderId: order.id,
        vendorId: userId,
        status,
        history: {
          create: {
            actorUserId: order.userId,
            status,
          },
        },
      },
      include: {
        history: { orderBy: { createdAt: 'asc' } },
        deliveryRequest: true,
      },
    });

    if (status === 'delivered') {
      await tx.commerceOrder.update({
        where: { id: order.id },
        data: { completedAt: new Date() },
      });
    }

    return created;
  }

  async list(userId: string) {
    const rows = await this.prisma.commerceOrder.findMany({
      where: { items: { some: { vendorId: userId } } },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });
    return {
      orders: await Promise.all(rows.map((row) => this.detail(userId, row.id))),
    };
  }

  async notifications(userId: string) {
    const [orders, replies] = await Promise.all([
      this.prisma.commerceOrder.findMany({
        where: { items: { some: { vendorId: userId } } },
        select: orderNotificationSelect,
        orderBy: { updatedAt: 'desc' },
        take: 100,
      }),
      this.prisma.supportMessage.findMany({
        where: {
          ticket: { ownerUserId: userId },
          senderUserId: { not: userId },
        },
        select: supportReplySelect,
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);
    const notifications = [
      ...orders.flatMap((order) => orderNotices(order, userId)),
      ...replies.map(supportReplyNotice),
    ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      notifications,
      unreadCount: notifications.filter((n) => !n.read).length,
    };
  }

  async detail(userId: string, id: string) {
    const order = await this.prisma.commerceOrder.findFirst({
      where: { id, items: { some: { vendorId: userId } } },
      include: {
        invoices: {
          where: { vendorId: userId },
          select: { id: true, status: true, total: true, paymentMethod: true },
        },
        items: { where: { vendorId: userId } },
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            avatarUrl: true,
          },
        },
        fulfillments: {
          where: { vendorId: userId },
          include: {
            history: { orderBy: { createdAt: 'asc' } },
            deliveryRequest: true,
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found.');
    const fulfillment =
      order.fulfillments[0] ??
      (await this.ensureFulfillment(
        userId,
        { id: order.id, status: order.status, userId: order.userId },
        this.prisma,
      ));
    const issues = await this.prisma.orderIssue.findMany({
      where: {
        orderId: id,
        itemId: { in: order.items.map((item) => item.id) },
      },
      orderBy: { createdAt: 'desc' },
    });
    const subtotal = order.items.reduce(
      (sum, item) => sum + item.unitPrice * item.quantity,
      0,
    );
    return {
      id,
      createdAt: order.createdAt.toISOString(),
      status: normalizeOrderStatus(fulfillment.status),
      rejectionReason: fulfillment.rejectionReason,
      displayId: order.id.slice(0, 8).toUpperCase(),

      customer: order.user
        ? {
            id: order.user.id,
            name:
              [order.user.firstName, order.user.lastName]
                .filter(Boolean)
                .join(' ') || 'Buyer',
            phone: order.user.phone,
            avatarUrl: order.user.avatarUrl,
          }
        : {
            id: undefined,
            name:
              [order.guestFirstName, order.guestLastName]
                .filter(Boolean)
                .join(' ') || 'Guest',
            phone: order.guestPhone,
            avatarUrl: null,
          },

      deliveryAddress: order.deliveryAddress,
      items: order.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        name: item.name,
        imageUrl: item.imageUri,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        variant:
          [
            item.selectedColor,
            item.selectedSize,
            ...Object.values(item.selectedVariants as Record<string, string>),
          ]
            .filter(Boolean)
            .join(' · ') || undefined,
      })),
      subtotal,
      total: order.invoices[0]?.total ?? subtotal,
      invoiceId: order.invoices[0]?.id,
      paymentMethod: order.invoices[0]?.paymentMethod ?? order.paymentMethod,
      paymentStatus:
        order.invoices[0]?.status === 'PAID'
          ? 'paid'
          : order.paymentStatus === 'paid'
            ? 'paid'
            : 'pending',
      latitude: order.latitude,
      longitude: order.longitude,
      history: fulfillment.history.map((event) => ({
        ...event,
        status: normalizeOrderStatus(event.status),
      })),
      issues,
      deliveryRequest: fulfillment.deliveryRequest,
      ...this.capabilities(),
    };
  }

  async transition(
    userId: string,
    id: string,
    status: string,
    reason?: string,
    actorUserId = userId,
  ) {
    if (status === 'rejected' && (!reason?.trim() || reason.trim().length < 3))
      throw new BadRequestException('Give a rejection reason.');
    await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, id);
      const order = await tx.commerceOrder.findFirst({
        where: { id, items: { some: { vendorId: userId } } },
        include: { items: { where: { vendorId: userId } } },
      });
      if (!order) throw new NotFoundException('Order not found.');
      const current = await this.ensureFulfillment(
        userId,
        { id: order.id, status: order.status, userId: order.userId },
        tx,
      );
      const currentStatus = normalizeOrderStatus(current.status);
      if (currentStatus === status) {
        if (status === 'rejected' && current.rejectionReason !== reason?.trim())
          throw new ConflictException(
            'This order was already rejected with another reason.',
          );
        return;
      }
      const allowed: Record<string, string[]> = {
        pending: ['processing', 'rejected'],
        processing: ['ready'],
        ready: ['out_for_delivery'],
        out_for_delivery: ['delivered'],
      };
      if (!allowed[currentStatus]?.includes(status))
        throw new ConflictException(
          `Cannot change ${currentStatus} to ${status}.`,
        );
      const invoice = await tx.goodsInvoice.findFirst({
        where: { orderId: id, vendorId: userId },
      });
      if (invoice?.status === 'VOID')
        throw new BadRequestException(
          'The invoice has expired or was cancelled. Create a new invoice.',
        );
      if (
        invoice &&
        ['ready', 'out_for_delivery', 'delivered'].includes(status) &&
        invoice.status !== 'PAID' &&
        invoice.paymentMethod !== 'pay_on_delivery'
      )
        throw new BadRequestException(
          'Confirm the merchant invoice payment before dispatching goods.',
        );
      if (status === 'rejected' && invoice && invoice.status !== 'PAID') {
        if (invoice.checkoutReference)
          throw new BadRequestException(
            'Verify the secure checkout before rejecting this order.',
          );
        await tx.goodsInvoice.update({
          where: { id: invoice.id },
          data: { status: 'VOID' },
        });
        await reconcileInvoicePayments(tx, id);
        await releaseOfferUnits(tx, order.items);
        for (const item of order.items)
          await tx.product.updateMany({
            where: { id: item.productId },
            data: { quantity: { increment: item.quantity } },
          });
      }
      if (status === 'processing' && !invoice) {
        const quantities = new Map<string, number>();
        for (const item of order.items)
          quantities.set(
            item.productId,
            (quantities.get(item.productId) ?? 0) + item.quantity,
          );
        // Stable order avoids deadlocks when two orders contain the same products.
        for (const [productId, quantity] of [...quantities].sort(([a], [b]) =>
          a.localeCompare(b),
        )) {
          const reserved = await tx.product.updateMany({
            where: {
              id: productId,
              vendorProfile: { userId },
              status: 'ACTIVE',
              quantity: { gte: quantity },
            },
            data: { quantity: { decrement: quantity } },
          });
          if (reserved.count !== 1)
            throw new ConflictException(
              'Insufficient stock to accept this order.',
            );
        }
      }
      const changed = await tx.sellerFulfillment.updateMany({
        where: { id: current.id, status: current.status },
        data: {
          status,
          rejectionReason: status === 'rejected' ? reason!.trim() : null,
        },
      });
      if (changed.count !== 1)
        throw new ConflictException(
          'The order changed. Refresh and try again.',
        );
      await tx.sellerFulfillmentEvent.create({
        data: {
          fulfillmentId: current.id,
          actorUserId,
          status,
          reason: status === 'rejected' ? reason!.trim() : null,
        },
      });
      if (status === 'out_for_delivery' || status === 'delivered') {
        await tx.deliveryRequest.updateMany({
          where: { fulfillmentId: current.id },
          data: {
            status: status === 'delivered' ? 'delivered' : 'out_for_delivery',
          },
        });
      }
      await syncOrder(tx, id);
      if (status === 'processing' && order.userId) {
        const vendor = await tx.vendorProfile.findUnique({
          where: { userId },
          select: { id: true },
        });
        if (vendor)
          await addOrderToThread(tx, order.userId, vendor.id, userId, id);
      }
    });
    if (status === 'delivered')
      await this.referralRewards?.onOrderDelivered(id);
    return this.detail(userId, id);
  }

  async delivery(userId: string, id: string) {
    const order = await this.detail(userId, id);
    const quotes = this.deliveryProvider.quotes().map((quote) => ({
      id: quote.serviceLevel,
      name:
        quote.serviceLevel === 'priority'
          ? 'Priority Express'
          : 'Standard Delivery',
      description:
        quote.mode === 'mock' ? 'Simulated courier for testing' : undefined,
      etaLabel: `ETA: ${quote.etaMinutes} mins`,
      price: quote.fee,
      currency: 'NGN',
    }));
    const request = order.deliveryRequest;
    return {
      ...deliveryCapability,
      status: request?.status ?? order.status,
      statusLabel: request
        ? request.status.replace(/_/g, ' ')
        : 'Delivery not requested',
      etaLabel: request ? `Arriving in about ${request.etaMinutes} mins` : null,
      coordinates: request
        ? { latitude: order.latitude, longitude: order.longitude }
        : null,
      updatedAt: request?.updatedAt?.toISOString?.() ?? null,
      timeline: order.history,
      request,
      quotes,
    };
  }

  async requestDelivery(
    userId: string,
    id: string,
    serviceLevel: DeliveryLevel,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, id);
      const order = await tx.commerceOrder.findFirst({
        where: { id, items: { some: { vendorId: userId } } },
        include: {
          fulfillments: {
            where: { vendorId: userId },
            include: { deliveryRequest: true },
          },
        },
      });
      if (!order) throw new NotFoundException('Order not found.');
      const fulfillment =
        order.fulfillments[0] ??
        (await this.ensureFulfillment(userId, order, tx));
      if (
        !['processing', 'ready', 'out_for_delivery'].includes(
          normalizeOrderStatus(fulfillment.status),
        )
      ) {
        throw new ConflictException(
          'Accept and prepare the order before requesting delivery.',
        );
      }
      if (fulfillment.deliveryRequest) {
        if (fulfillment.deliveryRequest.serviceLevel !== serviceLevel) {
          throw new ConflictException(
            'A delivery request already exists for this order.',
          );
        }
        return;
      }
      const booking = this.deliveryProvider.book(fulfillment.id, serviceLevel);
      await tx.deliveryRequest.create({
        data: {
          fulfillmentId: fulfillment.id,
          provider: booking.provider,
          serviceLevel: booking.serviceLevel,
          status: booking.status,
          fee: booking.fee,
          etaMinutes: booking.etaMinutes,
          trackingCode: booking.trackingCode,
          rider: booking.rider,
        },
      });
    });
    return this.delivery(userId, id);
  }

  async createDispute(
    userId: string,
    orderId: string,
    reason: string,
    description: string,
    evidenceUrls: string[],
  ) {
    const order = await this.prisma.commerceOrder.findFirst({
      where: { id: orderId, items: { some: { vendorId: userId } } },
      include: { items: { where: { vendorId: userId }, take: 1 } },
    });
    if (!order || !order.items[0])
      throw new NotFoundException('Order not found.');
    return this.prisma.$transaction(async (tx) => {
      const issue = await tx.orderIssue.create({
        data: {
          userId,
          orderId,
          itemId: order.items[0].id,
          type: reason.trim(),
          description: description.trim(),
          replies: evidenceUrls.length
            ? {
                create: {
                  authorUserId: userId,
                  text: description.trim(),
                  evidenceUrls,
                },
              }
            : undefined,
        },
        include: { replies: { orderBy: { createdAt: 'asc' } } },
      });
      const ticket = await tx.supportTicket.create({
        data: {
          ownerUserId: userId,
          orderId,
          category: 'Order dispute',
          subject:
            `Order #${orderId.slice(0, 8).toUpperCase()}: ${reason.trim()}`.slice(
              0,
              160,
            ),
          messages: {
            create: {
              senderUserId: userId,
              senderRole: 'seller',
              text: `${description.trim()}${evidenceUrls.length ? '\nEvidence:\n' + evidenceUrls.join('\n') : ''}`,
            },
          },
        },
        select: { id: true },
      });
      return { ...issue, supportTicketId: ticket.id };
    });
  }

  async customerConversation(userId: string, orderId: string) {
    const [order, vendor] = await Promise.all([
      this.prisma.commerceOrder.findFirst({
        where: { id: orderId, items: { some: { vendorId: userId } } },
        select: { userId: true },
      }),
      this.prisma.vendorProfile.findUnique({
        where: { userId },
        select: { id: true },
      }),
    ]);
    if (!order || !vendor)
      throw new NotFoundException('Order or seller profile not found.');

    if (!order.userId) {
      throw new ConflictException(
        'Guest orders do not have an account conversation.',
      );
    }

    const conversation = await this.prisma.$transaction((tx) =>
      addOrderToThread(tx, order.userId!, vendor.id, userId, orderId),
    );
    return { id: conversation.id };
  }
}
