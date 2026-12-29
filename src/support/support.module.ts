import { Module } from '@nestjs/common';

import {
  AdminSupportController,
  PublicSupportController,
  SellerSupportController,
  UserSupportController,
} from './support.controller';
import { SupportService } from './support.service';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';

@Module({
  controllers: [
    SellerSupportController,
    AdminSupportController,
    PublicSupportController,
    UserSupportController,
  ],
  providers: [
    SupportService,
    AdminSessionGuard,
    AdminPermissionGuard,
    AdminPiiRedactionInterceptor,
  ],
})
export class SupportModule {}
