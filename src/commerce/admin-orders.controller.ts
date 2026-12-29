import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { PrismaService } from 'prisma/prisma.service';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminOrderStatusDto } from './dto/admin-order.dto';
import { SellerOrdersService } from './seller-orders.service';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';

@Controller('admin/orders')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('orders:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminOrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: SellerOrdersService,
  ) {}

  private async assertAdmin(request: AuthenticatedRequest) {
    const user = await this.prisma.user.findUnique({
      where: { id: request.user.sub },
      select: { role: true, isActive: true },
    });
    if (!user?.isActive || user.role !== 'ADMIN') {
      throw new ForbiddenException('Administrator access is required.');
    }
  }

  @Get(':orderId')
  async detail(
    @Req() request: AuthenticatedRequest,
    @Param('orderId') orderId: string,
  ) {
    await this.assertAdmin(request);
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
    return order;
  }

  @Patch(':orderId/status')
  @RequireAdminPermission('orders:write')
  async status(
    @Req() request: AuthenticatedRequest,
    @Param('orderId') orderId: string,
    @Body() dto: AdminOrderStatusDto,
  ) {
    await this.assertAdmin(request);
    if (dto.status === 'rejected' && !dto.reason?.trim()) {
      throw new BadRequestException('A rejection reason is required.');
    }
    return this.orders.transition(
      dto.vendorId,
      orderId,
      dto.status,
      dto.reason,
      request.user.sub,
    );
  }
}
