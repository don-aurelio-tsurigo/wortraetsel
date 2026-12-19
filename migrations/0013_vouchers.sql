-- Gutscheine einer Aktion (z.B. 1 Gipfeli für alle, die am Freitag lösen)
ALTER TABLE puzzle_actions ADD COLUMN prize_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE puzzle_actions ADD COLUMN prize_label TEXT;   -- «1 Gipfeli»
ALTER TABLE puzzle_actions ADD COLUMN prize_where TEXT;   -- «in allen Filialen von …»

CREATE TABLE action_vouchers (
  id TEXT PRIMARY KEY,                      -- zufälliger Schlüssel, steckt im Gutschein-Link
  action_id TEXT NOT NULL REFERENCES puzzle_actions(id) ON DELETE CASCADE,
  puzzle_id TEXT NOT NULL,
  uid TEXT NOT NULL,                        -- Newsletter-ID (nie anonyme Spieler:innen)
  day TEXT NOT NULL,                        -- gültig nur an diesem Tag
  code TEXT NOT NULL,                       -- kurzer Code zum Ablesen an der Theke
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  redeemed_at TEXT,
  UNIQUE (action_id, uid, day)
);
CREATE INDEX idx_vouchers_action_day ON action_vouchers (action_id, day);
