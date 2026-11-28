export type NaiveDateTime = {
  date: string;
  hours: number;
  minutes: number;
  seconds: number;
  totalMinutes: number;
};

const NAIVE_DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?/;

export function timeToMinutes(value: string) {
  const parts = value.toString().split(":");
  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);

  return hours * 60 + minutes;
}

export function minutesToTime(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;

  return `${hours.toString().padStart(2, "0")}:${mins
    .toString()
    .padStart(2, "0")}`;
}

export function getNextDate(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().substring(0, 10);
}

export function getMondayFirstDayOfWeek(date: string) {
  const dateValue = new Date(`${date}T12:00:00Z`);
  const jsDay = dateValue.getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

export function parseNaiveDateTime(value: string): NaiveDateTime | null {
  if (typeof value !== "string") {
    return null;
  }

  const match = value.trim().match(NAIVE_DATE_TIME);

  if (!match) {
    return null;
  }

  const date = match[1];
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  const seconds = Number(match[4] ?? "0");

  if (
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59 ||
    seconds < 0 ||
    seconds > 59
  ) {
    return null;
  }

  return {
    date,
    hours,
    minutes,
    seconds,
    totalMinutes: hours * 60 + minutes,
  };
}

export function formatMysqlDateTime(date: string, totalMinutes: number) {
  return `${date} ${minutesToTime(totalMinutes)}:00`;
}

export function addMinutesToDate(
  date: string,
  startMinutes: number,
  durationMinutes: number,
) {
  const endMinutes = startMinutes + durationMinutes;
  const nextDate = getNextDate(date);

  if (endMinutes < 24 * 60) {
    return {
      date,
      minutes: endMinutes,
      crossesMidnight: false as const,
    };
  }

  if (endMinutes === 24 * 60) {
    return {
      date: nextDate,
      minutes: 0,
      crossesMidnight: true as const,
    };
  }

  return {
    date: nextDate,
    minutes: endMinutes - 24 * 60,
    crossesMidnight: true as const,
  };
}

export function toLocalDate(date: string, totalMinutes: number) {
  return new Date(`${date}T${minutesToTime(totalMinutes)}:00`);
}
