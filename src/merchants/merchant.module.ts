import { ScrollController } from './scroll.controller';
import { Module } from '@nestjs/common';
import { PrismaModule } from 'prisma/prisma.module';
import {
  MerchantController,
  MerchantPublicController,
} from './merchant.controller';
import { MerchantService } from './merchant.service';
import { ScrollEditController } from './scroll-edit.controller';
import { ScrollManagementService } from './scroll-management.service';
@Module({
  imports: [PrismaModule],
  controllers: [
    ScrollController,
    ScrollEditController,
    MerchantController,
    MerchantPublicController,
  ],
  providers: [MerchantService, ScrollManagementService],
})
export class MerchantModule {}
