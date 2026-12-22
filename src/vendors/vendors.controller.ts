import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Query,
  Post,
  Patch,
  Put,
  UploadedFiles,
  Req,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor, FilesInterceptor, } from '@nestjs/platform-express';

import { CreateVendorProductDto } from './dto/create-vendor-product.dto';
import { BulkVendorProductDto } from './dto/bulk-vendor-product.dto';
import { CreateVendorWithdrawalDto } from './dto/create-vendor-withdrawal.dto';
import { StoreCommunityService } from './store-community.service';
import {
  StoreCommunityQueryDto,
  ReviewVoteDto,
} from './dto/store-community.dto';
import { CreateOfferDto } from './dto/create-offer.dto';
import { UpdateOfferDto } from './dto/update-offer.dto';
import { ResolveVendorBankDto, SaveVendorBankDto } from './dto/save-vendor-bank.dto';
import { SaveVendorProfileDto } from './dto/save-vendor-profile.dto';
import { SubmitVendorProfileDto } from './dto/submit-vendor-profile.dto';
import { UpdateStorefrontContentDto } from './dto/update-storefront-content.dto';
import { UpdateVendorProductDto } from './dto/update-vendor-product.dto';
import {
  publicVendorUploadUrl,
  removeUploadedFiles,
  vendorUploadOptions,
} from './vendor-upload.config';
import { VendorUploadSizeFilter } from './vendor-upload.filter';
import { VendorsService } from './vendors.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import {
  productUploadOptions,
  productMediaUploadOptions,
  publicProductUploadUrl,
  removeProductUploads,
} from './product-upload.config';

type IdentityFiles = {
  banner?: Express.Multer.File[];
  cac?: Express.Multer.File[];
  logo?: Express.Multer.File[];
};

@Controller('vendors')
export class VendorsController {
  constructor(
    private readonly vendorsService: VendorsService,
    private readonly community: StoreCommunityService,
  ) { }

  @Get('banks')
  @UseGuards(JwtAuthGuard)
  payoutBanks() {
    return this.vendorsService.payoutBanks();
  }

  @Post(':userId/bank/resolve')
  @UseGuards(JwtAuthGuard)
  resolveBank(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: ResolveVendorBankDto,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.resolveVendorBank(userId, dto.bankCode, dto.accountNumber);
  }

  @Get(':userId/profile')
  @UseGuards(JwtAuthGuard)
  findProfile(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.findProfile(userId);
  }

  @Get(':userId/storefront')
  findStorefront(@Param('userId') userId: string) {
    return this.vendorsService.findStorefront(userId);
  }

  @Get(':userId/cac-download')
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'no-store')
  cacDownload(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.cacDownload(userId);
  }

  @Get(':userId/manage-storefront')
  @UseGuards(JwtAuthGuard)
  manageStorefront(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.findStorefront(userId, true);
  }

  @Get(':userId/reviews')
  @UseGuards(JwtAuthGuard)
  reviews(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Query() query: StoreCommunityQueryDto,
  ) {
    return this.community.reviews(userId, query, request.user.sub);
  }

  @Get(':userId/trustees')
  trustees(
    @Param('userId') userId: string,
    @Query() query: StoreCommunityQueryDto,
  ) {
    return this.community.trustees(userId, query);
  }

  @Post(':userId/reviews/:reviewId/vote')
  @UseGuards(JwtAuthGuard)
  vote(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('reviewId') reviewId: string,
    @Body() dto: ReviewVoteDto,
  ) {
    return this.community.vote(userId, reviewId, request.user.sub, dto.helpful);
  }

  @Get(':userId/products')
  findProducts(@Param('userId') userId: string) {
    return this.vendorsService.findProducts(userId);
  }

  @Get(':userId/trust-reviews')
  findTrustReviews(@Param('userId') userId: string) {
    return this.vendorsService.findTrustReviews(userId);
  }

  @Get(':userId/finance')
  @UseGuards(JwtAuthGuard)
  finance(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.finance(userId);
  }

  @Post(':userId/finance/withdrawals')
  @UseGuards(JwtAuthGuard)
  withdraw(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: CreateVendorWithdrawalDto,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.requestWithdrawal(userId, dto.amount);
  }

  @Post(':userId/products')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'images', maxCount: 5 },
        { name: 'video', maxCount: 1 },
      ],
      productMediaUploadOptions,
    ),
  )
  async createProduct(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: CreateVendorProductDto,
    @UploadedFiles()
    files: { images?: Express.Multer.File[]; video?: Express.Multer.File[] },
  ) {
    const all = Object.values(files ?? {}).flat();
    if (request.user.sub !== userId) {
      await removeProductUploads(all);
      throw new ForbiddenException('You can only manage your own products.');
    }
    const images = files?.images ?? [];
    if (images.length === 0) {
      await removeProductUploads(all);
      throw new BadRequestException('Add at least one product image.');
    }

    try {
      return await this.vendorsService.createProduct(
        userId,
        dto,
        images.map(publicProductUploadUrl),
        files?.video?.[0]?.path,
      );
    } catch (error) {
      await removeProductUploads(all);
      throw error;
    }
  }

  @Get(':userId/offers')
  @UseGuards(JwtAuthGuard)
  findOffers(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    if (request.user.sub !== userId)
      throw new ForbiddenException('You can only view your own offers.');
    return this.vendorsService.findOffers(userId);
  }

  @Post(':userId/offers')
  @UseGuards(JwtAuthGuard)
  createOffer(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: CreateOfferDto,
  ) {
    if (request.user.sub !== userId)
      throw new ForbiddenException('You can only manage your own offers.');
    return this.vendorsService.createOffer(userId, dto);
  }

  @Put(':userId/offers/:offerId')
  @UseGuards(JwtAuthGuard)
  updateDraftOffer(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('offerId') offerId: string,
    @Body() dto: CreateOfferDto,
  ) {
    if (request.user.sub !== userId)
      throw new ForbiddenException('You can only manage your own offers.');
    return this.vendorsService.createOffer(userId, dto, offerId);
  }

  @Patch(':userId/offers/:offerId')
  @UseGuards(JwtAuthGuard)
  updateOffer(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() dto: UpdateOfferDto,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.updateOffer(userId, offerId, dto);
  }

  @Post(':userId/offers/:offerId/end')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  endOffer(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('offerId', ParseUUIDPipe) offerId: string,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.endOffer(userId, offerId);
  }

  @Post(':userId/offers/media')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FilesInterceptor('images', 5, productUploadOptions))
  async uploadOfferMedia(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @UploadedFiles() files: Express.Multer.File[] = [],
  ) {
    try {
      if (request.user.sub !== userId)
        throw new ForbiddenException('You can only manage your own offers.');
      await this.vendorsService.findOffers(userId);
      if (!files.length)
        throw new BadRequestException('Choose an offer photo.');
      return { urls: files.map(publicProductUploadUrl) };
    } catch (error) {
      await removeProductUploads(files);
      throw error;
    }
  }

  @Patch(':userId/products/bulk')
  @UseGuards(JwtAuthGuard)
  bulkUpdateProducts(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: BulkVendorProductDto,
  ) {
    if (request.user.sub !== userId)
      throw new ForbiddenException('You can only manage your own products.');
    return this.vendorsService.bulkUpdateProducts(userId, dto);
  }

  @Patch(':userId/products/:productId')
  @UseGuards(JwtAuthGuard)
  updateProduct(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('productId') productId: string,
    @Body() dto: UpdateVendorProductDto,
  ) {
    if (request.user.sub !== userId)
      throw new ForbiddenException('You can only manage your own products.');
    return this.vendorsService.updateProduct(userId, productId, dto);
  }

  @Post(':userId/products/:productId/archive')
  @UseGuards(JwtAuthGuard)
  archiveProduct(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('productId') productId: string,
  ) {
    if (request.user.sub !== userId)
      throw new ForbiddenException('You can only manage your own products.');
    return this.vendorsService.archiveProduct(userId, productId);
  }

  @Post(':userId/products/:productId/activate')
  @UseGuards(JwtAuthGuard)
  activateProduct(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('productId') productId: string,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.activateProduct(userId, productId);
  }

  @Delete(':userId/products/:productId')
  @UseGuards(JwtAuthGuard)
  deleteProduct(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('productId') productId: string,
  ) {
    if (request.user.sub !== userId)
      throw new ForbiddenException('You can only manage your own products.');
    return this.vendorsService.deleteProduct(userId, productId);
  }

  @Patch(':userId/storefront')
  @UseGuards(JwtAuthGuard)
  updateStorefront(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: UpdateStorefrontContentDto,
  ) {
    if (request.user.sub !== userId)
      throw new ForbiddenException('You can only manage your own storefront.');
    return this.vendorsService.updateStorefront(userId, dto);
  }

  @Put(':userId/profile')
  @UseGuards(JwtAuthGuard)
  saveProfile(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: SaveVendorProfileDto,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.saveProfile(userId, dto);
  }

  @Post(':userId/representative-photo')
  @UseGuards(JwtAuthGuard)
  @UseFilters(VendorUploadSizeFilter)
  @UseInterceptors(
    FileFieldsInterceptor(
      [{ name: 'photo', maxCount: 1 }],
      vendorUploadOptions,
    ),
  )
  async saveRepresentativePhoto(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @UploadedFiles() files: { photo?: Express.Multer.File[] },
  ) {
    const uploaded = files?.photo ?? [];
    if (request.user.sub !== userId) {
      await removeUploadedFiles(uploaded);
      throw new ForbiddenException(
        'You can only manage your own representative photo.',
      );
    }
    const photo = uploaded[0];
    if (!photo)
      throw new BadRequestException('Select a representative photo to upload.');
    try {
      return await this.vendorsService.saveRepresentativePhoto(
        userId,
        publicVendorUploadUrl(photo),
      );
    } catch (error) {
      await removeUploadedFiles(uploaded);
      throw error;
    }
  }

  @Post(':userId/identity')
  @UseGuards(JwtAuthGuard)
  @UseFilters(VendorUploadSizeFilter)
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'logo', maxCount: 1 },
        { name: 'banner', maxCount: 1 },
        { name: 'cac', maxCount: 1 },
      ],
      vendorUploadOptions,
    ),
  )
  async saveIdentity(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @UploadedFiles() files: IdentityFiles,
  ) {
    if (request.user.sub !== userId) {
      await removeUploadedFiles(Object.values(files ?? {}).flat());
      throw new ForbiddenException(
        'You can only manage your own store identity.',
      );
    }
    const logo = files?.logo?.[0];
    const banner = files?.banner?.[0];
    const cac = files?.cac?.[0];
    if (!logo && !banner && !cac) {
      throw new BadRequestException('Select a store image or CAC document to upload.');
    }

    const uploaded = [logo, banner, cac].filter(
      Boolean,
    ) as Express.Multer.File[];
    try {
      return await this.vendorsService.saveIdentity(userId, {
        bannerUrl: banner ? publicVendorUploadUrl(banner) : undefined,
        cacUrl: cac ? publicVendorUploadUrl(cac) : undefined,
        logoUrl: logo ? publicVendorUploadUrl(logo) : undefined,
      });
    } catch (error) {
      await removeUploadedFiles(uploaded);
      throw error;
    }
  }

  @Put(':userId/bank')
  @UseGuards(JwtAuthGuard)
  saveBank(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: SaveVendorBankDto,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.saveBank(userId, dto);
  }
  @Post(':userId/wallet/paystack/connect')
  @UseGuards(JwtAuthGuard)
  connectPaystackAccount(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.connectPaystackAccount(userId);
  }


  @Post(':userId/submit')
  @UseGuards(JwtAuthGuard)
  submitProfile(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: SubmitVendorProfileDto,
  ) {
    this.requireOwner(request, userId);
    return this.vendorsService.submitProfile(userId, dto);
  }

  private requireOwner(request: AuthenticatedRequest, userId: string) {
    if (request.user.sub !== userId) {
      throw new ForbiddenException(
        'You can only access your own store account.',
      );
    }
  }
}
