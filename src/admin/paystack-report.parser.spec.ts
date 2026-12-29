import { BadRequestException } from '@nestjs/common';
import { parsePaystackReport } from './paystack-report.parser';

describe('parsePaystackReport', () => {
  it('parses quoted CSV, normalizes common headers, and converts major units to minor units', () => {
    expect(
      parsePaystackReport(
        '\uFEFFTransaction Reference,Gross Amount,Fee,Status\r\n"ref,1","1,234.50",20.00,Settled\r\nref-2,20.00,1.00,Failed',
        'major',
      ),
    ).toEqual([
      {
        rowNumber: 2,
        reference: 'ref,1',
        amount: 123450,
        fee: 2000,
        status: 'Settled',
      },
    ]);
  });

  it('accepts raw minor-unit amounts and rejects missing or invalid columns', () => {
    expect(
      parsePaystackReport('Reference,Amount\nref-1,12500', 'minor')[0].amount,
    ).toBe(12500);
    expect(() =>
      parsePaystackReport('Date,Value\n2026-01-01,10', 'major'),
    ).toThrow(BadRequestException);
    expect(() =>
      parsePaystackReport('Reference,Amount\nref-1,not-a-number', 'major'),
    ).toThrow('CSV row 2 has an invalid amount.');
  });
});
