import { z } from "zod";
import { env } from "../../config/env.js";
import { validationError } from "../../lib/http-errors.js";
import type { DateRange } from "./admin-dashboard.types.js";

export const DEFAULT_RANGE_DAYS = 7;
export const MAX_RANGE_DAYS = 92;
const DAY_MS = 86_400_000;

/** Periodo en fechas locales (`YYYY-MM-DD`) y sus límites en UTC: [start, end). */
export type ResolvedRange = {
  range: DateRange;
  start: Date;
  end: Date;
  previousStart: Date;
  days: number;
};

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Usa el formato AAAA-MM-DD.");

export const RangeQuerySchema = z.object({ from: IsoDate.optional(), to: IsoDate.optional() });

/** Medianoche local de `YYYY-MM-DD` expresada en UTC; `null` si la fecha no existe. */
function localMidnight(isoDate: string): Date | null {
  const date = new Date(`${isoDate}T00:00:00${env.TZ_OFFSET}`);
  if (Number.isNaN(date.getTime())) return null;
  return toLocalIsoDate(date) === isoDate ? date : null;
}

/** Fecha local (`YYYY-MM-DD`) de un instante, según TZ_OFFSET. */
export function toLocalIsoDate(instant: Date): string {
  const [sign, hh, mm] = [env.TZ_OFFSET[0], Number(env.TZ_OFFSET.slice(1, 3)), Number(env.TZ_OFFSET.slice(4, 6))];
  const offsetMs = (sign === "-" ? -1 : 1) * (hh * 60 + mm) * 60_000;
  return new Date(instant.getTime() + offsetMs).toISOString().slice(0, 10);
}

/** Valida el periodo (RN-ADMDASH-003). Sin parámetros: últimos 7 días. Inválido: 422. */
export function resolveRange(query: unknown, now = new Date()): ResolvedRange {
  const parsed = RangeQuerySchema.safeParse(query);
  if (!parsed.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) (errors[String(issue.path[0])] ??= []).push(issue.message);
    throw validationError(errors);
  }

  const today = toLocalIsoDate(now);
  const todayStart = localMidnight(today)!;
  let { from, to } = parsed.data;
  if (!from && !to) {
    to = today;
    from = toLocalIsoDate(new Date(todayStart.getTime() - (DEFAULT_RANGE_DAYS - 1) * DAY_MS));
  }
  if (!from || !to) throw validationError({ [from ? "to" : "from"]: ["Indica ambas fechas del periodo."] });

  const start = localMidnight(from);
  const lastDay = localMidnight(to);
  if (!start) throw validationError({ from: ["La fecha no existe."] });
  if (!lastDay) throw validationError({ to: ["La fecha no existe."] });
  if (start > lastDay) throw validationError({ from: ["La fecha inicial debe ser anterior o igual a la final."] });
  if (lastDay > todayStart) throw validationError({ to: ["La fecha final no puede ser posterior a hoy."] });

  const days = Math.round((lastDay.getTime() - start.getTime()) / DAY_MS) + 1;
  if (days > MAX_RANGE_DAYS) throw validationError({ to: [`El periodo no puede superar ${MAX_RANGE_DAYS} días.`] });

  return {
    range: { from, to },
    start,
    end: new Date(lastDay.getTime() + DAY_MS),
    previousStart: new Date(start.getTime() - days * DAY_MS),
    days,
  };
}

/** Días locales del periodo, en orden. */
export function eachLocalDay({ start, days }: ResolvedRange): string[] {
  return Array.from({ length: days }, (_, i) => toLocalIsoDate(new Date(start.getTime() + i * DAY_MS + DAY_MS / 2)));
}
