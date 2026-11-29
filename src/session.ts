import { config } from "./config";

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
});

function etParts(ts: number) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ts * 1000)).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    weekday: p.weekday as string,
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}

/** US regular session: Mon to Fri, 09:30 to 16:00 New York time, minus holidays in config. */
export function isRegularSession(ts: number): boolean {
  const { date, weekday, minutes } = etParts(ts);
  if (weekday === "Sat" || weekday === "Sun") return false;
  if (config.holidays.includes(date)) return false;
  return minutes >= 570 && minutes < 960;
}
