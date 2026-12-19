import { Module } from '@nestjs/common';

import { VendorsController } from './vendors.controller';
import { SharingController } from '../sharing/sharing.controller';
import { StoreCommunityService } from './store-community.service';
import { VendorsService } from './vendors.service';
import { MerchantAnalyticsController } from './merchant-analytics.controller';
import { MerchantAnalyticsService } from './merchant-analytics.service';
import { CustomerAnalyticsService } from './customer-analytics.service';

@Module({
  controllers: [
    VendorsController,
    SharingController,
    MerchantAnalyticsController,
  ],
  providers: [
    VendorsService,
    StoreCommunityService,
    MerchantAnalyticsService,
    CustomerAnalyticsService,
  ],
})
export class VendorsModule {}
