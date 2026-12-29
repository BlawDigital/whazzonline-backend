import { ForbiddenException } from '@nestjs/common';
import { AdminOrdersController } from './admin-orders.controller';

describe('AdminOrdersController', () => {
  it('passes the administrator actor into the shared fulfillment workflow', async () => {
    const transition = jest.fn().mockResolvedValue({ id: 'order-1' });
    const controller = new AdminOrdersController(
      {
        user: {
          findUnique: jest.fn().mockResolvedValue({
            role: 'ADMIN',
            isActive: true,
          }),
        },
      } as never,
      { transition } as never,
    );

    await controller.status({ user: { sub: 'admin-1' } } as never, 'order-1', {
      vendorId: 'vendor-1',
      status: 'processing',
    });

    expect(transition).toHaveBeenCalledWith(
      'vendor-1',
      'order-1',
      'processing',
      undefined,
      'admin-1',
    );
  });

  it('denies inactive or non-admin accounts before transitioning', async () => {
    const transition = jest.fn();
    const controller = new AdminOrdersController(
      {
        user: {
          findUnique: jest.fn().mockResolvedValue({
            role: 'CUSTOMER',
            isActive: true,
          }),
        },
      } as never,
      { transition } as never,
    );

    await expect(
      controller.status({ user: { sub: 'buyer-1' } } as never, 'order-1', {
        vendorId: 'vendor-1',
        status: 'processing',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transition).not.toHaveBeenCalled();
  });
});
