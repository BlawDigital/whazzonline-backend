
import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { CommerceService } from './commerce.service';
import { GuestCheckoutDto } from './dto/guest-checkout.dto';
import { IsString, Matches } from 'class-validator';


class GuestMarketplacePaymentVerificationDto {
  @IsString()
  reference!: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  guestToken!: string;
}


@Controller('buyer')
export class GuestCheckoutController {
  constructor(private readonly commerce: CommerceService) { }

  @Post('guest-checkout')
  guestCheckout(@Body() dto: GuestCheckoutDto) {
    return this.commerce.guestCheckout(dto);
  }

  @Get('payment/verify/:reference')
  verifyPayment(@Param('reference') reference: string) {
    return this.commerce.verifyPaystackPayment(reference);
  }

  @Post('guest-payments/verify')
  verifyGuestMarketplacePayment(@Body() dto: GuestMarketplacePaymentVerificationDto,) {
    return this.commerce.verifyGuestMarketplacePayment(dto.reference, dto.guestToken,);
  }
}