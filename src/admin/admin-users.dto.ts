import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsDateString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class AdminUsersQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsIn(['all', 'buyers', 'vendors'])
  type: 'all' | 'buyers' | 'vendors' = 'all';

  @IsOptional()
  @IsIn(['all', 'active', 'suspended', 'closed'])
  status: 'all' | 'active' | 'suspended' | 'closed' = 'all';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 25;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  state?: string;

  @IsOptional()
  @IsDateString()
  createdFrom?: string;

  @IsOptional()
  @IsDateString()
  createdTo?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minSpend?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxSpend?: number;
}

export class AdminUserStatusDto {
  @IsIn(['SUSPEND', 'CLOSE', 'REACTIVATE'])
  action!: 'SUSPEND' | 'CLOSE' | 'REACTIVATE';

  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class AdminUserMessageDto {
  @IsString()
  @MaxLength(120)
  subject!: string;

  @IsString()
  @MaxLength(3000)
  message!: string;
}

export class AdminUserNotesQueryDto {
  @IsOptional()
  @IsIn([
    'Support',
    'Verification',
    'Fraud Check',
    'Follow-up',
    'Payment Issue',
  ])
  tag?: string;
}

export class AdminUserAuditQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 25;

  @IsOptional()
  @IsIn(['all', 'ACCOUNT', 'COMMUNICATION', 'NOTES'])
  category: 'all' | 'ACCOUNT' | 'COMMUNICATION' | 'NOTES' = 'all';
}

export class AdminUserOrdersQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  paymentStatus?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 10;
}

export class AdminUserSupportTicketsQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize = 10;
}

export class CreateAdminNoteDto {
  @IsIn([
    'Support',
    'Verification',
    'Fraud Check',
    'Follow-up',
    'Payment Issue',
  ])
  tag!: string;

  @IsString()
  @MaxLength(4000)
  content!: string;
}

export class UpdateAdminNoteDto {
  @IsOptional()
  @IsIn([
    'Support',
    'Verification',
    'Fraud Check',
    'Follow-up',
    'Payment Issue',
  ])
  tag?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  content?: string;
}
