import { env } from "../../config/env.js";

const DAY_MS = 86_400_000;

function offsetMs(): number {
  const sign = env.TZ_OFFSET.startsWith("-") ? -1 : 1;
  return sign * (Number(env.TZ_OFFSET.slice(1, 3)) * 60 + Number(env.TZ_OFFSET.slice(4, 6))) * 60_000;
}

/** Límites en UTC del día local (TZ_OFFSET) que contiene `now`: [start, end). */
export function localDayBounds(now: Date): { start: Date; end: Date } {
  const localDate = new Date(now.getTime() + offsetMs()).toISOString().slice(0, 10);
  const start = new Date(`${localDate}T00:00:00${env.TZ_OFFSET}`);
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}
