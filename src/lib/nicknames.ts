/** Automatische Nicknames für die Rangliste: fix aus der ID berechnet, ohne Eingabe. */

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function splitLines(text: string): string[] {
  return [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];
}

const initial = (w: string) => w.charAt(0).toLocaleUpperCase("de-CH").replace("Ä", "A").replace("Ö", "O").replace("Ü", "U");

/**
 * «Limmat-Luchs»: Begriff + Tier, wenn möglich mit gleichem Anfangsbuchstaben.
 * Ohne Liste gibt es einen neutralen Namen.
 */
export function nicknameFor(uid: string, prefixes: string[], animals: string[]): string {
  const h = hash(uid);
  if (!prefixes.length || !animals.length) return `Rätselfan ${(h % 9000) + 1000}`;
  const prefix = prefixes[h % prefixes.length];
  const h2 = hash(uid + "|tier");
  const same = animals.filter((a) => initial(a) === initial(prefix));
  const pool = same.length ? same : animals;
  return `${prefix}-${pool[h2 % pool.length]}`;
}

/** Kurze, stabile Zusatznummer, falls zwei gleiche Namen in derselben Rangliste stehen. */
export function nicknameSuffix(uid: string): number {
  return (hash(uid + "|nr") % 90) + 10;
}
