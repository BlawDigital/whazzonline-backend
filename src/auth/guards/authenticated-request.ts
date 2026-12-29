import { Request } from 'express';

export interface AuthenticatedRequest extends Request {
  user: {
    sub: string;
    phone: string | null;
    email: string | null;
    adminSessionId?: string;
  };
  adminRole?:
    | 'SUPER_ADMIN'
    | 'OPERATIONS'
    | 'MODERATION'
    | 'FINANCE'
    | 'SUPPORT_ADMIN'
    | 'READ_ONLY_VIEWER';
}
