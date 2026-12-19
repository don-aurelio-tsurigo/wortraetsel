-- Globale Wortlisten: einmal pflegen, mehreren Rätseln zuweisen
CREATE TABLE word_lists (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  language    TEXT NOT NULL DEFAULT 'de' CHECK (language IN ('de', 'en', 'other')),
  word_length INTEGER NOT NULL DEFAULT 5,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE word_list_items (
  id         TEXT PRIMARY KEY,
  list_id    TEXT NOT NULL REFERENCES word_lists(id) ON DELETE CASCADE,
  word       TEXT NOT NULL,
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (list_id, word)
);
CREATE INDEX idx_list_items_order ON word_list_items (list_id, position);

-- Rätsel mit Liste ziehen ihr Tageswort aus der Liste statt aus der eigenen Warteschlange
ALTER TABLE puzzles ADD COLUMN word_list_id TEXT REFERENCES word_lists(id) ON DELETE SET NULL;
