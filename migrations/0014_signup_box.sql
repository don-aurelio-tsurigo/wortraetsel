-- Box «Jetzt für den Newsletter anmelden» für Leute ohne Newsletter-ID
ALTER TABLE puzzles ADD COLUMN signup_title TEXT;
ALTER TABLE puzzles ADD COLUMN signup_text TEXT;
ALTER TABLE puzzles ADD COLUMN signup_button TEXT;
ALTER TABLE puzzles ADD COLUMN signup_url TEXT;
