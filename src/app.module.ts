import { GoodsInvoicesModule } from './invoices/goods-invoices.module';
import { SellerNotificationsModule } from './seller-notifications/seller-notifications.module';
import { MerchantModule } from './merchants/merchant.module';
import { Module } from '@nestjs/common';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from 'prisma/prisma.module';
import { VendorsModule } from './vendors/vendors.module';
import { MarketplaceModule } from './marketplace/marketplace.module';
import { WalletModule } from './wallet/wallet.module';
import { ReferralsModule } from './referrals/referrals.module';
import { CommerceModule } from './commerce/commerce.module';
import { MessagingModule } from './messaging/messaging.module';
import { IneterestsModule } from './interests/interests.module';
import { SupportModule } from './support/support.module';
import { HealthController } from './health.controller';
import { AdminModule } from './admin/admin.module';

@Module({
  controllers: [HealthController],
  imports: [
    MerchantModule,
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    PrismaModule,
    AuthModule,
    UsersModule,
    VendorsModule,
    MarketplaceModule,
    WalletModule,
    ReferralsModule,
    CommerceModule,
    GoodsInvoicesModule,
    MessagingModule,
    IneterestsModule,
    SupportModule,
    SellerNotificationsModule,
    AdminModule,
  ],
})
export class AppModule {}
