import { Hono } from "hono";
import type { Context } from "hono";
import { actionForDay } from "../lib/actions";
import { checkPreviewToken } from "../lib/auth";
import { issueVoucher, voucherUrl } from "../lib/vouchers";
import { computeAccess, GRACE_COOLDOWN_DAYS, GRACE_HOURS, type AccessInfo, type PlayerRow } from "../lib/access";
import { todayZurich, zurichMidnightMs } from "../lib/dates";
import { messageSegment, resolveIdentity, type Identity } from "../lib/identity";
import { getEntryForDay, isPuzzleDay, nextPuzzleDay, parseWeekdays } from "../lib/schedule";
import type { ActionRow, EntryRow, Env, MessageRow, PauseRow, PuzzleRow, Slot } from "../lib/types";
import { isInDictionary, parseSettings, wordLength } from "../lib/validation";
import { nicknameFor, nicknameSuffix, splitLines } from "../lib/nicknames";
import { evaluateGuess, type Feedback } from "../lib/wordle";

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

async function recordPaywallView(db: D1Database, puzzleId: string, identity: Identity, today: string, shadow: boolean) {
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO paywall_views (puzzle_id, uid, date, segment, shadow) VALUES (?, ?, ?, ?, ?)")
      .bind(puzzleId, identity.uid, today, identity.segment, shadow ? 1 : 0),
    ...(shadow ? [] : [
      db.prepare("UPDATE players SET paywall_seen_at = COALESCE(paywall_seen_at, datetime('now')) WHERE uid = ?").bind(identity.uid),
    ]),
  ]);
}

/** Wie viele Gratis-Spiele nach den bisherigen noch übrig sind (harte Paywall). */
async function trialRemaining(db: D1Database, puzzle: PuzzleRow, uid: string) {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM plays WHERE puzzle_id = ? AND uid = ? AND access != 'member' AND archive = 0")
    .bind(puzzle.id, uid)
    .first<{ n: number }>();
  return Math.max(0, puzzle.trial_limit - (row?.n ?? 0));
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
  // Ehemalige bekommen ihre eigenen Rückhol-Texte; wo es für einen Platz keine gibt, die Nicht-Member-Texte.
  const segments = segment === "former" ? ["all", "nonmember", "former"] : ["all", segment];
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
  const formerSlots = new Set(candidates.filter((m) => m.segment === "former").map((m) => m.slot));
  const results = candidates.filter((m) => !(m.segment === "nonmember" && formerSlots.has(m.slot)));
  const defaultUrl =
    segment === "nonmember" ? puzzle.membership_url
    : segment === "former" ? puzzle.winback_url ?? puzzle.membership_url
    : null;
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

function guessesWithFeedback(play: PlayRow, solution: string) {
  const guesses: string[] = JSON.parse(play.guesses);
  return guesses.map((g) => ({ letters: g.split(""), feedback: evaluateGuess(g, solution) }));
}

function publicPlay(play: PlayRow | null, entry: EntryRow) {
  if (!play) return null;
  const finished = play.won !== null;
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

/**
 * Sehen Statistik, Rang und das ganze Archiv. Ist die Paywall aus oder im Testbetrieb,
 * gibt es die Extras für alle.
 */
function extrasUnlocked(puzzle: PuzzleRow, identity: Identity, player: PlayerRow): boolean {
  return identity.segment === "member" || graceActive(player) || puzzle.paywall_mode !== "on";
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
      `SELECT won, attempts, time_seconds FROM plays
       WHERE puzzle_id = ? AND uid = ? AND won IS NOT NULL AND archive = 0
       ORDER BY date DESC, started_at DESC LIMIT 1000`,
    )
    .bind(puzzle.id, uid)
    .all<{ won: number; attempts: number; time_seconds: number | null }>();
  let streak = 0;
  while (streak < results.length && results[streak].won === 1) streak++;
  let maxStreak = 0;
  let run = 0;
  for (const r of results) {
    run = r.won === 1 ? run + 1 : 0;
    maxStreak = Math.max(maxStreak, run);
  }
  const won = results.filter((r) => r.won === 1);
  const distribution = new Array(maxAttempts(puzzle)).fill(0);
  for (const r of won) if (r.attempts >= 1 && r.attempts <= distribution.length) distribution[r.attempts - 1]++;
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
async function leaderboardFor(db: D1Database, puzzle: PuzzleRow, entryId: string, uid: string) {
  const order = "attempts ASC, COALESCE(time_seconds, 1e9) ASC, finished_at ASC";
  const [top, mine, list] = await Promise.all([
    db.prepare(
      `SELECT uid, attempts, time_seconds FROM plays
       WHERE puzzle_id = ? AND entry_id = ? AND archive = 0 AND won = 1 ORDER BY ${order} LIMIT ?`,
    ).bind(puzzle.id, entryId, LEADERBOARD_SIZE).all<{ uid: string; attempts: number; time_seconds: number | null }>(),
    db.prepare(
      `SELECT p.attempts, p.time_seconds,
         (SELECT COUNT(*) FROM plays o WHERE o.puzzle_id = p.puzzle_id AND o.entry_id = p.entry_id
            AND o.archive = 0 AND o.won = 1 AND (o.attempts < p.attempts
              OR (o.attempts = p.attempts AND COALESCE(o.time_seconds, 1e9) < COALESCE(p.time_seconds, 1e9))
              OR (o.attempts = p.attempts AND COALESCE(o.time_seconds, 1e9) = COALESCE(p.time_seconds, 1e9)
                  AND o.finished_at < p.finished_at))) + 1 AS rank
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
  pauses: PauseRow[],
) {
  const unlocked = extrasUnlocked(puzzle, identity, player);
  const [stats, rank, archive, leaderboard] = await Promise.all([
    dailyStats(db, puzzle, identity.uid),
    play.archive === 0 && play.won === 1 ? rankFor(db, play) : Promise.resolve(null),
    archiveInfo(db, puzzle, identity, todaysEntryId, today, unlocked),
    // Rangliste nur fürs Tagesrätsel und nur für Member; gesperrt füllt der Browser Platzhalter
    play.archive === 0 && unlocked ? leaderboardFor(db, puzzle, play.entry_id, identity.uid) : Promise.resolve(null),
  ]);
  const next = nextPuzzleDay(today, parseWeekdays(puzzle), pauses);
  return {
    unlocked,
    // Gesperrt: nur die Serie ist echt, den Rest füllt der Browser mit Platzhaltern
    stats: unlocked ? stats : { streak: stats.streak },
    rank: rank ? (unlocked ? rank : { percent: null, locked: true }) : null,
    leaderboard: play.archive === 0 ? (leaderboard ?? { locked: true }) : null,
    nextPuzzleInSeconds: next ? Math.max(0, Math.round((zurichMidnightMs(next) - Date.now()) / 1000)) : null,
    archive,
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

  const info = {
    name: puzzle.name,
    slug: puzzle.slug,
    accentColor: puzzle.accent_color,
    wordLength: wordLength(puzzle),
    maxAttempts: maxAttempts(puzzle),
    shareText: puzzle.share_text,
    weekdays: parseWeekdays(puzzle), // ISO 1=Mo … 7=So, für die Spielanleitung
    paywallStyle: puzzle.paywall_style,
  };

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
  const graceUsed = player.grace_used_at
    && Date.now() - new Date(player.grace_used_at).getTime() < GRACE_COOLDOWN_DAYS * 86400_000;
  const base = { trialRemaining: null, nextFree: null, graceUntil: null };

  let access: AccessInfo;
  if (play) {
    access = {
      ...base,
      kind: play.access as AccessInfo["kind"],
      trialRemaining: play.access === "trial" && !archiveDate ? await trialRemaining(db, puzzle, identity.uid) : null,
    };
  } else if (archiveDate) {
    const arch = await archiveInfo(db, puzzle, identity, todaysEntry?.id ?? null, today, extrasUnlocked(puzzle, identity, player));
    access = arch.unlocked
      ? { ...base, kind: freeAccessKind(identity, player) }
      : arch.freeRemaining ? { ...base, kind: "trial", trialRemaining: arch.freeRemaining - 1 }
      : { ...base, kind: "blocked" };
  } else if (puzzle.paywall_style === "soft") {
    access = { ...base, kind: freeAccessKind(identity, player) };
  } else {
    access = await computeAccess(db, puzzle, player, identity.segment, today);
    if (access.kind === "blocked" || access.kind === "shadow") {
      await recordPaywallView(db, puzzle.id, identity, today, access.kind === "shadow");
    }
    // Im Testbetrieb merkt die Person nichts
    if (access.kind === "shadow") access = { ...access, kind: "open", nextFree: null };
  }

  const finished = play && play.won !== null;
  return c.json({
    ok: true,
    puzzle: info,
    segment,
    available: true,
    wordId: entry.id,
    archiveDate,
    play: publicPlay(play, entry),
    access,
    graceAvailable: !graceUsed,
    extras: finished ? await buildExtras(db, puzzle, identity, player, play, todaysEntry?.id ?? null, today, pauses) : null,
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
  const archive = await archiveInfo(db, puzzle, identity, todaysEntry?.id ?? null, today, extrasUnlocked(puzzle, identity, player));
  return c.json({ ok: true, archive });
});

// ─── POST /api/:slug/guess ──────────────────────────────────────

api.post("/:slug/guess", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) return c.json({ error: "Ungültige Anfrage." }, 400);
  const puzzle = await loadPuzzle(c, c.req.param("slug"));
  if (!puzzle) return c.json({ error: "Dieses Rätsel gibt es nicht." }, 404);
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

  const len = wordLength(puzzle);
  const guess = String(body.guess ?? "").trim().toUpperCase();
  if (!new RegExp(`^[A-Z]{${len}}$`).test(guess)) {
    return c.json({ error: `Bitte genau ${len} Buchstaben eingeben.` }, 400);
  }
  // Die Lösung gilt immer als gültig. Das Wörterbuch ist deutsch: bei Listen in anderen
  // Sprachen wird jedes Wort mit der richtigen Länge akzeptiert.
  const german = !puzzle.word_list_id || (await listLanguage(db, puzzle.word_list_id)) === "de";
  const valid = guess === entry.solution || (len === 5 && german ? isInDictionary(guess) : true);
  if (!valid) return c.json({ validWord: false });

  const player = await upsertPlayer(db, identity);
  let play = await loadPlay(db, puzzle.id, identity.uid, entry.id);

  if (!play) {
    let kind: AccessInfo["kind"];
    if (isArchive) {
      const arch = await archiveInfo(db, puzzle, identity, todaysEntry?.id ?? null, today, extrasUnlocked(puzzle, identity, player));
      kind = arch.unlocked ? freeAccessKind(identity, player) : arch.freeRemaining ? "trial" : "blocked";
      if (kind === "blocked") return c.json({ archiveLocked: true }, 402);
    } else if (puzzle.paywall_style === "soft") {
      kind = freeAccessKind(identity, player);
    } else {
      const access = await computeAccess(db, puzzle, player, identity.segment, today);
      if (access.kind === "blocked") {
        await recordPaywallView(db, puzzle.id, identity, today, false);
        return c.json({ paywall: true, access }, 402);
      }
      kind = access.kind;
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
    extras: finished ? await buildExtras(db, puzzle, identity, player, done, todaysEntry?.id ?? null, today, pauses) : null,
    trialRemaining:
      play.access === "trial" && !isArchive && attempts === 1 ? await trialRemaining(db, puzzle, identity.uid) : null,
    voucher,
  });
});

// ─── POST /api/:slug/teaser (Member-Teaser gesehen/angeklickt) ──

const TEASER_KINDS = ["stats", "rank", "leaderboard", "archive", "countdown", "cta"];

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

// ─── POST /api/:slug/grace («Ich bin schon Member») ─────────────

api.post("/:slug/grace", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const identity = body ? resolveIdentity(body.id, body.anon) : null;
  if (!identity) return c.json({ ok: false, error: "Ungültige Anfrage." }, 400);
  const puzzle = await loadPuzzle(c, c.req.param("slug"));
  if (!puzzle) return c.json({ ok: false, error: "Dieses Rätsel gibt es nicht." }, 404);

  const player = await upsertPlayer(db, identity);
  if (player.grace_used_at) {
    const since = Date.now() - new Date(player.grace_used_at).getTime();
    if (since < GRACE_COOLDOWN_DAYS * 86400_000) {
      return c.json({
        ok: false,
        error: "Du hast die vorläufige Freischaltung schon genutzt. Sobald dein Member-Status bei uns angekommen ist (meist innert eines Tages), kannst du wieder unbegrenzt spielen.",
      });
    }
  }
  const until = new Date(Date.now() + GRACE_HOURS * 3600_000).toISOString();
  await db
    .prepare("UPDATE players SET grace_until = ?, grace_used_at = ? WHERE uid = ?")
    .bind(until, new Date().toISOString(), identity.uid)
    .run();
  return c.json({ ok: true, graceUntil: until });
});
