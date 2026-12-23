import { Hono } from "hono";
import type { Context } from "hono";
import { actionForDay } from "../lib/actions";
import { checkPreviewToken } from "../lib/auth";
import { issueVoucher, voucherUrl } from "../lib/vouchers";
import { type AccessInfo, type PlayerRow } from "../lib/access";
import { todayZurich } from "../lib/dates";
import { messageSegment, resolveIdentity, type Identity } from "../lib/identity";
import { getEntryForDay, isPuzzleDay, parseWeekdays, randomWord } from "../lib/schedule";
import type { ActionRow, EntryRow, Env, MessageRow, PauseRow, PuzzleRow, Slot } from "../lib/types";
import { isInDictionary, parseSettings, wordLength } from "../lib/validation";
import { nicknameFor, nicknameSuffix, splitLines } from "../lib/nicknames";
import { evaluateGuess, type Feedback } from "../lib/wordle";
import {
  SUDOKU_HINT_PENALTY, SUDOKU_LEVEL_LABELS, SUDOKU_LEVELS, SUDOKU_MAX_HINTS, SUDOKU_MAX_MISTAKES,
  isSudokuLevel, parseDaily, parsePlayState, type SudokuPlayState,
} from "../lib/sudoku";

type Ctx = Context<{ Bindings: Env }>;

export const api = new Hono<{ Bindings: Env }>();

interface PlayRow {
  puzzle_id: string;
  uid: string;
  entry_id: string;
  date: string;
  segment: string;
  access: string;
  guesses: string;
  attempts: number;
  won: number | null;
  time_seconds: number | null;
  archive: number;
  variant: string | null; // Sudoku: gewählte Stufe
}

// ─── Laden ──────────────────────────────────────────────────────

/** Aktives Rätsel; ein inaktives nur mit gültigem Vorschau-Token (Header X-Preview) aus dem Backend. */
async function loadPuzzle(c: Context<{ Bindings: Env }>, slug: string) {
  const puzzle = await c.env.DB.prepare("SELECT * FROM puzzles WHERE slug = ?").bind(slug).first<PuzzleRow>();
  if (!puzzle) return null;
  if (puzzle.active) return puzzle;
  return (await checkPreviewToken(c.env, puzzle.id, c.req.header("X-Preview"))) ? puzzle : null;
}

function maxAttempts(puzzle: PuzzleRow): number {
  const n = Number(parseSettings(puzzle).maxAttempts);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 6;
}

async function loadPauses(db: D1Database, puzzle: PuzzleRow) {
  const { results } = await db
    .prepare("SELECT * FROM puzzle_pauses WHERE puzzle_id = ?")
    .bind(puzzle.id)
    .all<PauseRow>();
  return results;
}

async function loadTodaysEntry(db: D1Database, puzzle: PuzzleRow, today: string, pauses: PauseRow[]) {
  const { entry } = await getEntryForDay(db, puzzle, today, isPuzzleDay(today, parseWeekdays(puzzle), pauses));
  return entry;
}

async function listLanguage(db: D1Database, listId: string) {
  const row = await db.prepare("SELECT language FROM word_lists WHERE id = ?").bind(listId).first<{ language: string }>();
  return row?.language ?? "de";
}

/** Ein früheres Wort, das schon einmal Tagesrätsel war (fürs Archiv). */
async function loadArchiveEntry(db: D1Database, puzzle: PuzzleRow, entryId: string, today: string) {
  return db
    .prepare("SELECT * FROM puzzle_entries WHERE id = ? AND puzzle_id = ? AND played_on IS NOT NULL AND played_on <= ?")
    .bind(entryId, puzzle.id, today)
    .first<EntryRow>();
}

/** Legt die Person an bzw. aktualisiert Segment und «zuletzt gesehen». */
async function upsertPlayer(db: D1Database, identity: Identity): Promise<PlayerRow> {
  const existing = await db.prepare("SELECT * FROM players WHERE uid = ?").bind(identity.uid).first<PlayerRow>();
  if (!existing) {
    await db.prepare("INSERT OR IGNORE INTO players (uid, segment) VALUES (?, ?)").bind(identity.uid, identity.segment).run();
    return { uid: identity.uid, segment: identity.segment, grace_until: null, grace_used_at: null, paywall_seen_at: null, converted_at: null };
  }
  const converted =
    identity.segment === "member" && existing.segment !== "member" && !existing.converted_at;
  await db
    .prepare(
      `UPDATE players SET segment = ?, last_seen = datetime('now'),
         converted_at = CASE WHEN ? THEN datetime('now') ELSE converted_at END
       WHERE uid = ?`,
    )
    .bind(identity.segment, converted ? 1 : 0, identity.uid)
    .run();
  return { ...existing, segment: identity.segment };
}

async function loadPlay(db: D1Database, puzzleId: string, uid: string, entryId: string) {
  return db
    .prepare("SELECT * FROM plays WHERE puzzle_id = ? AND uid = ? AND entry_id = ?")
    .bind(puzzleId, uid, entryId)
    .first<PlayRow>();
}

/**
 * Texte für einen Rätseltag. Texte mit Datum (show_on) erscheinen nur an diesem Tag; gibt es für einen
 * Platz (z.B. «Sprüche bei Sieg») an dem Tag einen solchen Text, ersetzt er die Zufallsauswahl.
 */
/** Die Aktion, die heute für diese Person läuft (Partner-Banner, Farbe, eigene Sprüche). */
async function activeActionFor(db: D1Database, puzzle: PuzzleRow, segment: "member" | "nonmember" | "former", day: string) {
  const { results } = await db
    .prepare("SELECT * FROM puzzle_actions WHERE puzzle_id = ? AND active = 1")
    .bind(puzzle.id)
    .all<ActionRow>();
  const group = segment === "member" ? "member" : "nonmember";
  return actionForDay(results.filter((a) => a.audience === "all" || a.audience === group), day);
}

function publicAction(puzzle: PuzzleRow, a: ActionRow | null) {
  if (!a) return null;
  return {
    name: a.name,
    emoji: a.emoji,
    label: a.partner_label,
    partnerName: a.partner_name,
    partnerUrl: a.partner_url,
    logoUrl: a.partner_logo_key ? `/${puzzle.slug}/partner/${a.id}?v=${encodeURIComponent(a.partner_logo_key)}` : null,
    accentColor: a.accent_color,
  };
}

/**
 * Gutschein für den heutigen Sieg. Nur mit Newsletter-Link; anonyme Gewinner:innen erfahren,
 * dass es ihn über den Newsletter gibt.
 */
async function voucherFor(db: D1Database, action: ActionRow | null, identity: Identity, won: boolean, day: string) {
  if (!action?.prize_enabled || !won) return null;
  const label = action.prize_label || "Gutschein";
  if (identity.segment === "anon") return { needsNewsletter: true, label, where: action.prize_where };
  const v = await issueVoucher(db, action, identity.uid, day);
  if (!v) return null;
  return { url: voucherUrl(v), label, where: action.prize_where, day: v.day, redeemed: !!v.redeemed_at };
}

async function messagesFor(
  db: D1Database,
  puzzle: PuzzleRow,
  segment: "member" | "nonmember" | "former",
  day: string,
  actionId: string | null,
) {
  // Ehemalige sehen dieselben Texte wie Nicht-Member
  const segments = ["all", segment === "former" ? "nonmember" : segment];
  const { results: all } = await db
    .prepare(
      `SELECT * FROM puzzle_messages
       WHERE puzzle_id = ? AND active = 1 AND segment IN (${segments.map(() => "?").join(", ")})
         AND (show_on IS NULL OR show_on = ?)
         AND (action_id IS NULL OR action_id = ?)
       ORDER BY sort_order, created_at`,
    )
    .bind(puzzle.id, ...segments, day, actionId ?? "")
    .all<MessageRow>();
  // Pro Platz: Tageskampagne vor Aktion vor den zufälligen Sprüchen
  const datedSlots = new Set(all.filter((m) => m.show_on).map((m) => m.slot));
  const actionSlots = new Set(all.filter((m) => m.action_id).map((m) => m.slot));
  const candidates = all.filter((m) =>
    datedSlots.has(m.slot) ? !!m.show_on
    : actionSlots.has(m.slot) ? !!m.action_id
    : true,
  );
  const results = candidates;
  const defaultUrl = segment === "member" ? null : puzzle.membership_url;
  const out: Record<Slot, { title: string | null; text: string; buttonText: string | null; buttonUrl: string | null; fromAction?: boolean }[]> = {
    win_title: [], win: [], lose: [], trial_hint: [], paywall: [],
  };
  for (const m of results) {
    if (segment === "member" && (m.slot === "trial_hint" || m.slot === "paywall")) continue;
    const url = m.button_url ?? defaultUrl;
    const hasButton = !!(m.button_text && url);
    out[m.slot].push({
      title: m.title,
      text: m.text,
      buttonText: hasButton ? m.button_text : null,
      buttonUrl: hasButton ? url : null,
      ...(m.action_id ? { fromAction: true } : {}),
    });
  }
  return { messages: out, ctaUrl: defaultUrl };
}

/** Box «Jetzt für den Newsletter anmelden» für Leute ohne Newsletter-ID */
function signupBox(puzzle: PuzzleRow) {
  return {
    title: puzzle.signup_title || "Jeden Morgen ein neues Rätsel",
    text: puzzle.signup_text || "Abonniere den Newsletter und rätsle jeden Tag mit.",
    buttonText: puzzle.signup_url ? puzzle.signup_button || "Newsletter abonnieren" : null,
    buttonUrl: puzzle.signup_url,
  };
}

function guessesWithFeedback(play: PlayRow, solution: string) {
  const guesses: string[] = JSON.parse(play.guesses);
  return guesses.map((g) => ({ letters: g.split(""), feedback: evaluateGuess(g, solution) }));
}

function publicPlay(play: PlayRow | null, entry: EntryRow) {
  if (!play) return null;
  const finished = play.won !== null;
  if (entry.solution === "SUDOKU") {
    const st = parsePlayState(play.guesses);
    const daily = parseDaily(entry.data);
    return {
      sudoku: st ? { level: st.level, grid: st.grid, hints: st.hints, mistakes: play.attempts } : null,
      finished,
      won: play.won === 1,
      solution: finished && st && daily ? daily[st.level].solution : null,
      timeSeconds: play.time_seconds,
    };
  }
  return {
    guesses: guessesWithFeedback(play, entry.solution),
    finished,
    won: play.won === 1,
    // Lösung erst nach Spielende
    solution: finished ? entry.solution : null,
    timeSeconds: play.time_seconds,
  };
}

async function readIdentity(c: Ctx, source: "query" | "body", body?: Record<string, unknown>) {
  if (source === "query") return resolveIdentity(c.req.query("id"), c.req.query("anon"));
  return resolveIdentity(body?.id, body?.anon);
}

// ─── Member-Extras (weiche Paywall) ─────────────────────────────

function graceActive(player: PlayerRow): boolean {
  return !!player.grace_until && new Date(player.grace_until) > new Date();
}

/** So viele beendete Tagesrätsel lang (pro Rätsel) sehen auch Nicht-Member alle Extras. */
const FREE_EXTRA_GAMES = 5;

/**
 * Sehen Statistik, Rangliste, das ganze Archiv und Zufallswörter. Ist die Paywall aus oder im
 * Testbetrieb, gibt es die Extras für alle. Sonst für Member, und für Nicht-Member mit Newsletter-ID
 * bis und mit dem Ergebnis ihres 5. Tagesrätsels: gesperrt wird, sobald das 6. beendet ist.
 * Archiv-Spiele und Zufallswörter zählen nicht mit.
 */
async function extrasUnlocked(db: D1Database, puzzle: PuzzleRow, identity: Identity, player: PlayerRow): Promise<boolean> {
  if (identity.segment === "member" || graceActive(player) || puzzle.paywall_mode !== "on") return true;
  if (identity.segment === "anon") return false;
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM plays WHERE puzzle_id = ? AND uid = ? AND archive = 0 AND won IS NOT NULL")
    .bind(puzzle.id, identity.uid)
    .first<{ n: number }>();
  return (row?.n ?? 0) <= FREE_EXTRA_GAMES;
}

/** Zugangsart für ein neues Spiel, wenn alle spielen dürfen. */
function freeAccessKind(identity: Identity, player: PlayerRow): AccessInfo["kind"] {
  if (identity.segment === "member") return "member";
  return graceActive(player) ? "grace" : "open";
}

/** Serie (sichtbar für alle) und volle Statistik der Tagesrätsel. */
async function dailyStats(db: D1Database, puzzle: PuzzleRow, uid: string) {
  const { results } = await db
    .prepare(
      `SELECT won, attempts, time_seconds, variant FROM plays
       WHERE puzzle_id = ? AND uid = ? AND won IS NOT NULL AND archive = 0
       ORDER BY date DESC, started_at DESC LIMIT 1000`,
    )
    .bind(puzzle.id, uid)
    .all<{ won: number; attempts: number; time_seconds: number | null; variant: string | null }>();
  let streak = 0;
  while (streak < results.length && results[streak].won === 1) streak++;
  let maxStreak = 0;
  let run = 0;
  for (const r of results) {
    run = r.won === 1 ? run + 1 : 0;
    maxStreak = Math.max(maxStreak, run);
  }
  const won = results.filter((r) => r.won === 1);
  let distribution: number[];
  if (puzzle.type === "sudoku") {
    // Sudoku: gelöste Rätsel pro Stufe
    distribution = SUDOKU_LEVELS.map((l) => won.filter((r) => r.variant === l).length);
  } else {
    distribution = new Array(maxAttempts(puzzle)).fill(0);
    for (const r of won) if (r.attempts >= 1 && r.attempts <= distribution.length) distribution[r.attempts - 1]++;
  }
  const times = won.map((r) => r.time_seconds).filter((t): t is number => t !== null);
  return {
    played: results.length,
    won: won.length,
    winRate: results.length ? Math.round((won.length / results.length) * 100) : 0,
    streak,
    maxStreak,
    distribution,
    bestTime: times.length ? Math.min(...times) : null,
    avgTime: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
  };
}

/** Anteil der heutigen Spieler:innen, die schlechter waren (weniger Versuche schlagen schnellere Zeit). */
async function rankFor(db: D1Database, play: PlayRow) {
  if (play.variant) {
    // Sudoku: gleiche Stufe, schnellere Zeit schlägt weniger Fehler
    const r = await db
      .prepare(
        `SELECT COUNT(*) AS total,
           SUM(CASE WHEN uid != ?1 AND (won = 0 OR COALESCE(time_seconds, 1e9) > COALESCE(?3, 1e9)
                 OR (COALESCE(time_seconds, 1e9) = COALESCE(?3, 1e9) AND attempts > ?2)) THEN 1 ELSE 0 END) AS worse
         FROM plays WHERE puzzle_id = ?4 AND entry_id = ?5 AND variant = ?6 AND archive = 0 AND won IS NOT NULL`,
      )
      .bind(play.uid, play.attempts, play.time_seconds, play.puzzle_id, play.entry_id, play.variant)
      .first<{ total: number; worse: number | null }>();
    const others = (r?.total ?? 1) - 1;
    return { percent: others > 0 ? Math.round(((r?.worse ?? 0) / others) * 100) : null };
  }
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN uid != ?1 AND (won = 0 OR attempts > ?2
               OR (attempts = ?2 AND COALESCE(time_seconds, 1e9) > COALESCE(?3, 1e9))) THEN 1 ELSE 0 END) AS worse
       FROM plays WHERE puzzle_id = ?4 AND entry_id = ?5 AND archive = 0 AND won IS NOT NULL`,
    )
    .bind(play.uid, play.attempts, play.time_seconds, play.puzzle_id, play.entry_id)
    .first<{ total: number; worse: number | null }>();
  const total = row?.total ?? 1;
  const others = total - 1;
  // Die Gesamtzahl der Spieler:innen wird bewusst nicht ans Spiel geschickt
  return { percent: others > 0 ? Math.round(((row?.worse ?? 0) / others) * 100) : null };
}

const LEADERBOARD_SIZE = 10;

interface LeaderRow {
  rank: number;
  name: string;
  attempts: number;
  time: number | null;
  me: boolean;
}

/** Tages-Rangliste: Gewinner:innen nach Versuchen, dann Zeit, dann wer zuerst fertig war. */
async function leaderboardFor(db: D1Database, puzzle: PuzzleRow, entryId: string, uid: string, variant: string | null) {
  // Wordle: weniger Versuche vor schnellerer Zeit. Sudoku (pro Stufe): schnellere Zeit vor weniger Fehlern.
  const sudoku = !!variant;
  const order = sudoku
    ? "COALESCE(time_seconds, 1e9) ASC, attempts ASC, finished_at ASC"
    : "attempts ASC, COALESCE(time_seconds, 1e9) ASC, finished_at ASC";
  const [k1, k2] = sudoku
    ? ["COALESCE(o.time_seconds, 1e9)", "o.attempts"]
    : ["o.attempts", "COALESCE(o.time_seconds, 1e9)"];
  const [m1, m2] = sudoku
    ? ["COALESCE(p.time_seconds, 1e9)", "p.attempts"]
    : ["p.attempts", "COALESCE(p.time_seconds, 1e9)"];
  const v = variant ?? "";
  const [top, mine, list] = await Promise.all([
    db.prepare(
      `SELECT uid, attempts, time_seconds FROM plays
       WHERE puzzle_id = ? AND entry_id = ? AND COALESCE(variant, '') = ? AND archive = 0 AND won = 1 ORDER BY ${order} LIMIT ?`,
    ).bind(puzzle.id, entryId, v, LEADERBOARD_SIZE).all<{ uid: string; attempts: number; time_seconds: number | null }>(),
    db.prepare(
      `SELECT p.attempts, p.time_seconds,
         (SELECT COUNT(*) FROM plays o WHERE o.puzzle_id = p.puzzle_id AND o.entry_id = p.entry_id
            AND COALESCE(o.variant, '') = COALESCE(p.variant, '')
            AND o.archive = 0 AND o.won = 1 AND (${k1} < ${m1}
              OR (${k1} = ${m1} AND ${k2} < ${m2})
              OR (${k1} = ${m1} AND ${k2} = ${m2} AND o.finished_at < p.finished_at))) + 1 AS rank
       FROM plays p WHERE p.puzzle_id = ? AND p.entry_id = ? AND p.uid = ? AND p.archive = 0 AND p.won = 1`,
    ).bind(puzzle.id, entryId, uid).first<{ attempts: number; time_seconds: number | null; rank: number }>(),
    puzzle.nickname_list_id
      ? db.prepare("SELECT prefixes, animals FROM nickname_lists WHERE id = ?").bind(puzzle.nickname_list_id)
          .first<{ prefixes: string; animals: string }>()
      : Promise.resolve(null),
  ]);
  const prefixes = splitLines(list?.prefixes ?? "");
  const animals = splitLines(list?.animals ?? "");
  const name = (u: string) => nicknameFor(u, prefixes, animals);
  const rows: LeaderRow[] = top.results.map((r, i) => ({
    rank: i + 1, name: name(r.uid), attempts: r.attempts, time: r.time_seconds, me: r.uid === uid,
  }));
  // Gleiche Namen in derselben Liste mit einer kleinen Nummer unterscheiden
  const counts = new Map<string, number>();
  rows.forEach((r) => counts.set(r.name, (counts.get(r.name) ?? 0) + 1));
  top.results.forEach((r, i) => { if (counts.get(rows[i].name)! > 1) rows[i].name += ` ${nicknameSuffix(r.uid)}`; });
  const myName = rows.find((r) => r.me)?.name ?? name(uid);
  return {
    top: rows,
    me: mine ? { rank: mine.rank, name: myName, attempts: mine.attempts, time: mine.time_seconds, me: true } : { rank: null, name: myName },
  };
}

interface ArchiveItem {
  id: string;
  date: string;
  status: "won" | "lost" | "started" | "new";
}

async function archiveInfo(
  db: D1Database,
  puzzle: PuzzleRow,
  identity: Identity,
  todaysEntryId: string | null,
  today: string,
  unlocked: boolean,
) {
  const list = await db
    .prepare(
      `SELECT e.id, e.played_on AS date, p.won, p.attempts
       FROM puzzle_entries e
       LEFT JOIN plays p ON p.puzzle_id = e.puzzle_id AND p.entry_id = e.id AND p.uid = ?
       WHERE e.puzzle_id = ? AND e.played_on IS NOT NULL AND e.played_on <= ? AND e.id != ?
       ORDER BY e.played_on DESC LIMIT 365`,
    )
    .bind(identity.uid, puzzle.id, today, todaysEntryId ?? "")
    .all();
  const items: ArchiveItem[] = (list.results as { id: string; date: string; won: number | null; attempts: number | null }[])
    .map((r) => ({
      id: r.id,
      date: r.date,
      status: r.won === 1 ? "won" : r.won === 0 ? "lost" : r.attempts !== null ? "started" : "new",
    }));
  // Das Archiv ist ganz hinter der Paywall: Nicht-Member haben keine Gratis-Archiv-Rätsel
  const freeRemaining = unlocked ? null : 0;
  return { unlocked, count: items.length, freeRemaining, items };
}

async function buildExtras(
  db: D1Database,
  puzzle: PuzzleRow,
  identity: Identity,
  player: PlayerRow,
  play: PlayRow,
  todaysEntryId: string | null,
  today: string,
) {
  const unlocked = await extrasUnlocked(db, puzzle, identity, player);
  const [stats, rank, archive, leaderboard] = await Promise.all([
    dailyStats(db, puzzle, identity.uid),
    play.archive === 0 && play.won === 1 ? rankFor(db, play) : Promise.resolve(null),
    archiveInfo(db, puzzle, identity, todaysEntryId, today, unlocked),
    // Rangliste nur fürs Tagesrätsel und nur mit Extras; gesperrt füllt der Browser Platzhalter
    play.archive === 0 && unlocked ? leaderboardFor(db, puzzle, play.entry_id, identity.uid, play.variant) : Promise.resolve(null),
  ]);
  return {
    unlocked,
    // Gesperrt: nur die Serie ist echt, den Rest füllt der Browser mit Platzhaltern
    stats: unlocked ? stats : { streak: stats.streak },
    rank: rank ? (unlocked ? rank : { percent: null, locked: true }) : null,
    leaderboard: play.archive === 0 ? (leaderboard ?? { locked: true }) : null,
    archive,
    // Zufallswort: gleiche Freischaltung wie das Archiv, nur bei Worträtseln
    random: unlocked && puzzle.type === "wordle",
  };
}

function puzzleInfo(puzzle: PuzzleRow) {
  return {
    name: puzzle.name,
    slug: puzzle.slug,
    accentColor: puzzle.accent_color,
    wordLength: wordLength(puzzle),
    maxAttempts: maxAttempts(puzzle),
    shareText: puzzle.share_text,
    weekdays: parseWeekdays(puzzle), // ISO 1=Mo … 7=So, für die Spielanleitung
    type: puzzle.type,
    ...(puzzle.type === "sudoku"
      ? { sudokuRules: { maxMistakes: SUDOKU_MAX_MISTAKES, maxHints: SUDOKU_MAX_HINTS, hintPenalty: SUDOKU_HINT_PENALTY, levels: SUDOKU_LEVEL_LABELS } }
      : {}),
  };
}

// ─── GET /api/:slug/state ───────────────────────────────────────
// ?entry=<id> lädt ein Archiv-Rätsel statt des heutigen.

api.get("/:slug/state", async (c) => {
  const db = c.env.DB;
  const puzzle = await loadPuzzle(c, c.req.param("slug"));
  if (!puzzle) return c.json({ ok: false, error: "Dieses Rätsel gibt es nicht." }, 404);
  const identity = await readIdentity(c, "query");
  if (!identity) return c.json({ ok: false, error: "Ungültige Anfrage." }, 400);

  const today = todayZurich();
  const pauses = await loadPauses(db, puzzle);
  const [todaysEntry, player] = await Promise.all([loadTodaysEntry(db, puzzle, today, pauses), upsertPlayer(db, identity)]);
  const segment = messageSegment(identity.segment);

  const info = puzzleInfo(puzzle);

  // Archiv-Rätsel?
  const requested = c.req.query("entry");
  let entry = todaysEntry;
  let archiveDate: string | null = null;
  if (requested && requested !== todaysEntry?.id) {
    const archived = await loadArchiveEntry(db, puzzle, requested, today);
    if (!archived) return c.json({ ok: false, error: "Dieses Archiv-Rätsel gibt es nicht." }, 404);
    entry = archived;
    archiveDate = archived.played_on;
  }

  // Aktionen gelten nur fürs heutige Rätsel, nicht im Archiv
  const action = archiveDate ? null : await activeActionFor(db, puzzle, segment, today);
  const { messages, ctaUrl } = await messagesFor(db, puzzle, segment, archiveDate ?? today, action?.id ?? null);
  const actionInfo = publicAction(puzzle, action);

  if (!entry) {
    return c.json({ ok: true, puzzle: info, segment, available: false, messages, ctaUrl, action: actionInfo });
  }

  const play = await loadPlay(db, puzzle.id, identity.uid, entry.id);
  const base = { trialRemaining: null, nextFree: null, graceUntil: null };

  let access: AccessInfo;
  if (play) {
    access = {
      ...base,
      kind: play.access as AccessInfo["kind"],
    };
  } else if (archiveDate) {
    const arch = await archiveInfo(db, puzzle, identity, todaysEntry?.id ?? null, today, await extrasUnlocked(db, puzzle, identity, player));
    access = arch.unlocked
      ? { ...base, kind: freeAccessKind(identity, player) }
      : arch.freeRemaining ? { ...base, kind: "trial", trialRemaining: arch.freeRemaining - 1 }
      : { ...base, kind: "blocked" };
  } else {
    // Das Tagesrätsel ist immer frei
    access = { ...base, kind: freeAccessKind(identity, player) };
  }

  const finished = play && play.won !== null;
  return c.json({
    ok: true,
    puzzle: info,
    segment,
    available: true,
    wordId: entry.id,
    archiveDate,
    // Sudoku: die Vorgaben der vier Stufen (ohne Lösungen)
    sudoku: entry.solution === "SUDOKU" ? sudokuGivens(entry) : undefined,
    play: publicPlay(play, entry),
    access,
    extras: finished && identity.segment !== "anon" ? await buildExtras(db, puzzle, identity, player, play, todaysEntry?.id ?? null, today) : null,
    signup: identity.segment === "anon" ? signupBox(puzzle) : null,
    messages,
    ctaUrl,
    action: actionInfo,
    voucher: play && !archiveDate ? await voucherFor(db, action, identity, play.won === 1, today) : null,
  });
});

// ─── GET /api/:slug/archive ─────────────────────────────────────

api.get("/:slug/archive", async (c) => {
  const db = c.env.DB;
  const puzzle = await loadPuzzle(c, c.req.param("slug"));
  if (!puzzle) return c.json({ ok: false, error: "Dieses Rätsel gibt es nicht." }, 404);
  const identity = await readIdentity(c, "query");
  if (!identity) return c.json({ ok: false, error: "Ungültige Anfrage." }, 400);
  const today = todayZurich();
  const pauses = await loadPauses(db, puzzle);
  const [todaysEntry, player] = await Promise.all([loadTodaysEntry(db, puzzle, today, pauses), upsertPlayer(db, identity)]);
  const archive = await archiveInfo(db, puzzle, identity, todaysEntry?.id ?? null, today, await extrasUnlocked(db, puzzle, identity, player));
  return c.json({ ok: true, archive });
});

// ─── POST /api/:slug/guess ──────────────────────────────────────

function sudokuGivens(entry: EntryRow) {
  const daily = parseDaily(entry.data);
  if (!daily) return null;
  return Object.fromEntries(SUDOKU_LEVELS.map((l) => [l, daily[l].puzzle]));
}

/** Prüft einen Rateversuch auf Länge und Wörterbuch. */
async function checkGuess(db: D1Database, puzzle: PuzzleRow, raw: unknown, solution: string) {
  const len = wordLength(puzzle);
  const guess = String(raw ?? "").trim().toUpperCase();
  if (!new RegExp(`^[A-Z]{${len}}$`).test(guess)) {
    return { error: `Bitte genau ${len} Buchstaben eingeben.` };
  }
  // Die Lösung gilt immer als gültig. Das Wörterbuch ist deutsch: bei Listen in anderen
  // Sprachen wird jedes Wort mit der richtigen Länge akzeptiert.
  const german = !puzzle.word_list_id || (await listLanguage(db, puzzle.word_list_id)) === "de";
  const valid = guess === solution || (len === 5 && german ? isInDictionary(guess) : true);
  return { guess, valid };
}

// ─── Zufallswort (Member-Extra) ─────────────────────────────────
// Eigene Tabelle random_plays: zählt nicht für Serie, Statistik, Rangliste oder Gutscheine.

interface RandomPlayRow {
  id: string;
  word: string;
  guesses: string;
  attempts: number;
  won: number | null;
}

async function randomAllowed(db: D1Database, puzzle: PuzzleRow, identity: Identity) {
  if (identity.segment === "anon") return null;
  const player = await upsertPlayer(db, identity);
  return await extrasUnlocked(db, puzzle, identity, player) ? player : null;
}

/** Startet ein Zufallswort oder setzt ein angefangenes fort. */
api.post("/:slug/random", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) return c.json({ ok: false, error: "Ungültige Anfrage." }, 400);
  const puzzle = await loadPuzzle(c, c.req.param("slug"));
  if (!puzzle || puzzle.type !== "wordle") return c.json({ ok: false, error: "Dieses Rätsel gibt es nicht." }, 404);
  const identity = await readIdentity(c, "body", body);
  if (!identity) return c.json({ ok: false, error: "Ungültige Anfrage." }, 400);
  const player = await randomAllowed(db, puzzle, identity);
  if (!player) return c.json({ ok: false, error: "Zufallswörter gibt es nur für Member." }, 402);

  const today = todayZurich();
  let play = await db
    .prepare("SELECT * FROM random_plays WHERE puzzle_id = ? AND uid = ? AND won IS NULL ORDER BY started_at DESC LIMIT 1")
    .bind(puzzle.id, identity.uid)
    .first<RandomPlayRow>();
  if (!play) {
    const todaysEntry = await loadTodaysEntry(db, puzzle, today, await loadPauses(db, puzzle));
    const word = await randomWord(db, puzzle, identity.uid, wordLength(puzzle), todaysEntry?.solution ?? null);
    if (!word) return c.json({ ok: false, error: "Im Moment gibt es keine Zufallswörter." }, 404);
    play = { id: crypto.randomUUID(), word, guesses: "[]", attempts: 0, won: null };
    await db
      .prepare("INSERT INTO random_plays (id, puzzle_id, uid, word, date) VALUES (?, ?, ?, ?, ?)")
      .bind(play.id, puzzle.id, identity.uid, word, today)
      .run();
  }
  const segment = messageSegment(identity.segment);
  // Weder Tageskampagnen noch Aktionen: die gehören zum Rätsel des Tages
  const { messages, ctaUrl } = await messagesFor(db, puzzle, segment, "", null);
  const guesses: string[] = JSON.parse(play.guesses);
  return c.json({
    ok: true,
    puzzle: puzzleInfo(puzzle),
    segment,
    available: true,
    random: true,
    wordId: play.id,
    archiveDate: null,
    play: guesses.length
      ? {
          guesses: guesses.map((g) => ({ letters: g.split(""), feedback: evaluateGuess(g, play.word) })),
          finished: false, won: false, solution: null, timeSeconds: null,
        }
      : null,
    access: { kind: freeAccessKind(identity, player), trialRemaining: null, nextFree: null, graceUntil: null },
    extras: null,
    signup: null,
    messages,
    ctaUrl,
    action: null,
    voucher: null,
  });
});

async function randomGuess(c: Ctx, puzzle: PuzzleRow, identity: Identity, body: Record<string, unknown>) {
  const db = c.env.DB;
  const player = await randomAllowed(db, puzzle, identity);
  if (!player) return c.json({ error: "Zufallswörter gibt es nur für Member." }, 403);
  const play = await db
    .prepare("SELECT * FROM random_plays WHERE id = ? AND puzzle_id = ? AND uid = ?")
    .bind(String(body.wordId ?? ""), puzzle.id, identity.uid)
    .first<RandomPlayRow>();
  if (!play || play.won !== null) return c.json({ error: "Dieses Zufallswort ist schon gespielt.", reload: true }, 409);

  const checked = await checkGuess(db, puzzle, body.guess, play.word);
  if ("error" in checked) return c.json({ error: checked.error }, 400);
  if (!checked.valid) return c.json({ validWord: false });

  const feedback: Feedback[] = evaluateGuess(checked.guess, play.word);
  const solved = feedback.every((f) => f === "correct");
  const attempts = play.attempts + 1;
  const finished = solved || attempts >= maxAttempts(puzzle);
  const elapsed = Number(body.elapsedSeconds);
  const timeSeconds = finished && Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 86400 ? Math.round(elapsed) : null;
  // attempts = alter Wert: verhindert, dass zwei gleichzeitige Versuche beide zählen
  const res = await db
    .prepare(
      `UPDATE random_plays SET guesses = ?, attempts = ?, won = ?, time_seconds = ?,
         finished_at = CASE WHEN ? THEN datetime('now') ELSE NULL END
       WHERE id = ? AND attempts = ? AND won IS NULL`,
    )
    .bind(JSON.stringify([...JSON.parse(play.guesses), checked.guess]), attempts, finished ? (solved ? 1 : 0) : null,
      timeSeconds, finished ? 1 : 0, play.id, play.attempts)
    .run();
  if (res.meta.changes !== 1) return c.json({ error: "Bitte Seite neu laden.", reload: true }, 409);

  let extras = null;
  if (finished) {
    const today = todayZurich();
    const todaysEntry = await loadTodaysEntry(db, puzzle, today, await loadPauses(db, puzzle));
    extras = {
      unlocked: true, stats: null, rank: null, leaderboard: null, random: true,
      archive: await archiveInfo(db, puzzle, identity, todaysEntry?.id ?? null, today, true),
    };
  }
  return c.json({ validWord: true, feedback, solved, finished, solution: finished ? play.word : null, extras, voucher: null });
}

api.post("/:slug/guess", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) return c.json({ error: "Ungültige Anfrage." }, 400);
  const puzzle = await loadPuzzle(c, c.req.param("slug"));
  if (!puzzle || puzzle.type === "sudoku") return c.json({ error: "Dieses Rätsel gibt es nicht." }, 404);
  const identity = await readIdentity(c, "body", body);
  if (!identity) return c.json({ error: "Ungültige Anfrage." }, 400);

  if (body.random === true) return randomGuess(c, puzzle, identity, body);

  const today = todayZurich();
  const pauses = await loadPauses(db, puzzle);
  const todaysEntry = await loadTodaysEntry(db, puzzle, today, pauses);
  const isArchive = body.archive === true;
  let entry: EntryRow | null;
  if (isArchive) {
    entry = typeof body.wordId === "string" ? await loadArchiveEntry(db, puzzle, body.wordId, today) : null;
    if (!entry || entry.id === todaysEntry?.id) return c.json({ error: "Dieses Archiv-Rätsel gibt es nicht.", reload: true }, 409);
  } else {
    entry = todaysEntry;
    if (!entry) return c.json({ error: "Aktuell ist kein Rätsel verfügbar." }, 503);
    if (body.wordId && body.wordId !== entry.id) {
      return c.json({ error: "Es gibt ein neues Rätsel. Bitte Seite neu laden.", reload: true }, 409);
    }
  }

  const checked = await checkGuess(db, puzzle, body.guess, entry.solution);
  if ("error" in checked) return c.json({ error: checked.error }, 400);
  const { guess, valid } = checked;
  if (!valid) return c.json({ validWord: false });

  const player = await upsertPlayer(db, identity);
  let play = await loadPlay(db, puzzle.id, identity.uid, entry.id);

  if (!play) {
    let kind: AccessInfo["kind"];
    if (isArchive) {
      const arch = await archiveInfo(db, puzzle, identity, todaysEntry?.id ?? null, today, await extrasUnlocked(db, puzzle, identity, player));
      kind = arch.unlocked ? freeAccessKind(identity, player) : arch.freeRemaining ? "trial" : "blocked";
      if (kind === "blocked") return c.json({ archiveLocked: true }, 402);
    } else {
      // Das Tagesrätsel ist immer frei
      kind = freeAccessKind(identity, player);
    }
    await db
      .prepare(
        "INSERT OR IGNORE INTO plays (puzzle_id, uid, entry_id, date, segment, access, archive) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(puzzle.id, identity.uid, entry.id, today, identity.segment, kind, isArchive ? 1 : 0)
      .run();
    play = await loadPlay(db, puzzle.id, identity.uid, entry.id);
    if (!play) return c.json({ error: "Spiel konnte nicht gestartet werden." }, 500);
  }

  const max = maxAttempts(puzzle);
  if (play.won !== null || play.attempts >= max) {
    return c.json({ error: "Dieses Rätsel hast du schon gespielt.", reload: true }, 409);
  }

  const feedback: Feedback[] = evaluateGuess(guess, entry.solution);
  const solved = feedback.every((f) => f === "correct");
  const attempts = play.attempts + 1;
  const finished = solved || attempts >= max;
  const guesses = [...JSON.parse(play.guesses), guess];
  const elapsed = Number(body.elapsedSeconds);
  const timeSeconds = finished && Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 86400 ? Math.round(elapsed) : null;

  // attempts = alter Wert: verhindert, dass zwei gleichzeitige Versuche beide zählen
  const res = await db
    .prepare(
      `UPDATE plays SET guesses = ?, attempts = ?, won = ?, time_seconds = ?,
         finished_at = CASE WHEN ? THEN datetime('now') ELSE NULL END
       WHERE puzzle_id = ? AND uid = ? AND entry_id = ? AND attempts = ?`,
    )
    .bind(JSON.stringify(guesses), attempts, finished ? (solved ? 1 : 0) : null, timeSeconds, finished ? 1 : 0,
      puzzle.id, identity.uid, entry.id, play.attempts)
    .run();
  if (res.meta.changes !== 1) return c.json({ error: "Bitte Seite neu laden.", reload: true }, 409);

  const done: PlayRow = { ...play, attempts, won: finished ? (solved ? 1 : 0) : null, time_seconds: timeSeconds };
  // Gutschein nur fürs Rätsel des Tages, nie im Archiv
  const voucher = solved && !isArchive
    ? await voucherFor(db, await activeActionFor(db, puzzle, messageSegment(identity.segment), today), identity, true, today)
    : null;
  return c.json({
    validWord: true,
    feedback,
    solved,
    finished,
    solution: finished ? entry.solution : null,
    extras: finished && identity.segment !== "anon" ? await buildExtras(db, puzzle, identity, player, done, todaysEntry?.id ?? null, today) : null,
    voucher,
  });
});

// ─── POST /api/:slug/sudoku ─────────────────────────────────────
// action: "start" (Stufe wählen), "move" (Zahl setzen), "hint" (ein Feld aufdecken).
// Die Lösung bleibt auf dem Server; jede Zahl wird hier geprüft.

api.post("/:slug/sudoku", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) return c.json({ error: "Ungültige Anfrage." }, 400);
  const puzzle = await loadPuzzle(c, c.req.param("slug"));
  if (!puzzle || puzzle.type !== "sudoku") return c.json({ error: "Dieses Rätsel gibt es nicht." }, 404);
  const identity = await readIdentity(c, "body", body);
  if (!identity) return c.json({ error: "Ungültige Anfrage." }, 400);

  const today = todayZurich();
  const pauses = await loadPauses(db, puzzle);
  const todaysEntry = await loadTodaysEntry(db, puzzle, today, pauses);
  const isArchive = body.archive === true;
  let entry: EntryRow | null;
  if (isArchive) {
    entry = typeof body.wordId === "string" ? await loadArchiveEntry(db, puzzle, body.wordId, today) : null;
    if (!entry || entry.id === todaysEntry?.id) return c.json({ error: "Dieses Archiv-Rätsel gibt es nicht.", reload: true }, 409);
  } else {
    entry = todaysEntry;
    if (!entry) return c.json({ error: "Aktuell ist kein Rätsel verfügbar." }, 503);
    if (body.wordId && body.wordId !== entry.id) {
      return c.json({ error: "Es gibt ein neues Rätsel. Bitte Seite neu laden.", reload: true }, 409);
    }
  }
  const daily = parseDaily(entry.data);
  if (!daily) return c.json({ error: "Dieses Sudoku ist fehlerhaft." }, 500);

  const player = await upsertPlayer(db, identity);
  let play = await loadPlay(db, puzzle.id, identity.uid, entry.id);
  const action = body.action;

  if (action === "start") {
    if (!isSudokuLevel(body.level)) return c.json({ error: "Unbekannte Stufe." }, 400);
    if (!play) {
      let kind: AccessInfo["kind"];
      if (isArchive) {
        const arch = await archiveInfo(db, puzzle, identity, todaysEntry?.id ?? null, today, await extrasUnlocked(db, puzzle, identity, player));
        kind = arch.unlocked ? freeAccessKind(identity, player) : arch.freeRemaining ? "trial" : "blocked";
        if (kind === "blocked") return c.json({ archiveLocked: true }, 402);
      } else {
        kind = freeAccessKind(identity, player);
      }
      const st: SudokuPlayState = { level: body.level, grid: daily[body.level].puzzle, hints: 0 };
      await db
        .prepare(
          `INSERT OR IGNORE INTO plays (puzzle_id, uid, entry_id, date, segment, access, archive, guesses, variant)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(puzzle.id, identity.uid, entry.id, today, identity.segment, kind, isArchive ? 1 : 0, JSON.stringify(st), body.level)
        .run();
      play = await loadPlay(db, puzzle.id, identity.uid, entry.id);
      if (!play) return c.json({ error: "Spiel konnte nicht gestartet werden." }, 500);
    }
    // Wer schon eine Stufe gewählt hat, bekommt diese zurück
    return c.json({ ok: true, play: publicPlay(play, entry) });
  }

  if (action !== "move" && action !== "hint") return c.json({ error: "Ungültige Anfrage." }, 400);
  const st = play ? parsePlayState(play.guesses) : null;
  if (!play || !st) return c.json({ error: "Bitte zuerst eine Stufe wählen.", reload: true }, 409);
  if (play.won !== null) return c.json({ error: "Dieses Rätsel hast du schon gespielt.", reload: true }, 409);
  const solution = daily[st.level].solution;

  let cell = Number(body.cell);
  let mistakes = play.attempts;
  let hints = st.hints;
  let correct = true;
  let value: string;
  if (action === "move") {
    value = String(body.value ?? "");
    if (!Number.isInteger(cell) || cell < 0 || cell > 80 || !/^[1-9]$/.test(value)) {
      return c.json({ error: "Ungültiger Zug." }, 400);
    }
    // Schon richtig gesetzt: nichts zu tun
    if (st.grid[cell] !== "0") return c.json({ ok: true, already: true, cell, value: st.grid[cell], correct: true, mistakes, hints, finished: false });
    correct = value === solution[cell];
    if (!correct) mistakes++;
  } else {
    if (hints >= SUDOKU_MAX_HINTS) return c.json({ error: "Keine Tipps mehr übrig." }, 400);
    // Gewähltes leeres Feld, sonst ein zufälliges leeres
    if (!Number.isInteger(cell) || cell < 0 || cell > 80 || st.grid[cell] !== "0") {
      const empty = [...st.grid].map((v, i) => (v === "0" ? i : -1)).filter((i) => i >= 0);
      if (!empty.length) return c.json({ error: "Kein leeres Feld mehr." }, 400);
      cell = empty[Math.floor(Math.random() * empty.length)];
    }
    value = solution[cell];
    hints++;
  }

  const grid = correct ? st.grid.slice(0, cell) + value + st.grid.slice(cell + 1) : st.grid;
  const solved = grid === solution;
  const lost = mistakes >= SUDOKU_MAX_MISTAKES;
  const finished = solved || lost;
  const elapsed = Number(body.elapsedSeconds);
  // Jeder Tipp kostet Strafzeit, damit die Rangliste fair bleibt
  const timeSeconds = finished && Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 86400
    ? Math.round(elapsed) + hints * SUDOKU_HINT_PENALTY
    : null;
  const next: SudokuPlayState = { level: st.level, grid, hints };

  // Alter Stand als Bedingung: verhindert, dass zwei gleichzeitige Züge sich überschreiben
  const res = await db
    .prepare(
      `UPDATE plays SET guesses = ?, attempts = ?, won = ?, time_seconds = ?,
         finished_at = CASE WHEN ? THEN datetime('now') ELSE NULL END
       WHERE puzzle_id = ? AND uid = ? AND entry_id = ? AND attempts = ? AND guesses = ?`,
    )
    .bind(JSON.stringify(next), mistakes, finished ? (solved ? 1 : 0) : null, timeSeconds, finished ? 1 : 0,
      puzzle.id, identity.uid, entry.id, play.attempts, play.guesses)
    .run();
  if (res.meta.changes !== 1) return c.json({ error: "Bitte Seite neu laden.", reload: true }, 409);

  const done: PlayRow = { ...play, guesses: JSON.stringify(next), attempts: mistakes, won: finished ? (solved ? 1 : 0) : null, time_seconds: timeSeconds };
  const voucher = solved && !isArchive
    ? await voucherFor(db, await activeActionFor(db, puzzle, messageSegment(identity.segment), today), identity, true, today)
    : null;
  return c.json({
    ok: true,
    cell,
    value,
    correct,
    mistakes,
    hints,
    finished,
    won: solved,
    timeSeconds,
    solution: finished ? solution : null,
    extras: finished && identity.segment !== "anon" ? await buildExtras(db, puzzle, identity, player, done, todaysEntry?.id ?? null, today) : null,
    voucher,
  });
});

// ─── POST /api/:slug/teaser (Member-Teaser gesehen/angeklickt) ──

const TEASER_KINDS = ["stats", "rank", "leaderboard", "archive", "cta"];

api.post("/:slug/teaser", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const identity = body ? resolveIdentity(body.id, body.anon) : null;
  if (!body || !identity) return c.json({ ok: false }, 400);
  const kinds = (Array.isArray(body.kinds) ? body.kinds : [body.kind]).filter(
    (k): k is string => typeof k === "string" && TEASER_KINDS.includes(k),
  );
  const action = body.action === "click" ? "click" : "view";
  if (kinds.length === 0) return c.json({ ok: false }, 400);
  const puzzle = await loadPuzzle(c, c.req.param("slug"));
  if (!puzzle) return c.json({ ok: false }, 404);
  const today = todayZurich();
  await db.batch(kinds.map((kind) =>
    db.prepare("INSERT OR IGNORE INTO teaser_events (puzzle_id, uid, date, segment, kind, action) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(puzzle.id, identity.uid, today, identity.segment, kind, action),
  ));
  return c.json({ ok: true });
});
