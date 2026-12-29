import { IsEmail, IsEnum } from 'class-validator';
import { AdminAccessRole } from '../../generated/prisma/client';

export class ChangeAdminRoleDto {
  @IsEnum(AdminAccessRole)
  role: AdminAccessRole;
}

export class CreateAdminInvitationDto {
  @IsEmail()
  email: string;

  @IsEnum(AdminAccessRole)
  role: AdminAccessRole;
}
