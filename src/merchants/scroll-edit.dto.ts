import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class ScrollEditDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) title?: string;
  @IsOptional() @IsString() @MaxLength(3000) caption?: string;
  @IsOptional() @IsString() @MaxLength(400) productIds?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(86400) start?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(60) duration?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(59) cover?: number;
}
