import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class AdminOrderStatusDto {
  @IsString()
  @MaxLength(80)
  vendorId!: string;

  @IsIn(['processing', 'ready', 'out_for_delivery', 'delivered', 'rejected'])
  status!: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(800)
  reason?: string;
}
