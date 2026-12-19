-- Aktionen: wiederkehrende Kampagnen (z.B. «Gipfel der Woche» jeden Freitag)
-- mit Partner-Banner, eigener Farbe und eigenen Sprüchen.
CREATE TABLE puzzle_actions (
  id TEXT PRIMARY KEY,
  puzzle_id TEXT NOT NULL REFERENCES puzzles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  emoji TEXT,
  weekdays TEXT NOT NULL DEFAULT '[]',      -- ISO 1=Mo … 7=So
  start_date TEXT NOT NULL,                 -- YYYY-MM-DD
  end_date TEXT,                            -- leer = ohne Ende
  skip_dates TEXT NOT NULL DEFAULT '[]',    -- einzelne Tage aussetzen
  audience TEXT NOT NULL DEFAULT 'all',     -- all | member | nonmember
  partner_label TEXT,
  partner_name TEXT,
  partner_url TEXT,
  partner_logo_key TEXT,
  accent_color TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_actions_puzzle ON puzzle_actions (puzzle_id, active);

-- Sprüche einer Aktion hängen an der Aktion statt an einem Datum
ALTER TABLE puzzle_messages ADD COLUMN action_id TEXT REFERENCES puzzle_actions(id) ON DELETE CASCADE;
CREATE INDEX idx_messages_action ON puzzle_messages (action_id);
