import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Patch,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ScrollEditDto } from './scroll-edit.dto';
import { ScrollManagementService } from './scroll-management.service';

@Controller('merchants/scrolls')
@UseGuards(JwtAuthGuard)
export class ScrollEditController {
  constructor(private readonly service: ScrollManagementService) {}

  @Patch(':id')
  @UseInterceptors(
    FileInterceptor('media', {
      limits: { fileSize: 50 * 1024 * 1024, files: 1 },
    }),
  )
  update(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ScrollEditDto,
    @UploadedFile() media?: Express.Multer.File,
  ) {
    return this.service.update(request.user.sub, id, dto, media);
  }
}
