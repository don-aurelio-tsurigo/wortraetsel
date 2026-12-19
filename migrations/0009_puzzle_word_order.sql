-- Eigene Reihenfolge eines Rätsels innerhalb seiner globalen Wortliste.
-- Fehlt ein Wort hier, gilt die Reihenfolge der Liste (nach allen hier geordneten Wörtern).
CREATE TABLE puzzle_word_order (
  puzzle_id TEXT NOT NULL REFERENCES puzzles(id) ON DELETE CASCADE,
  word      TEXT NOT NULL,
  position  INTEGER NOT NULL,
  PRIMARY KEY (puzzle_id, word)
);
