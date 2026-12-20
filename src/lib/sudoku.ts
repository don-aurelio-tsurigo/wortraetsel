/**
 * Sudoku des Tages.
 *
 * Erzeugen mit Eindeutigkeitsprüfung kostet für schwere Rätsel zu viel Rechenzeit für einen
 * Worker-Request. Deshalb liegt ein Vorrat geprüfter Sudokus bei (sudoku-pool.json, erzeugt mit
 * dem Generator aus ../Sudoku, MIT-Lizenz 0xPacman). Jedes Tagesrätsel entsteht daraus durch
 * Umformungen, die Eindeutigkeit und Schwierigkeit erhalten: Ziffern tauschen, Zeilen innerhalb
 * eines Bands, Bänder, Spalten innerhalb eines Stapels, Stapel tauschen, Spiegeln an der Diagonale.
 */
import pool from "./sudoku-pool.json";

export const SUDOKU_LEVELS = ["easy", "medium", "hard", "expert"] as const;
export type SudokuLevel = (typeof SUDOKU_LEVELS)[number];
export const SUDOKU_LEVEL_LABELS: Record<SudokuLevel, string> = {
  easy: "Leicht", medium: "Mittel", hard: "Schwer", expert: "Experte",
};
export const SUDOKU_MAX_MISTAKES = 3;
export const SUDOKU_MAX_HINTS = 3;
export const SUDOKU_HINT_PENALTY = 30; // Sekunden pro Tipp

/** puzzle: 81 Zeichen, 0 = leer; solution: 81 Ziffern */
export interface SudokuGrid { puzzle: string; solution: string }
export type DailySudokus = Record<SudokuLevel, SudokuGrid>;

export function isSudokuLevel(v: unknown): v is SudokuLevel {
  return typeof v === "string" && (SUDOKU_LEVELS as readonly string[]).includes(v);
}

function hash(s: string): number {
  let h = 1779033703 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return h >>> 0;
}

function seededRandom(seed: string) {
  let a = hash(seed);
  return () => { // mulberry32
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(arr: T[], rnd: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Reihenfolge von 0–8 als drei vertauschte Gruppen mit je drei vertauschten Elementen. */
function bandOrder(rnd: () => number): number[] {
  return shuffled([0, 1, 2], rnd).flatMap((b) => shuffled([0, 1, 2], rnd).map((i) => b * 3 + i));
}

function transform(base: SudokuGrid, rnd: () => number): SudokuGrid {
  const digits = ["0", ...shuffled(["1", "2", "3", "4", "5", "6", "7", "8", "9"], rnd)];
  const rows = bandOrder(rnd);
  const cols = bandOrder(rnd);
  const transpose = rnd() < 0.5;
  const map = (grid: string) => {
    let out = "";
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        const [sr, sc] = transpose ? [cols[c], rows[r]] : [rows[r], cols[c]];
        out += digits[Number(grid[sr * 9 + sc])];
      }
    }
    return out;
  };
  return { puzzle: map(base.puzzle), solution: map(base.solution) };
}

/** Die vier Sudokus eines Rätseltags; für alle gleich, aber je Rätsel und Tag anders. */
export function dailySudokus(puzzleId: string, date: string): DailySudokus {
  const out = {} as DailySudokus;
  for (const level of SUDOKU_LEVELS) {
    const rnd = seededRandom(`${puzzleId}:${date}:${level}`);
    const list = (pool as Record<string, string[]>)[level];
    const raw = list[Math.floor(rnd() * list.length)];
    out[level] = transform({ puzzle: raw.slice(0, 81), solution: raw.slice(81) }, rnd);
  }
  return out;
}

export function parseDaily(data: string | null): DailySudokus | null {
  if (!data) return null;
  try {
    const d = JSON.parse(data);
    return SUDOKU_LEVELS.every((l) => typeof d?.[l]?.puzzle === "string" && typeof d?.[l]?.solution === "string") ? d : null;
  } catch {
    return null;
  }
}

/** Spielstand eines Sudoku (in plays.guesses als JSON) */
export interface SudokuPlayState {
  level: SudokuLevel;
  grid: string; // 81 Zeichen: Vorgaben plus richtig gesetzte Zahlen, 0 = leer
  hints: number;
}

export function parsePlayState(json: string): SudokuPlayState | null {
  try {
    const s = JSON.parse(json);
    return isSudokuLevel(s?.level) && typeof s.grid === "string" && s.grid.length === 81
      ? { level: s.level, grid: s.grid, hints: Number(s.hints) || 0 }
      : null;
  } catch {
    return null;
  }
}
