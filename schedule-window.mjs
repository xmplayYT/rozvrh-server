export function isWithinServiceHours({ hour, minute }) {
  const minuteOfDay = Number(hour) * 60 + Number(minute);
  return Number.isInteger(minuteOfDay) && minuteOfDay >= 270 && minuteOfDay < 1320;
}

export function isDailyStartupTime({ hour, minute }) {
  return Number(hour) === 4 && Number(minute) >= 30;
}
