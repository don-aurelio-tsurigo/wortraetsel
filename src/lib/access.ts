import { addDays, isoWeekday } from "./dates";
import type { PlayerSegment } from "./identity";

export type AccessKind = "member" | "open" | "grace" | "trial" | "weekly" | "shadow" | "blocked";

export interface AccessInfo {
  kind: AccessKind;
  /** Gratis-Spiele, die nach dem heutigen noch übrig sind (nur bei trial) */
  trialRemaining: number | null;
  /** Datum des nächsten Gratis-Rätsels, wenn gesperrt */
  nextFree: string | null;
  graceUntil: string | null;
}

export interface PlayerRow {
  uid: string;
  segment: PlayerSegment;
  grace_until: string | null;
  grace_used_at: string | null;
  paywall_seen_at: string | null;
  converted_at: string | null;
}

export const GRACE_HOURS = 48;
export const GRACE_COOLDOWN_DAYS = 30;

export function weekStart(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}
