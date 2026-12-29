import { SetMetadata } from '@nestjs/common';
import type { AdminPermission } from '../../admin/admin-authorization.service';

export type { AdminPermission } from '../../admin/admin-authorization.service';

export const ADMIN_PERMISSION_KEY = 'admin.permission';

export const RequireAdminPermission = (permission: AdminPermission) =>
  SetMetadata(ADMIN_PERMISSION_KEY, permission);
