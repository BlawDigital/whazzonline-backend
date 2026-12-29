import { IsOptional, IsString, MaxLength } from 'class-validator';

export class AdminScrollQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  vendor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  page = '1';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  pageSize = '25';
}
