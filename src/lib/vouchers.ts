// Gutscheine einer Aktion: einer pro Person, Aktion und Tag; gilt nur an diesem Tag.
import type { ActionRow, VoucherRow } from "./types";

const CODE_CHARS = "ACDEFHJKLMNPRTUVWXY34679"; // ohne leicht verwechselbare Zeichen

function randomId(bytes = 18): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomCode(len = 4): string {
  const b = crypto.getRandomValues(new Uint8Array(len));
  return [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join("");
}

/** Gibt den Gutschein aus (oder liefert den schon ausgegebenen). */
export async function issueVoucher(db: D1Database, action: ActionRow, uid: string, day: string): Promise<VoucherRow | null> {
  await db
    .prepare("INSERT OR IGNORE INTO action_vouchers (id, action_id, puzzle_id, uid, day, code) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(randomId(), action.id, action.puzzle_id, uid, day, randomCode())
    .run();
  return db
    .prepare("SELECT * FROM action_vouchers WHERE action_id = ? AND uid = ? AND day = ?")
    .bind(action.id, uid, day)
    .first<VoucherRow>();
}

export function voucherUrl(v: Pick<VoucherRow, "id">): string {
  return `/g/${v.id}`;
}
