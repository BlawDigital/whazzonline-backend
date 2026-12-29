import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from 'prisma/prisma.module';
import { AdminAuthController } from '../auth/admin-auth.controller';
import { AdminAuthService } from '../auth/admin-auth.service';
import { AdminReferralsController } from './admin-referrals.controller';
import { AdminReferralsService } from './admin-referrals.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminAuthorizationService } from './admin-authorization.service';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';
import { AdminAnalyticsController } from './admin-analytics.controller';
import { AdminAnalyticsService } from './admin-analytics.service';
import {
  AdminDeliveriesController,
  AdminTransactionsController,
} from './admin-operations.controller';
import { AdminOperationsService } from './admin-operations.service';
import { AdminOversightController } from './admin-oversight.controller';
import { AdminOversightService } from './admin-oversight.service';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminReconciliationController } from './admin-reconciliation.controller';
import { AdminReconciliationService } from './admin-reconciliation.service';
import { AdminAccessController } from './admin-access.controller';
import { AdminAccessService } from './admin-access.service';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';
import { AdminScheduledReportsService } from './admin-scheduled-reports.service';
import { AdminOrdersController } from './admin-orders.controller';
import { AdminOrdersService } from './admin-orders.service';
import { AdminAlertsController } from './admin-alerts.controller';
import { AdminAlertsService } from './admin-alerts.service';
import { AdminVendorsController } from './admin-vendors.controller';
import { AdminVendorsService } from './admin-vendors.service';
import { AdminModerationController } from './admin-moderation.controller';
import { AdminModerationService } from './admin-moderation.service';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [
    AdminAuthController,
    AdminReferralsController,
    AdminUsersController,
    AdminAnalyticsController,
    AdminTransactionsController,
    AdminDeliveriesController,
    AdminOversightController,
    AdminReconciliationController,
    AdminAccessController,
    AdminOrdersController,
    AdminAlertsController,
    AdminVendorsController,
    AdminModerationController,
  ],
  providers: [
    AdminAuthService,
    AdminReferralsService,
    AdminUsersService,
    AdminAnalyticsService,
    AdminOperationsService,
    AdminAuthorizationService,
    AdminOversightService,
    AdminReconciliationService,
    AdminAccessService,
    AdminScheduledReportsService,
    AdminOrdersService,
    AdminAlertsService,
    AdminVendorsService,
    AdminModerationService,
    AdminPermissionGuard,
    AdminPiiRedactionInterceptor,
    AdminSessionGuard,
    JwtAuthGuard,
  ],
})
export class AdminModule {}
