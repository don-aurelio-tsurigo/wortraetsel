import { addDays, isoWeekday } from "./dates";
import type { EntryRow, PauseRow, PuzzleRow } from "./types";
import { dailySudokus } from "./sudoku";

/**
 * Noch nicht gespielte Wörter einer globalen Liste für ein Rätsel.
 * «Gespielt» heisst: dieses Rätsel hatte das Wort schon einmal als Tageswort.
 * Reihenfolge: zuerst die eigene Reihenfolge des Rätsels, danach Wörter ohne
 * eigene Position (z.B. neu zur Liste hinzugekommene) in Listen-Reihenfolge.
 */
export async function upcomingListWords(db: D1Database, puzzleId: string, listId: string, limit = 5000) {
  const { results } = await db
    .prepare(
      `SELECT i.word FROM word_list_items i
       LEFT JOIN puzzle_word_order o ON o.puzzle_id = ? AND o.word = i.word
       WHERE i.list_id = ?
         AND NOT EXISTS (SELECT 1 FROM puzzle_entries e
                         WHERE e.puzzle_id = ? AND e.solution = i.word AND e.played_on IS NOT NULL)
       ORDER BY o.position IS NULL, o.position, i.position LIMIT ?`,
    )
    .bind(puzzleId, listId, puzzleId, limit)
    .all<{ word: string }>();
  return results.map((r) => r.word);
}

/** Nächstes Wort, wenn die Liste einmal ganz gespielt ist: zufällig unter den am seltensten gespielten. */
export async function nextRoundWord(db: D1Database, puzzleId: string, listId: string): Promise<string[]> {
  const row = await db
    .prepare(
      `SELECT i.word FROM word_list_items i
       LEFT JOIN (SELECT solution, COUNT(*) AS n FROM puzzle_entries
                  WHERE puzzle_id = ? AND played_on IS NOT NULL GROUP BY solution) e ON e.solution = i.word
       WHERE i.list_id = ?
       ORDER BY COALESCE(e.n, 0), RANDOM() LIMIT 1`,
    )
    .bind(puzzleId, listId)
    .first<{ word: string }>();
  return row ? [row.word] : [];
}

/** Speichert die komplette Reihenfolge eines Rätsels (Wörter sind validiert: nur A–Z). */
export async function savePuzzleOrder(db: D1Database, puzzleId: string, words: string[]) {
  const stmts = [db.prepare("DELETE FROM puzzle_word_order WHERE puzzle_id = ?").bind(puzzleId)];
  for (let i = 0; i < words.length; i += 400) {
    const values = words.slice(i, i + 400)
      .filter((w) => /^[A-Z]+$/.test(w))
      .map((w, k) => `('${puzzleId.replace(/[^a-f0-9-]/gi, "")}', '${w}', ${i + k + 1})`);
    if (values.length) stmts.push(db.prepare(`INSERT INTO puzzle_word_order (puzzle_id, word, position) VALUES ${values.join(", ")}`));
  }
  await db.batch(stmts);
}

export function parseWeekdays(puzzle: Pick<PuzzleRow, "weekdays">): number[] {
  try {
    const days = JSON.parse(puzzle.weekdays);
    return Array.isArray(days) ? days.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7) : [];
  } catch {
    return [];
  }
}

/** An Rätseltagen kommt ein neues Wort; an allen anderen Tagen bleibt das letzte aktiv. */
export function isPuzzleDay(date: string, weekdays: number[], pauses: PauseRow[]): boolean {
  if (!weekdays.includes(isoWeekday(date))) return false;
  return !pauses.some((p) => date >= p.start_date && date <= p.end_date);
}

/**
 * Liefert die Lösung für `today`. Am ersten Abruf eines Rätseltags wird das nächste
 * Wort aus der Warteschlange fix auf heute gesetzt. UNIQUE(puzzle_id, played_on)
 * verhindert, dass parallele Abrufe zwei Wörter vergeben.
 */
export async function getEntryForDay(
  db: D1Database,
  puzzle: Pick<PuzzleRow, "id" | "word_list_id" | "type">,
  today: string,
  isPuzzleToday: boolean,
): Promise<{ entry: EntryRow | null; queueEmpty: boolean }> {
  const puzzleId = puzzle.id;
  for (let attempt = 0; attempt < 3; attempt++) {
    const assigned = await db
      .prepare("SELECT * FROM puzzle_entries WHERE puzzle_id = ? AND played_on = ?")
      .bind(puzzleId, today)
      .first<EntryRow>();
    if (assigned) return { entry: assigned, queueEmpty: false };

    if (isPuzzleToday && puzzle.type === "sudoku") {
      // Sudoku: die vier Rätsel des Tages werden erzeugt und fix auf heute gesetzt
      const id = crypto.randomUUID();
      const data = JSON.stringify(dailySudokus(puzzleId, today));
      try {
        await db
          .prepare(
            `INSERT INTO puzzle_entries (id, puzzle_id, solution, data, position, played_on)
             VALUES (?, ?, 'SUDOKU', ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM puzzle_entries WHERE puzzle_id = ?), ?)`,
          )
          .bind(id, puzzleId, data, puzzleId, today)
          .run();
        return { entry: { id, puzzle_id: puzzleId, solution: "SUDOKU", data, position: 0, played_on: today }, queueEmpty: false };
      } catch {
        // UNIQUE-Konflikt: ein paralleler Abruf war schneller -> erneut lesen
      }
      continue;
    } else if (isPuzzleToday && puzzle.word_list_id) {
      // Globale Liste: nächstes Wort, das dieses Rätsel noch nie hatte, fix auf heute setzen
      // Sind alle Wörter durch, geht es in zufälliger Reihenfolge weiter: jeweils ein Wort,
      // das dieses Rätsel am seltensten hatte. So kommt jede Runde jedes Wort genau einmal.
      let [word] = await upcomingListWords(db, puzzleId, puzzle.word_list_id, 1);
      if (!word) [word] = await nextRoundWord(db, puzzleId, puzzle.word_list_id);
      if (word) {
        try {
          const id = crypto.randomUUID();
          await db
            .prepare(
              `INSERT INTO puzzle_entries (id, puzzle_id, solution, position, played_on)
               VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM puzzle_entries WHERE puzzle_id = ?), ?)`,
            )
            .bind(id, puzzleId, word, puzzleId, today)
            .run();
          return { entry: { id, puzzle_id: puzzleId, solution: word, data: null, position: 0, played_on: today }, queueEmpty: false };
        } catch {
          // UNIQUE-Konflikt: ein paralleler Abruf war schneller -> erneut lesen
        }
        continue;
      }
    } else if (isPuzzleToday) {
      const next = await db
        .prepare(
          "SELECT * FROM puzzle_entries WHERE puzzle_id = ? AND played_on IS NULL ORDER BY position LIMIT 1",
        )
        .bind(puzzleId)
        .first<EntryRow>();
      if (next) {
        try {
          const res = await db
            .prepare("UPDATE puzzle_entries SET played_on = ? WHERE id = ? AND played_on IS NULL")
            .bind(today, next.id)
            .run();
          if (res.meta.changes === 1) return { entry: { ...next, played_on: today }, queueEmpty: false };
        } catch {
          // UNIQUE-Konflikt: ein paralleler Abruf war schneller -> erneut lesen
        }
        continue;
      }
    }

    const last = await db
      .prepare(
        "SELECT * FROM puzzle_entries WHERE puzzle_id = ? AND played_on < ? ORDER BY played_on DESC LIMIT 1",
      )
      .bind(puzzleId, today)
      .first<EntryRow>();
    return { entry: last, queueEmpty: isPuzzleToday };
  }
  return { entry: null, queueEmpty: false };
}

/** Voraussichtliche Daten für die noch ungespielten Wörter (für die Vorschau im Backend). */
export function projectDates(
  upcomingCount: number,
  today: string,
  todayAssigned: boolean,
  weekdays: number[],
  pauses: PauseRow[],
): string[] {
  const dates: string[] = [];
  if (weekdays.length === 0) return dates;
  let day = todayAssigned ? addDays(today, 1) : today;
  // Obergrenze, falls Pausen alles blockieren
  for (let i = 0; dates.length < upcomingCount && i < 3660; i++) {
    if (isPuzzleDay(day, weekdays, pauses)) dates.push(day);
    day = addDays(day, 1);
  }
  return dates;
}

/** Nächster Rätseltag nach `today` (oder null, wenn in einem Jahr keiner kommt). */
export function nextPuzzleDay(today: string, weekdays: number[], pauses: PauseRow[]): string | null {
  let day = addDays(today, 1);
  for (let i = 0; i < 366; i++) {
    if (isPuzzleDay(day, weekdays, pauses)) return day;
    day = addDays(day, 1);
  }
  return null;
}
