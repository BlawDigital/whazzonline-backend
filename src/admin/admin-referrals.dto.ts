import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const referralStatuses = [
  'COMPLETED',
  'PENDING',
  'QUALIFIED',
  'REWARDED',
  'INELIGIBLE',
  'VOIDED',
] as const;

export class AdminReferralsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsIn(referralStatuses)
  status?: (typeof referralStatuses)[number];

  @IsOptional()
  @IsIn(['all', 'flagged', 'unflagged'])
  flagged: 'all' | 'flagged' | 'unflagged' = 'all';

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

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
