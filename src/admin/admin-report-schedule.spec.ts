import { dueReportPeriods } from './admin-report-schedule';

describe('dueReportPeriods', () => {
  it('does not run before 8am in Africa/Lagos', () => {
    expect(dueReportPeriods(new Date('2025-01-06T06:59:00.000Z'))).toEqual({
      daily: [],
      weekly: [],
    });
  });

  it('runs both schedules at 8am Lagos time on Monday', () => {
    expect(dueReportPeriods(new Date('2025-01-06T07:00:00.000Z'))).toEqual({
      daily: ['2025-01-06'],
      weekly: ['2025-01-06'],
    });
  });

  it('runs the daily schedule but not weekly on other weekdays', () => {
    expect(dueReportPeriods(new Date('2025-01-07T07:00:00.000Z'))).toEqual({
      daily: ['2025-01-07'],
      weekly: [],
    });
  });
});
