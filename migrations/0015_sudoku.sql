-- Sudoku als zweiter Spieltyp: gewählte Stufe pro Spiel (leicht/mittel/schwer/experte)
ALTER TABLE plays ADD COLUMN variant TEXT;
