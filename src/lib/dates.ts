// Alle Rätseltage rechnen in Zürcher Zeit, als ISO-Datum "YYYY-MM-DD".

export function todayZurich(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Zurich",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** ISO-Wochentag 1=Montag … 7=Sonntag. Rechnet in UTC, da nur das Datum zählt. */
export function isoWeekday(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const WEEKDAYS_LONG = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];

/** ISO-Kalenderwoche eines Datums (YYYY-MM-DD). */
export function isoWeek(date: string): number {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.floor(Math.floor((d.getTime() - yearStart) / 86400000) / 7) + 1;
}

export function formatDateCH(date: string): string {
  const [y, m, d] = date.split("-");
  const wd = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"][isoWeekday(date) - 1];
  return `${wd} ${d}.${m}.${y}`;
}

/** Zeitpunkt (ms seit Epoche), an dem in Zürich der Tag `date` beginnt. Berücksichtigt Sommerzeit. */
export function zurichMidnightMs(date: string): number {
  const utcMidnight = Date.parse(`${date}T00:00:00Z`);
  for (const offsetHours of [1, 2]) {
    const candidate = utcMidnight - offsetHours * 3600_000;
    if (todayZurich(new Date(candidate)) === date && todayZurich(new Date(candidate - 1)) !== date) return candidate;
  }
  return utcMidnight - 3600_000;
}
