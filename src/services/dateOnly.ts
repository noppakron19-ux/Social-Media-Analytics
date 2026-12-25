const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leapYear ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function parseDateOnly(value: string): { year: number; month: number; day: number } {
  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) throw new RangeError('Date must use YYYY-MM-DD format.');
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new RangeError('Date is not a valid calendar date.');
  }
  return { year, month, day };
}

/** Adds whole calendar days without creating a Date or converting through UTC. */
export function addDaysToDateOnly(value: string, days: number): string {
  if (!Number.isSafeInteger(days)) throw new RangeError('Day offset must be an integer.');
  let { year, month, day } = parseDateOnly(value);
  let remaining = Math.abs(days);
  const direction = Math.sign(days);

  while (remaining > 0) {
    day += direction;
    if (direction < 0 && day < 1) {
      month -= 1;
      if (month < 1) {
        month = 12;
        year -= 1;
      }
      day = daysInMonth(year, month);
    } else if (direction > 0 && day > daysInMonth(year, month)) {
      day = 1;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    if (year < 1 || year > 9999) throw new RangeError('Date is outside the supported range.');
    remaining -= 1;
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function getWeeklyDateWindow(endDate: string): { startDate: string; endDate: string } {
  parseDateOnly(endDate);
  return { startDate: addDaysToDateOnly(endDate, -6), endDate };
}
