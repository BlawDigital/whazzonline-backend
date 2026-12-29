import {
  BadRequestException,
  Controller,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Req,
  Body,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminAuthorizationService } from './admin-authorization.service';
import { AdminReconciliationService } from './admin-reconciliation.service';
import type { PaystackAmountUnit } from './paystack-report.parser';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';

interface UploadedCsv {
  buffer: Buffer;
  originalname: string;
}

@Controller('transactions/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('transactions:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminReconciliationController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly reconciliation: AdminReconciliationService,
  ) {}

  @Post('reconciliation')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  async reconcile(
    @Req() request: AuthenticatedRequest,
    @UploadedFile() file: UploadedCsv | undefined,
    @Body('amountUnit') amountUnit: PaystackAmountUnit,
    @Body('from') from: string,
    @Body('to') to: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    if (!file) throw new BadRequestException('Upload a CSV report to continue.');
    if (amountUnit !== 'major' && amountUnit !== 'minor') {
      throw new BadRequestException('Select how the CSV amount column is expressed.');
    }
    if (!file.originalname.toLowerCase().endsWith('.csv')) {
      throw new BadRequestException('Upload a CSV file.');
    }
    return this.reconciliation.reconcile(
      file.buffer.toString('utf8'),
      amountUnit,
      from,
      to,
    );
  }
}
