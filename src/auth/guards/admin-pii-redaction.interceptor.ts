import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { map, Observable } from 'rxjs';
import type { AuthenticatedRequest } from './authenticated-request';

const PRIVATE_FIELDS = new Set([
  'afterData',
  'address',
  'beforeData',
  'comment',
  'content',
  'coordinates',
  'description',
  'deliveryAddress',
  'details',
  'email',
  'flagReason',
  'firstName',
  'guestEmail',
  'guestFirstName',
  'guestLastName',
  'guestPhone',
  'ipAddress',
  'latitude',
  'lastName',
  'longitude',
  'message',
  'metadata',
  'notes',
  'phone',
  'reason',
  'refereeName',
  'rejectionReason',
  'rider',
  'statusReason',
  'userAgent',
]);

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object' || value instanceof Date) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      PRIVATE_FIELDS.has(key) ? null : redact(child),
    ]),
  );
}

@Injectable()
export class AdminPiiRedactionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request.adminRole !== 'READ_ONLY_VIEWER') return next.handle();
    return next.handle().pipe(map(redact));
  }
}
