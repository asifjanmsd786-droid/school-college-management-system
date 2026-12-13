export interface SchoolClock {
  date: string;
  weekday: string;
  minutes: number;
}

export function getSchoolClock(now: Date): SchoolClock {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const values = new Map(parts.map(part => [part.type, part.value]));
  const hour = Number(values.get('hour') || '0');
  const minute = Number(values.get('minute') || '0');
  return {
    date: `${values.get('year')}-${values.get('month')}-${values.get('day')}`,
    weekday: values.get('weekday') || '',
    minutes: hour * 60 + minute,
  };
}

export function isAbsenceSweepDue(now: Date): boolean {
  const clock = getSchoolClock(now);
  return clock.weekday !== 'Sun' && clock.minutes >= 9 * 60;
}

export function getArrivalAttendanceStatus(now: Date): 'Present' | 'Late' {
  return getSchoolClock(now).minutes >= 9 * 60 ? 'Late' : 'Present';
}
