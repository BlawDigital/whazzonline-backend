import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { MerchantAnalyticsQueryDto } from './dto/merchant-analytics-query.dto';
import { MerchantAnalyticsService } from './merchant-analytics.service';
import { CustomerAnalyticsService } from './customer-analytics.service';

@Controller('vendors/:userId/analytics')
@UseGuards(JwtAuthGuard)
export class MerchantAnalyticsController {
  constructor(
    private readonly analytics: MerchantAnalyticsService,
    private readonly customerAnalytics: CustomerAnalyticsService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Query() query: MerchantAnalyticsQueryDto,
  ) {
    if (request.user.sub !== userId) {
      throw new ForbiddenException(
        'You can only view your own store analytics.',
      );
    }
    return this.analytics.snapshot(userId, query);
  }

  @Post('customers/:customerId/conversation')
  @Header('Cache-Control', 'no-store')
  conversation(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('customerId') customerId: string,
  ) {
    if (request.user.sub !== userId) {
      throw new ForbiddenException(
        'You can only message customers of your own store.',
      );
    }
    return this.customerAnalytics.conversation(userId, customerId);
  }
}
