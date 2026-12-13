-- Weiche Paywall: Das Tagesrätsel ist für alle frei; Statistik, Rangvergleich und Archiv
-- sind Member-Extras. 'hard' = bisheriges Verhalten (Sperre nach Trial/Wochenrätsel).
ALTER TABLE puzzles ADD COLUMN paywall_style TEXT NOT NULL DEFAULT 'soft' CHECK (paywall_style IN ('soft', 'hard'));

-- Spiele aus dem Archiv (frühere Wörter). Zählen nicht für Serie, Rang und Trial.
ALTER TABLE plays ADD COLUMN archive INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_plays_entry ON plays (puzzle_id, entry_id, archive);

-- Wer welchen Member-Teaser gesehen bzw. angeklickt hat (pro Person, Tag, Teaser und Aktion einmal)
CREATE TABLE teaser_events (
  puzzle_id TEXT NOT NULL REFERENCES puzzles(id) ON DELETE CASCADE,
  uid       TEXT NOT NULL,
  date      TEXT NOT NULL,
  segment   TEXT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('stats', 'rank', 'archive', 'countdown', 'cta')),
  action    TEXT NOT NULL CHECK (action IN ('view', 'click')),
  PRIMARY KEY (puzzle_id, uid, date, kind, action)
);
CREATE INDEX idx_teaser_day ON teaser_events (puzzle_id, date);
