-- Texte & CTAs für einen bestimmten Tag: Ist show_on gesetzt, erscheint der Text nur an diesem Tag
-- und ersetzt an diesem Tag die zufällig gezogenen Texte desselben Platzes.
ALTER TABLE puzzle_messages ADD COLUMN show_on TEXT;
CREATE INDEX idx_messages_show_on ON puzzle_messages (puzzle_id, show_on);
