import {
  Catch,
  type ArgumentsHost,
  type ExceptionFilter,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Response } from 'express';
import { VENDOR_UPLOAD_LIMIT_MB } from './vendor-upload.config';

@Catch(PayloadTooLargeException)
export class VendorUploadSizeFilter implements ExceptionFilter {
  catch(exception: PayloadTooLargeException, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const status = exception.getStatus();
    response.status(status).json({
      statusCode: status,
      error: 'Payload Too Large',
      message: `Each file must be ${VENDOR_UPLOAD_LIMIT_MB} MB or smaller. Choose a smaller file and try again.`,
    });
  }
}
