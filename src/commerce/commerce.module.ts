import { GoodsInvoicesModule } from '../invoices/goods-invoices.module';
import { Module } from '@nestjs/common';
import { ReferralsModule } from '../referrals/referrals.module';

import { CommerceController } from './commerce.controller';
import { CommerceService } from './commerce.service';
import { SellerOrdersController } from './seller-orders.controller';
import { SellerOrdersService } from './seller-orders.service';
import { DeliveryProvider, MockDeliveryProvider } from './delivery.provider';
import { GuestCheckoutController } from './guest-checkout.controller';
import { AdminOrdersController } from './admin-orders.controller';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';

@Module({
  imports: [GoodsInvoicesModule, ReferralsModule],
  exports: [SellerOrdersService],
  controllers: [
    CommerceController,
    SellerOrdersController,
    GuestCheckoutController,
    AdminOrdersController,
  ],
  providers: [
    AdminSessionGuard,
    AdminPermissionGuard,
    AdminPiiRedactionInterceptor,
    CommerceService,
    SellerOrdersService,
    { provide: DeliveryProvider, useClass: MockDeliveryProvider },
  ],
})
export class CommerceModule {}
