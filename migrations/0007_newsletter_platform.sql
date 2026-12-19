-- Über welche Newsletter-Plattform das Rätsel verschickt wird (bestimmt die Links im Backend)
ALTER TABLE puzzles ADD COLUMN newsletter_platform TEXT NOT NULL DEFAULT 'mailchimp'
  CHECK (newsletter_platform IN ('mailchimp', 'beehiiv'));
