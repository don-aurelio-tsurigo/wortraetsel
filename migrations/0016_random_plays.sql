-- Zufallswörter für Member: eigene Tabelle, damit sie weder Tagesstatistik, Serie,
-- Rangliste, Archiv noch Warteschlange berühren.
CREATE TABLE random_plays (
  id           TEXT PRIMARY KEY,
  puzzle_id    TEXT NOT NULL REFERENCES puzzles(id) ON DELETE CASCADE,
  uid          TEXT NOT NULL,
  word         TEXT NOT NULL,
  date         TEXT NOT NULL,           -- Tag des Starts (Zürich)
  guesses      TEXT NOT NULL DEFAULT '[]',
  attempts     INTEGER NOT NULL DEFAULT 0,
  won          INTEGER,                 -- NULL = läuft noch
  time_seconds INTEGER,
  started_at   TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at  TEXT
);
CREATE INDEX idx_random_player ON random_plays (puzzle_id, uid, won);
CREATE INDEX idx_random_day ON random_plays (puzzle_id, date);
