import {
  IsEmail,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class AdminLoginDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class AdminChallengeDto {
  @IsUUID()
  challengeId!: string;

  @IsString()
  @Matches(/^\d{6}$/)
  code!: string;
}

export class AdminChallengeIdDto {
  @IsUUID()
  challengeId!: string;
}

export class AdminPasswordResetRequestDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class AdminPasswordResetUpdateDto extends AdminChallengeDto {
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class AdminInvitationAcceptDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/i)
  token!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  password!: string;
}
