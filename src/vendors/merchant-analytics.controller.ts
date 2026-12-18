import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { MerchantAnalyticsQueryDto } from './dto/merchant-analytics-query.dto';
import { MerchantAnalyticsService } from './merchant-analytics.service';

@Controller('vendors/:userId/analytics')
@UseGuards(JwtAuthGuard)
export class MerchantAnalyticsController {
  constructor(private readonly analytics: MerchantAnalyticsService) {}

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
}
