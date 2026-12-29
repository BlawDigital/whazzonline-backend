import { firstValueFrom, of } from 'rxjs';
import { AdminPiiRedactionInterceptor } from './admin-pii-redaction.interceptor';

describe('AdminPiiRedactionInterceptor', () => {
  const interceptor = new AdminPiiRedactionInterceptor();

  it('redacts private and free-text data recursively for read-only viewers', async () => {
    const response = {
      user: { firstName: 'Ada', email: 'ada@example.com' },
      note: { content: 'May contain personal details' },
      audit: { afterData: { address: 'Home address' } },
      delivery: { latitude: 6.5, rider: { name: 'Rider name' } },
      status: 'OPEN',
    };
    const result = await firstValueFrom(
      interceptor.intercept(
        {
          switchToHttp: () => ({
            getRequest: () => ({ adminRole: 'READ_ONLY_VIEWER' }),
          }),
        } as never,
        { handle: () => of(response) },
      ),
    );

    expect(result).toEqual({
      user: { firstName: null, email: null },
      note: { content: null },
      audit: { afterData: null },
      delivery: { latitude: null, rider: null },
      status: 'OPEN',
    });
  });

  it('preserves the response for other roles', async () => {
    const response = { firstName: 'Ada', content: 'Private note' };
    const result = await firstValueFrom(
      interceptor.intercept(
        {
          switchToHttp: () => ({
            getRequest: () => ({ adminRole: 'SUPPORT_ADMIN' }),
          }),
        } as never,
        { handle: () => of(response) },
      ),
    );

    expect(result).toBe(response);
  });
});
