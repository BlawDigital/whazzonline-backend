import { ArrayMaxSize, IsArray, IsEmail } from 'class-validator';

export class UpdateAdminReportSettingsDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsEmail({}, { each: true })
  recipients: string[];
}
