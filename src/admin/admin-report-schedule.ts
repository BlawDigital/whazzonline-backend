const REPORT_TIME_ZONE = 'Africa/Lagos';
const DAILY_HOUR = 8;
const WEEKLY_HOUR = 8;

function localDateParts(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

function localHour(date: Date) {
  return Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: REPORT_TIME_ZONE,
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .find(({ type }) => type === 'hour')?.value,
  );
}

function weekdayForLocalDate(dateKey: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: REPORT_TIME_ZONE,
    weekday: 'short',
  }).format(new Date(`${dateKey}T12:00:00.000Z`));
}

export function dueReportPeriods(now: Date) {
  const { year, month, day } = localDateParts(now);
  const today = `${year}-${month}-${day}`;
  const hour = localHour(now);
  const daily = hour >= DAILY_HOUR ? [today] : [];
  const weekly =
    hour >= WEEKLY_HOUR && weekdayForLocalDate(today) === 'Mon' ? [today] : [];

  return { daily, weekly };
}

export const reportSchedule = {
  timeZone: REPORT_TIME_ZONE,
  dailyTime: '08:00',
  weeklyDay: 'Monday',
  weeklyTime: '08:00',
};
