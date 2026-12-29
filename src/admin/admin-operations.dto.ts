import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class AdminTransactionsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  status?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minAmount?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxAmount?: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 25;
}

export class AdminTransactionReviewDto {
  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class CreateDeliveryPartnerDto {
  @IsIn(['AGENCY', 'RIDER'])
  type!: 'AGENCY' | 'RIDER';

  @IsString()
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;
}

export class ReviewDeliveryPartnerDto {
  @IsIn(['APPROVED', 'REJECTED'])
  status!: 'APPROVED' | 'REJECTED';

  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class ReassignDeliveryDto {
  @IsString()
  @MaxLength(100)
  riderId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  agencyId?: string;

  @IsString()
  @MaxLength(500)
  reason!: string;
}
