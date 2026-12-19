// Aktionen: wann läuft welche wiederkehrende Kampagne?
import { addDays, formatDateCH, isoWeekday, WEEKDAYS_LONG } from "./dates";
import type { ActionRow } from "./types";

function jsonList<T>(raw: string | null | undefined): T[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function actionWeekdays(a: Pick<ActionRow, "weekdays">): number[] {
  return jsonList<number>(a.weekdays).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7);
}

export function actionSkipDates(a: Pick<ActionRow, "skip_dates">): string[] {
  return jsonList<string>(a.skip_dates).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
}

/** Läuft die Aktion an diesem Tag (unabhängig davon, ob sie eingeschaltet ist)? */
export function actionRunsOn(a: ActionRow, day: string): boolean {
  if (day < a.start_date) return false;
  if (a.end_date && day > a.end_date) return false;
  if (!actionWeekdays(a).includes(isoWeekday(day))) return false;
  return !actionSkipDates(a).includes(day);
}

/** Die erste eingeschaltete Aktion an diesem Tag (bei Überschneidung gewinnt die ältere). */
export function actionForDay(actions: ActionRow[], day: string): ActionRow | null {
  return actions
    .filter((a) => a.active && actionRunsOn(a, day))
    .sort((x, y) => x.created_at.localeCompare(y.created_at))[0] ?? null;
}

/** Die nächsten Termine ab heute (höchstens ein Jahr voraus). */
export function nextActionDates(a: ActionRow, from: string, count: number): string[] {
  const out: string[] = [];
  let day = from < a.start_date ? a.start_date : from;
  for (let i = 0; i < 370 && out.length < count; i++, day = addDays(day, 1)) {
    if (a.end_date && day > a.end_date) break;
    if (actionRunsOn(a, day)) out.push(day);
  }
  return out;
}

/** «jeden Freitag, ab 06.02.2027 bis 26.06.2027» */
export function describeSchedule(a: ActionRow): string {
  const days = actionWeekdays(a).sort();
  const dayText =
    days.length === 0 ? "an keinem Wochentag"
    : days.length === 7 ? "jeden Tag"
    : "jeden " + days.map((d) => WEEKDAYS_LONG[d - 1]).join(", ").replace(/, ([^,]+)$/, " und $1");
  const d = (x: string) => formatDateCH(x).slice(3);
  return `${dayText}, ab ${d(a.start_date)}${a.end_date ? ` bis ${d(a.end_date)}` : ""}`;
}

/** Datum aus «06.02.2027», «6.2.2027» oder «2027-02-06» lesen. */
export function parseDateInput(raw: string): string | null {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}
