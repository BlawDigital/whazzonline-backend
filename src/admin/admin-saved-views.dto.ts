import {
  IsDateString,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateAdminSavedViewDto {
  @IsString()
  @MaxLength(80)
  name!: string;

  @IsIn(['TRANSACTIONS', 'USERS', 'VENDORS', 'DELIVERIES'])
  entity!: 'TRANSACTIONS' | 'USERS' | 'VENDORS' | 'DELIVERIES';

  @IsObject()
  filters!: Record<string, unknown>;
}

export class AdminAuditQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  page = '1';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  pageSize = '25';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  entityType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  action?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  actor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  target?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}
