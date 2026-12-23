import { Hono } from "hono";
import type { Context } from "hono";
import type { FC } from "hono/jsx";
import {
  authMode,
  checkPassword,
  clientIp,
  endSession,
  isLockedOut,
  previewToken,
  LOCKOUT_MINUTES,
  recordFailedLogin,
  requireAdmin,
  startSession,
} from "../lib/auth";
import { actionForDay, actionSkipDates, actionWeekdays, describeSchedule, nextActionDates, parseDateInput } from "../lib/actions";
import { addDays, formatDateCH, isoWeek, isoWeekday, todayZurich, WEEKDAYS_LONG } from "../lib/dates";
import { isPuzzleDay, parseWeekdays, projectDates, savePuzzleOrder, upcomingListWords } from "../lib/schedule";
import {
  ACTION_AUDIENCES,
  LIST_LANGUAGES,
  PUZZLE_TYPES,
  SEGMENTS,
  SLOTS,
  type ActionAudience,
  type ActionRow,
  type EntryRow,
  type Env,
  type ListLanguage,
  type NicknameListRow,
  type WordListItemRow,
  type WordListRow,
  type MessageRow,
  type PauseRow,
  type PaywallMode,
  type PuzzleRow,
  type PuzzleType,
  type Segment,
  type Slot,
} from "../lib/types";
import {
  isInDictionary,
  normalizeColor,
  normalizeUrl,
  splitSolutions,
  validateSlug,
  validateWordleSolution,
  wordLength,
} from "../lib/validation";
import { ConfirmButton, Flash, Layout, PuzzleHeader } from "./ui";
import { HelpContent } from "./help";
import { SUDOKU_LEVEL_LABELS, SUDOKU_LEVELS } from "../lib/sudoku";
import { nicknameFor, splitLines } from "../lib/nicknames";

type AppEnv = { Bindings: Env; Variables: { adminEmail: string } };
type Ctx = Context<AppEnv>;

export const admin = new Hono<AppEnv>();
admin.use("*", requireAdmin);

// ─── Login (nur beim Passwort-Login erreichbar) ─────────────────

function safeNext(value: unknown): string {
  const next = typeof value === "string" ? value : "";
  return next.startsWith("/admin") && !next.startsWith("//") ? next : "/admin";
}

admin.get("/login", (c) => {
  if (authMode(c.env) !== "password") return c.redirect("/admin", 303);
  const next = safeNext(c.req.query("next"));
  return c.html(
    <Layout title="Anmelden">
      <div style="max-width: 380px; margin: 40px auto 0">
        <h1>Anmelden</h1>
        <p class="lead">Backend der Newsletter-Rätsel.</p>
        <Flash err={c.req.query("err")} />
        <form class="card" method="post" action="/admin/login">
          <input type="hidden" name="next" value={next} />
          <label>Passwort</label>
          <input type="password" name="password" required autofocus autocomplete="current-password"
            style="width: 100%; padding: 8px 10px; border: 1px solid #cfcbbf; border-radius: 6px; font: inherit" />
          <div class="actions"><button type="submit">Anmelden</button></div>
        </form>
      </div>
    </Layout>,
  );
});

admin.post("/login", async (c) => {
  if (authMode(c.env) !== "password") return c.redirect("/admin", 303);
  const body = await c.req.parseBody();
  const next = safeNext(body.next);
  const ip = clientIp(c);
  const retry = (err: string) =>
    c.redirect(`/admin/login?next=${encodeURIComponent(next)}&err=${encodeURIComponent(err)}`, 303);

  if (await isLockedOut(c.env.DB, ip)) {
    return retry(`Zu viele Fehlversuche. Bitte in ${LOCKOUT_MINUTES} Minuten nochmals versuchen.`);
  }
  if (!(await checkPassword(c.env, String(body.password ?? "")))) {
    await recordFailedLogin(c.env.DB, ip);
    return retry("Falsches Passwort.");
  }
  await startSession(c);
  return c.redirect(next, 303);
});

admin.post("/logout", (c) => {
  endSession(c);
  return c.redirect("/admin/login", 303);
});

const LOW_QUEUE_WARNING = 10;
const WEEKDAY_LABELS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

// ─── Helfer ─────────────────────────────────────────────────────

function back(c: Ctx, path: string, flash: { ok?: string; err?: string } = {}) {
  const params = new URLSearchParams();
  if (flash.ok) params.set("ok", flash.ok);
  if (flash.err) params.set("err", flash.err);
  const qs = params.toString();
  const [base, hash] = path.split("#");
  const sep = base.includes("?") ? "&" : "?";
  return c.redirect(`${qs ? `${base}${sep}${qs}` : base}${hash ? `#${hash}` : ""}`, 303);
}

function flashFrom(c: Ctx) {
  return { ok: c.req.query("ok"), err: c.req.query("err") };
}

async function loadPuzzle(c: Ctx): Promise<PuzzleRow | null> {
  return c.env.DB.prepare("SELECT * FROM puzzles WHERE id = ?").bind(c.req.param("id")).first<PuzzleRow>();
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function intInRange(v: unknown, min: number, max: number): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function touch(db: D1Database, id: string) {
  return db.prepare("UPDATE puzzles SET updated_at = datetime('now') WHERE id = ?").bind(id);
}

// ─── Übersicht ──────────────────────────────────────────────────

admin.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.*,
       CASE WHEN p.word_list_id IS NULL
         THEN (SELECT COUNT(*) FROM puzzle_entries e WHERE e.puzzle_id = p.id AND e.played_on IS NULL)
         ELSE (SELECT COUNT(*) FROM word_list_items i WHERE i.list_id = p.word_list_id
               AND NOT EXISTS (SELECT 1 FROM puzzle_entries e WHERE e.puzzle_id = p.id
                               AND e.solution = i.word AND e.played_on IS NOT NULL))
       END AS queue,
       (SELECT COUNT(*) FROM word_list_items i WHERE i.list_id = p.word_list_id) AS list_size
     FROM puzzles p ORDER BY p.name`,
  ).all<PuzzleRow & { queue: number; list_size: number }>();

  return c.html(
    <Layout title="Rätsel" adminEmail={c.get("adminEmail")}>
      <div class="inline" style="justify-content: space-between">
        <h1>Rätsel</h1>
        <span class="inline">
          <a class="btn secondary" href="/admin/lists">Wortlisten</a>
          <a class="btn secondary" href="/admin/nicknames">Nicknames</a>
          <a class="btn secondary" href="/admin/help">Hilfe</a>
          <a class="btn" href="/admin/new">+ Neues Rätsel</a>
        </span>
      </div>
      <p class="lead">Alle Newsletter-Rätsel. Jedes läuft unter einer eigenen Adresse.</p>
      <Flash {...flashFrom(c)} />
      <div class="card">
        {results.length === 0 ? (
          <p>Noch keine Rätsel erfasst.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Name</th><th>Adresse</th><th>Typ</th><th>Status</th><th>Member-Extras</th><th>Nachschub</th></tr>
            </thead>
            <tbody>
              {results.map((p) => (
                <tr>
                  <td><a href={`/admin/p/${p.id}/words`}><strong>{p.name}</strong></a></td>
                  <td>/{p.slug}</td>
                  <td>{PUZZLE_TYPES[p.type]?.label ?? p.type}</td>
                  <td><span class={p.active ? "badge on" : "badge"}>{p.active ? "aktiv" : "inaktiv"}</span></td>
                  <td>{paywallLabel(p.paywall_mode)}</td>
                  <td><Supply puzzle={p} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Layout>,
  );
});

/** Nachschub: Sudokus und Wortlisten gehen nie aus, nur eigene Wörter ohne Liste können leer werden. */
function Supply({ puzzle: p }: { puzzle: PuzzleRow & { queue: number; list_size: number } }) {
  if (p.type === "sudoku") return <>automatisch, jeden Rätseltag neu</>;
  if (p.word_list_id && p.list_size > 0) {
    return (
      <>
        läuft endlos
        <br />
        <span class="hint">{p.queue > 0 ? `${p.queue} von ${p.list_size} Wörtern noch neu` : `alle ${p.list_size} Wörter gespielt, neue Runde läuft`}</span>
      </>
    );
  }
  return (
    <>
      {p.queue} {p.queue === 1 ? "Wort" : "Wörter"}{" "}
      {p.queue < LOW_QUEUE_WARNING ? <span class="badge warn">wenig</span> : null}
    </>
  );
}

function paywallLabel(mode: PaywallMode) {
  return mode === "on" ? "Member-Extras an" : "für alle offen";
}

// ─── Neues Rätsel ───────────────────────────────────────────────

// ─── Hilfe ──────────────────────────────────────────────────────

admin.get("/help", (c) =>
  c.html(
    <Layout title="Hilfe" adminEmail={c.get("adminEmail")}>
      <HelpContent />
    </Layout>,
  ),
);

admin.get("/new", (c) =>
  c.html(
    <Layout title="Neues Rätsel" adminEmail={c.get("adminEmail")}>
      <h1>Neues Rätsel</h1>
      <p class="lead">Alles Weitere (Logo, Texte, Wörter) erfasst du im nächsten Schritt.</p>
      <Flash {...flashFrom(c)} />
      <form class="card" method="post" action="/admin/new">
        <label>Name <span class="hint">z.B. «6iBrief Worträtsel»</span></label>
        <input type="text" name="name" required />
        <label>Slug <span class="hint">Teil der Adresse, z.B. «6ibrief» → /6ibrief</span></label>
        <input type="text" name="slug" required pattern="[a-z0-9][a-z0-9\-]{1,39}" />
        <label>Spieltyp</label>
        <select name="type">
          {Object.entries(PUZZLE_TYPES).map(([id, t]) => <option value={id}>{t.label}</option>)}
        </select>
        <div class="actions"><button type="submit">Anlegen</button><a class="btn secondary" href="/admin">Abbrechen</a></div>
      </form>
    </Layout>,
  ),
);

admin.post("/new", async (c) => {
  const body = await c.req.parseBody();
  const name = str(body.name);
  const slug = str(body.slug).toLowerCase();
  const type = str(body.type) as PuzzleType;
  if (!name) return back(c, "/admin/new", { err: "Name fehlt." });
  const slugError = validateSlug(slug);
  if (slugError) return back(c, "/admin/new", { err: slugError });
  if (!PUZZLE_TYPES[type]) return back(c, "/admin/new", { err: "Unbekannter Spieltyp." });

  const exists = await c.env.DB.prepare("SELECT 1 FROM puzzles WHERE slug = ?").bind(slug).first();
  if (exists) return back(c, "/admin/new", { err: `Der Slug «${slug}» ist schon vergeben.` });

  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO puzzles (id, slug, name, type, settings) VALUES (?, ?, ?, ?, ?)")
    .bind(id, slug, name, type, JSON.stringify(PUZZLE_TYPES[type].defaultSettings))
    .run();
  return back(c, `/admin/p/${id}/general`, { ok: "Rätsel angelegt. Es ist noch inaktiv." });
});

// Vorschau eines (inaktiven) Rätsels: signiertes Token, gilt 24 Stunden
admin.get("/p/:id/preview", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  if (puzzle.active) return c.redirect(`/${puzzle.slug}`);
  return c.redirect(`/${puzzle.slug}?preview=${encodeURIComponent(await previewToken(c.env, puzzle.id))}`);
});

admin.get("/p/:id", (c) => c.redirect(`/admin/p/${c.req.param("id")}/words`));

// ─── Tab: Allgemein ─────────────────────────────────────────────

admin.get("/p/:id/general", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const { results: pauses } = await c.env.DB.prepare(
    "SELECT * FROM puzzle_pauses WHERE puzzle_id = ? ORDER BY start_date",
  ).bind(puzzle.id).all<PauseRow>();
  const weekdays = parseWeekdays(puzzle);
  const { results: nickLists } = await c.env.DB.prepare("SELECT id, name FROM nickname_lists ORDER BY name").all<{ id: string; name: string }>();
  const origin = new URL(c.req.url).origin;
  const mailchimpLink = `${origin}/${puzzle.slug}?id=*|MMERGE3|**|UNIQID|*`;
  const beehiivMemberLink = `${origin}/${puzzle.slug}?bh={{subscriber_id}}&m=1`;
  const beehiivLink = `${origin}/${puzzle.slug}?bh={{subscriber_id}}`;
  const today = todayZurich();

  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="general" />
      <Flash {...flashFrom(c)} />

      <form class="card" method="post" action={`/admin/p/${puzzle.id}/general`} enctype="multipart/form-data">
        <div class="row">
          <div>
            <label>Name</label>
            <input type="text" name="name" value={puzzle.name} required />
          </div>
          <div>
            <label>Slug <span class="hint">Adresse /{puzzle.slug}. Achtung: ändert den Newsletter-Link.</span></label>
            <input type="text" name="slug" value={puzzle.slug} required pattern="[a-z0-9][a-z0-9\-]{1,39}" />
          </div>
        </div>
        <div class="row">
          <div>
            <label>Spieltyp</label>
            <select name="type">
              {Object.entries(PUZZLE_TYPES).map(([id, t]) => (
                <option value={id} selected={id === puzzle.type}>{t.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label>Akzentfarbe <span class="hint">Buttons und Hervorhebungen im Spiel</span></label>
            <input type="color" name="accent_color" value={puzzle.accent_color ?? "#1a1a1b"} />
          </div>
        </div>

        <label>Newsletter-Plattform <span class="hint">bestimmt, welche Links unten zum Einfügen angezeigt werden</span></label>
        <select name="newsletter_platform">
          <option value="mailchimp" selected={puzzle.newsletter_platform !== "beehiiv"}>Mailchimp</option>
          <option value="beehiiv" selected={puzzle.newsletter_platform === "beehiiv"}>beehiiv</option>
        </select>

        <label>Nicknames in der Rangliste <span class="hint">jede Person bekommt automatisch einen Namen aus dieser Liste · <a href="/admin/nicknames">Listen bearbeiten</a></span></label>
        <select name="nickname_list_id">
          <option value="" selected={!puzzle.nickname_list_id}>Neutral («Rätselfan 1234»)</option>
          {nickLists.map((l) => <option value={l.id} selected={l.id === puzzle.nickname_list_id}>{l.name}</option>)}
        </select>

        <label>Text beim Teilen <span class="hint">wird unter das Ergebnis gehängt, z.B. «6iBrief abonnieren und mitspielen: 6iBrief.ch/abonnieren»</span></label>
        <input type="text" name="share_text" value={puzzle.share_text ?? ""} />

        <label>Header (HTML) <span class="hint">erscheint über dem Rätsel; leer lassen für keinen Header. Bilder mit voller URL einbinden, z.B. &lt;img src="https://…/banner.png" alt="6iBrief"&gt;</span></label>
        <textarea name="header_html" rows={5} style="font-family: ui-monospace, monospace; font-size: 13px">{puzzle.header_html ?? ""}</textarea>

        <label>Impressum-Link <span class="hint">erscheint unten auf der Rätselseite, z.B. https://6ibrief.ch/impressum</span></label>
        <input type="url" name="impressum_url" value={puzzle.impressum_url ?? ""} placeholder="https://" />

        <label>Neues Wort an diesen Tagen <span class="hint">An anderen Tagen bleibt das letzte Wort aktiv.</span></label>
        <div>
          {WEEKDAY_LABELS.map((l, i) => (
            <label class="check">
              <input type="checkbox" name="weekdays" value={String(i + 1)} checked={weekdays.includes(i + 1)} /> {l}
            </label>
          ))}
        </div>

        <label class="check" style="margin-top: 16px">
          <input type="checkbox" name="active" value="1" checked={!!puzzle.active} /> <strong>Rätsel aktiv</strong>
          <span class="hint">(inaktive Rätsel sind öffentlich nicht erreichbar)</span>
        </label>

        <div class="actions"><button type="submit">Speichern</button></div>
      </form>

      {puzzle.newsletter_platform === "beehiiv" ? (
      <div class="card">
        <h2 style="margin-top: 0">Links für beehiiv</h2>
        <p class="hint">
          Mit «Dynamic Content» zwei Varianten in den Newsletter einfügen: Member sehen den ersten Link,
          alle anderen den zweiten. beehiiv ersetzt <code>{"{{subscriber_id}}"}</code> pro Empfänger:in.
        </p>
        <label>Für Member</label>
        <div class="snippet">
          <input type="text" id="bh-member-link" value={beehiivMemberLink} readonly />
          <button type="button" class="secondary"
            onclick="navigator.clipboard.writeText(document.getElementById('bh-member-link').value);this.textContent='Kopiert ✓'">
            Kopieren
          </button>
        </div>
        <label>Für alle anderen</label>
        <div class="snippet">
          <input type="text" id="bh-link" value={beehiivLink} readonly />
          <button type="button" class="secondary"
            onclick="navigator.clipboard.writeText(document.getElementById('bh-link').value);this.textContent='Kopiert ✓'">
            Kopieren
          </button>
        </div>
      </div>
      ) : (
      <div class="card">
        <h2 style="margin-top: 0">Link für Mailchimp</h2>
        <p class="hint">
          In den Newsletter einfügen. Mailchimp ersetzt die Platzhalter pro Empfänger:in
          (MMERGE3 = Memberstatus, UNIQID = persönliche ID).
        </p>
        <div class="snippet">
          <input type="text" id="mc-link" value={mailchimpLink} readonly />
          <button type="button" class="secondary"
            onclick="navigator.clipboard.writeText(document.getElementById('mc-link').value);this.textContent='Kopiert ✓'">
            Kopieren
          </button>
        </div>
      </div>
      )}

      <div class="card">
        <h2 style="margin-top: 0">Pausen</h2>
        <p class="hint">In diesem Zeitraum kommt kein neues Wort, z.B. Sommerpause.</p>
        {pauses.length ? (
          <table>
            <tbody>
              {pauses.map((p) => (
                <tr>
                  <td>{formatDateCH(p.start_date)} – {formatDateCH(p.end_date)}</td>
                  <td>{p.label ?? ""}</td>
                  <td>{p.end_date < today ? <span class="badge">vorbei</span> : null}</td>
                  <td style="text-align: right">
                    <ConfirmButton action={`/admin/p/${puzzle.id}/pauses/${p.id}/delete`} label="Löschen" confirm="Pause löschen?" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <form method="post" action={`/admin/p/${puzzle.id}/pauses`}>
          <div class="row">
            <div><label>Von</label><input type="date" name="start_date" required /></div>
            <div><label>Bis</label><input type="date" name="end_date" required /></div>
            <div><label>Bezeichnung <span class="hint">optional</span></label><input type="text" name="label" placeholder="Sommerpause" /></div>
          </div>
          <div class="actions"><button type="submit" class="secondary">Pause hinzufügen</button></div>
        </form>
      </div>

      <div class="card danger-zone">
        <h2 style="margin-top: 0">Rätsel löschen</h2>
        <p class="hint">Löscht das Rätsel mit allen Texten, Wörtern und Pausen endgültig.</p>
        <ConfirmButton action={`/admin/p/${puzzle.id}/delete`} label="Rätsel endgültig löschen"
          confirm={`«${puzzle.name}» mit allen Texten und Wörtern endgültig löschen?`} class="danger" />
      </div>
    </Layout>,
  );
});

admin.post("/p/:id/general", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const path = `/admin/p/${puzzle.id}/general`;
  const body = await c.req.parseBody({ all: true });

  const name = str(body.name);
  const slug = str(body.slug).toLowerCase();
  const type = str(body.type) as PuzzleType;
  if (!name) return back(c, path, { err: "Name fehlt." });
  const slugError = validateSlug(slug);
  if (slugError) return back(c, path, { err: slugError });
  if (!PUZZLE_TYPES[type]) return back(c, path, { err: "Unbekannter Spieltyp." });
  if (slug !== puzzle.slug) {
    const taken = await c.env.DB.prepare("SELECT 1 FROM puzzles WHERE slug = ? AND id != ?").bind(slug, puzzle.id).first();
    if (taken) return back(c, path, { err: `Der Slug «${slug}» ist schon vergeben.` });
  }

  const rawDays = ([] as unknown[]).concat(body.weekdays ?? []);
  const weekdays = [...new Set(rawDays.map(Number).filter((d) => d >= 1 && d <= 7))].sort();

  // Das Logo gibt es nicht mehr im Formular (ersetzt durch den Header); ein altes bleibt gespeichert.
  const logoKey = puzzle.logo_key;

  const headerHtml = typeof body.header_html === "string" ? body.header_html.trim() : "";
  const impressum = normalizeUrl(body.impressum_url);
  if (impressum.error) return back(c, path, { err: `Impressum: ${impressum.error}` });
  if (headerHtml.length > 20000) return back(c, path, { err: "Header-HTML ist zu lang (max. 20'000 Zeichen)." });

  await c.env.DB.prepare(
    `UPDATE puzzles SET name = ?, slug = ?, type = ?, accent_color = ?, logo_key = ?, weekdays = ?, active = ?,
       share_text = ?, header_html = ?, impressum_url = ?, newsletter_platform = ?, nickname_list_id = ?, updated_at = datetime('now') WHERE id = ?`,
  )
    .bind(name, slug, type, normalizeColor(body.accent_color), logoKey, JSON.stringify(weekdays),
      body.active === "1" ? 1 : 0, str(body.share_text) || null, headerHtml || null, impressum.url, body.newsletter_platform === "beehiiv" ? "beehiiv" : "mailchimp",
      str(body.nickname_list_id) || null, puzzle.id)
    .run();

  const warn = weekdays.length === 0 ? " Achtung: keine Wochentage gewählt – es kommen keine neuen Wörter." : "";
  return back(c, path, { ok: `Gespeichert.${warn}` });
});

admin.post("/p/:id/pauses", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const path = `/admin/p/${puzzle.id}/general`;
  const body = await c.req.parseBody();
  const start = str(body.start_date);
  const end = str(body.end_date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    return back(c, path, { err: "Bitte Start- und Enddatum angeben." });
  }
  if (end < start) return back(c, path, { err: "Das Enddatum liegt vor dem Startdatum." });
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO puzzle_pauses (id, puzzle_id, start_date, end_date, label) VALUES (?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), puzzle.id, start, end, str(body.label) || null),
    touch(c.env.DB, puzzle.id),
  ]);
  return back(c, path, { ok: "Pause hinzugefügt." });
});

admin.post("/p/:id/pauses/:pauseId/delete", async (c) => {
  const id = c.req.param("id");
  await c.env.DB.prepare("DELETE FROM puzzle_pauses WHERE id = ? AND puzzle_id = ?").bind(c.req.param("pauseId"), id).run();
  return back(c, `/admin/p/${id}/general`, { ok: "Pause gelöscht." });
});

admin.post("/p/:id/delete", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  if (puzzle.logo_key) await c.env.FILES.delete(puzzle.logo_key);
  await c.env.DB.prepare("DELETE FROM puzzles WHERE id = ?").bind(puzzle.id).run();
  return back(c, "/admin", { ok: `«${puzzle.name}» gelöscht.` });
});

// ─── Tab: Zugang ────────────────────────────────────────────────

admin.get("/p/:id/access", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const on = puzzle.paywall_mode === "on";
  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="access" />
      <Flash {...flashFrom(c)} />
      <form class="card" method="post" action={`/admin/p/${puzzle.id}/access`}>
        <h2 style="margin-top: 0">Member-Extras</h2>
        <p class="hint" style="margin-top: 0">Das Tagesrätsel ist immer für alle frei.</p>
        <label class="check" style="display: flex; margin: 8px 0">
          <input type="radio" name="extras" value="on" checked={on} />
          <span><strong>An</strong> <span class="hint">– Statistik, Rangliste und Archiv sind nur für Member. Nicht-Member sehen in ihren ersten 5 Spielen alles, danach verschwommen mit Schloss und der gelben Member-Box.</span></span>
        </label>
        <label class="check" style="display: flex; margin: 8px 0">
          <input type="radio" name="extras" value="off" checked={!on} />
          <span><strong>Aus</strong> <span class="hint">– Alle sehen alles. Die Member-Box erscheint trotzdem.</span></span>
        </label>

        <h2>Links</h2>
        <p class="hint">
          Standard-Ziele für Buttons. Einzelne Texte unter «Texte & CTAs» können eigene Links haben.
        </p>
        <label>Membership-Link <span class="hint">für Nicht-Member und ehemalige Member</span></label>
        <input type="url" name="membership_url" value={puzzle.membership_url ?? ""} placeholder="https://mitmachen.tsri.ch" />

        <h2>Ohne Newsletter-Link</h2>
        <p class="hint">
          Wer das Rätsel ohne persönliche ID spielt (z.B. über einen weitergeleiteten Link), sieht nach dem Spiel
          keine Zeit, Serie, Statistik oder Teilen-Knöpfe, sondern nur diese Box.
        </p>
        <label>Titel</label>
        <input type="text" name="signup_title" maxlength={120} value={puzzle.signup_title ?? ""} placeholder="Jeden Morgen ein neues Rätsel" />
        <label>Text</label>
        <textarea name="signup_text" rows={3} maxlength={600} placeholder="Abonniere den Newsletter und rätsle jeden Tag mit.">{puzzle.signup_text ?? ""}</textarea>
        <div class="row">
          <div>
            <label>Button-Text</label>
            <input type="text" name="signup_button" maxlength={60} value={puzzle.signup_button ?? ""} placeholder="Newsletter abonnieren" />
          </div>
          <div>
            <label>Anmelde-Link</label>
            <input type="url" name="signup_url" value={puzzle.signup_url ?? ""} placeholder="https://…" />
          </div>
        </div>

        <div class="actions"><button type="submit">Speichern</button></div>
      </form>
    </Layout>,
  );
});

admin.post("/p/:id/access", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const path = `/admin/p/${puzzle.id}/access`;
  const body = await c.req.parseBody();
  // Nur noch die weiche Paywall: das Tagesrätsel ist immer frei
  const mode: PaywallMode = str(body.extras) === "on" ? "on" : "off";
  const membership = normalizeUrl(body.membership_url);
  const signupUrl = normalizeUrl(body.signup_url);
  const urlError = membership.error ?? signupUrl.error;
  if (urlError) return back(c, path, { err: urlError });
  if (mode === "on" && !membership.url) {
    return back(c, path, { err: "Für Member-Extras braucht es einen Membership-Link." });
  }

  await c.env.DB.prepare(
    `UPDATE puzzles SET paywall_mode = ?, paywall_style = 'soft', membership_url = ?,
       signup_title = ?, signup_text = ?, signup_button = ?, signup_url = ?,
       updated_at = datetime('now') WHERE id = ?`,
  ).bind(
    mode, membership.url,
    str(body.signup_title).trim().slice(0, 120) || null,
    str(body.signup_text).trim().slice(0, 600) || null,
    str(body.signup_button).trim().slice(0, 60) || null,
    signupUrl.url, puzzle.id,
  ).run();
  return back(c, path, { ok: "Gespeichert." });
});

// ─── Tab: Texte & CTAs ──────────────────────────────────────────

function slotsFor(segment: Segment) {
  return SLOTS.filter((s) => !(segment === "member" && s.memberOnlyHidden));
}

const MessageFields = ({ slot, msg }: { slot: (typeof SLOTS)[number]; msg?: MessageRow }) => (
  <>
    {slot.title ? (
      <>
        <label>Titel</label>
        <input type="text" name="title" value={msg?.title ?? ""} />
      </>
    ) : null}
    <label>Text</label>
    {slot.id === "win_title"
      ? <input type="text" name="text" value={msg?.text ?? ""} required />
      : <textarea name="text" required>{msg?.text ?? ""}</textarea>}
    <label>Nur an diesem Tag <span class="hint">optional. Leer = zufällig an allen Tagen ohne eigenen Text</span></label>
    <input type="date" name="show_on" value={msg?.show_on ?? ""} style="max-width: 200px" />
    {slot.button ? (
      <div class="row">
        <div>
          <label>Button-Text <span class="hint">optional</span></label>
          <input type="text" name="button_text" value={msg?.button_text ?? ""} />
        </div>
        <div>
          <label>Button-Link <span class="hint">leer = Standard-Link aus «Zugang»</span></label>
          <input type="url" name="button_url" value={msg?.button_url ?? ""} placeholder="https://…" />
        </div>
      </div>
    ) : null}
  </>
);

admin.get("/p/:id/texts", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const segment = (SEGMENTS.find((s) => s.id === c.req.query("segment"))?.id ?? "all") as Segment;
  const segmentInfo = SEGMENTS.find((s) => s.id === segment)!;
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM puzzle_messages WHERE puzzle_id = ? AND segment = ? AND action_id IS NULL ORDER BY sort_order, created_at",
  ).bind(puzzle.id, segment).all<MessageRow>();
  const base = `/admin/p/${puzzle.id}/texts`;
  const today = todayZurich();

  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="texts" />
      <Flash {...flashFrom(c)} />
      <nav class="subtabs">
        {SEGMENTS.map((s) => (
          <a href={`${base}?segment=${s.id}`} class={s.id === segment ? "active" : ""}>{s.label}</a>
        ))}
      </nav>
      <p class="hint">{segmentInfo.hint}</p>

      {slotsFor(segment).map((slot) => {
        const msgs = results.filter((m) => m.slot === slot.id);
        return (
          <div class="card" id={slot.id}>
            <h2 style="margin-top: 0">{slot.label} <span class="badge">{msgs.length}</span></h2>
            <p class="hint">{slot.hint}</p>
            {(() => {
              const dated = msgs.filter((m) => m.show_on).sort((a, b) => a.show_on!.localeCompare(b.show_on!));
              const random = msgs.filter((m) => !m.show_on);
              const row = (m: MessageRow) => (
              <div class={m.active && !(m.show_on && m.show_on < today) ? "msg" : "msg inactive"}>
                <form class="body inline-edit" method="post" action={`${base}/${m.id}`}>
                  {slot.title ? <input type="text" name="title" value={m.title ?? ""} placeholder="Titel (optional)" class="ie-title" /> : null}
                  {slot.id === "win_title"
                    ? <input type="text" name="text" value={m.text} required />
                    : <textarea name="text" rows={2} required>{m.text}</textarea>}
                  {slot.button ? (
                    <div class="ie-row">
                      <input type="text" name="button_text" value={m.button_text ?? ""} placeholder="Button-Text (optional)" />
                      <input type="url" name="button_url" value={m.button_url ?? ""} placeholder="Button-Link, leer = Standard-Link" />
                    </div>
                  ) : null}
                  <div class="ie-date">
                    <label>Zeigen für</label>
                    <select name="segment" class={m.segment === "all" ? "" : "seg-set"}>
                      {SEGMENTS.filter((x) => !(x.id === "member" && slot.memberOnlyHidden)).map((x) => (
                        <option value={x.id} selected={x.id === m.segment}>{x.label}</option>
                      ))}
                    </select>
                    <label style="margin-left: 10px">Nur am</label>
                    <input type="date" name="show_on" value={m.show_on ?? ""} />
                    {m.show_on ? <span class={m.show_on === today ? "badge on" : m.show_on < today ? "badge" : "badge warn"}>
                      {m.show_on === today ? "heute" : m.show_on < today ? "vorbei" : formatDateCH(m.show_on)}
                    </span> : null}
                  </div>
                  <span class="ie-status" aria-live="polite"></span>
                </form>
                <div class="inline" style="align-items: flex-start; flex-wrap: nowrap">
                  <form method="post" action={`${base}/${m.id}/toggle`}>
                    <button class="small secondary" type="submit" title={m.active ? "Deaktivieren" : "Aktivieren"}>{m.active ? "Aktiv" : "Inaktiv"}</button>
                  </form>
                  <ConfirmButton action={`${base}/${m.id}/delete`} label="✕" confirm="Text löschen?" />
                </div>
              </div>
              );
              return <>
                {dated.length ? <>
                  <h3 class="msg-group">📅 Für bestimmte Tage <span class="hint">ersetzen an diesem Tag die Zufallsauswahl</span></h3>
                  {dated.map(row)}
                  <h3 class="msg-group">🎲 Zufällig an allen anderen Tagen</h3>
                </> : null}
                {random.map(row)}
              </>;
            })()}
            {msgs.length ? <p class="hint" style="margin: 4px 0 0">Direkt ins Feld tippen: wird beim Verlassen des Felds automatisch gespeichert.</p> : null}
            <details>
              <summary>+ Hinzufügen</summary>
              <form method="post" action={base}>
                <input type="hidden" name="segment" value={segment} />
                <input type="hidden" name="slot" value={slot.id} />
                <MessageFields slot={slot} />
                <div class="actions"><button type="submit">Hinzufügen</button></div>
              </form>
            </details>
          </div>
        );
      })}
    </Layout>,
  );
});

function readMessageForm(body: Record<string, unknown>, slot: (typeof SLOTS)[number]) {
  const text = str(body.text);
  if (!text) return { error: "Text fehlt." } as const;
  const buttonText = slot.button ? str(body.button_text) || null : null;
  const url = slot.button ? normalizeUrl(body.button_url) : { url: null };
  if (url.error) return { error: url.error } as const;
  const showOn = str(body.show_on) || null;
  if (showOn && !/^\d{4}-\d{2}-\d{2}$/.test(showOn)) return { error: "Ungültiges Datum." } as const;
  return {
    title: slot.title ? str(body.title) || null : null,
    text,
    buttonText,
    buttonUrl: url.url,
    showOn,
  } as const;
}

admin.post("/p/:id/texts", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const body = await c.req.parseBody();
  const segment = str(body.segment) as Segment;
  const slot = SLOTS.find((s) => s.id === str(body.slot));
  if (!SEGMENTS.some((s) => s.id === segment) || !slot) return c.text("Ungültige Eingabe.", 400);
  const path = `/admin/p/${puzzle.id}/texts?segment=${segment}#${slot.id}`;
  const form = readMessageForm(body, slot);
  if ("error" in form) return back(c, path, { err: form.error });

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO puzzle_messages (id, puzzle_id, segment, slot, title, text, button_text, button_url, show_on, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,
         (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM puzzle_messages WHERE puzzle_id = ? AND segment = ? AND slot = ?))`,
    ).bind(crypto.randomUUID(), puzzle.id, segment, slot.id, form.title, form.text, form.buttonText, form.buttonUrl, form.showOn,
      puzzle.id, segment, slot.id),
    touch(c.env.DB, puzzle.id),
  ]);
  return back(c, path, { ok: "Text hinzugefügt." });
});

async function loadMessage(c: Ctx) {
  return c.env.DB.prepare("SELECT * FROM puzzle_messages WHERE id = ? AND puzzle_id = ?")
    .bind(c.req.param("msgId"), c.req.param("id"))
    .first<MessageRow>();
}

admin.get("/p/:id/texts/:msgId", async (c) => {
  const puzzle = await loadPuzzle(c);
  const msg = await loadMessage(c);
  if (!puzzle || !msg) return c.notFound();
  const slot = SLOTS.find((s) => s.id === msg.slot)!;
  const segmentLabel = SEGMENTS.find((s) => s.id === msg.segment)!.label;
  const listPath = `/admin/p/${puzzle.id}/texts?segment=${msg.segment}#${msg.slot}`;
  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="texts" />
      <Flash {...flashFrom(c)} />
      <form class="card" method="post" action={`/admin/p/${puzzle.id}/texts/${msg.id}`}>
        <h2 style="margin-top: 0">{slot.label} · {segmentLabel}</h2>
        <p class="hint">{slot.hint}</p>
        <MessageFields slot={slot} msg={msg} />
        <label>Gruppe <span class="hint">Text in eine andere Gruppe verschieben</span></label>
        <select name="segment">
          {SEGMENTS.filter((s) => !(s.id === "member" && slot.memberOnlyHidden)).map((s) => (
            <option value={s.id} selected={s.id === msg.segment}>{s.label}</option>
          ))}
        </select>
        <div class="actions">
          <button type="submit">Speichern</button>
          <a class="btn secondary" href={listPath}>Abbrechen</a>
        </div>
      </form>
    </Layout>,
  );
});

admin.post("/p/:id/texts/:msgId", async (c) => {
  const msg = await loadMessage(c);
  if (!msg) return c.notFound();
  const slot = SLOTS.find((s) => s.id === msg.slot)!;
  const body = await c.req.parseBody();
  const segment = (SEGMENTS.find((s) => s.id === str(body.segment))?.id ?? msg.segment) as Segment;
  if (segment === "member" && slot.memberOnlyHidden) return c.text("Ungültige Gruppe.", 400);
  const form = readMessageForm(body, slot);
  if ("error" in form) return back(c, `/admin/p/${msg.puzzle_id}/texts/${msg.id}`, { err: form.error });

  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE puzzle_messages SET segment = ?, title = ?, text = ?, button_text = ?, button_url = ?, show_on = ?,
         updated_at = datetime('now') WHERE id = ?`,
    ).bind(segment, form.title, form.text, form.buttonText, form.buttonUrl, form.showOn, msg.id),
    touch(c.env.DB, msg.puzzle_id),
  ]);
  return back(c, `/admin/p/${msg.puzzle_id}/texts?segment=${segment}#${msg.slot}`, { ok: "Gespeichert." });
});

admin.post("/p/:id/texts/:msgId/toggle", async (c) => {
  const msg = await loadMessage(c);
  if (!msg) return c.notFound();
  await c.env.DB.prepare("UPDATE puzzle_messages SET active = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(msg.active ? 0 : 1, msg.id).run();
  return back(c, `/admin/p/${msg.puzzle_id}/texts?segment=${msg.segment}#${msg.slot}`, {
    ok: msg.active ? "Deaktiviert." : "Aktiviert.",
  });
});

admin.post("/p/:id/texts/:msgId/delete", async (c) => {
  const msg = await loadMessage(c);
  if (!msg) return c.notFound();
  await c.env.DB.prepare("DELETE FROM puzzle_messages WHERE id = ?").bind(msg.id).run();
  return back(c, `/admin/p/${msg.puzzle_id}/texts?segment=${msg.segment}#${msg.slot}`, { ok: "Gelöscht." });
});

// ─── Tab: Wörter ────────────────────────────────────────────────

admin.get("/p/:id/words", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const today = todayZurich();
  const [upcomingRes, playedRes, pausesRes] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM puzzle_entries WHERE puzzle_id = ? AND played_on IS NULL ORDER BY position").bind(puzzle.id),
    c.env.DB.prepare("SELECT * FROM puzzle_entries WHERE puzzle_id = ? AND played_on IS NOT NULL ORDER BY played_on DESC LIMIT 60").bind(puzzle.id),
    c.env.DB.prepare("SELECT * FROM puzzle_pauses WHERE puzzle_id = ?").bind(puzzle.id),
  ]);
  const ownQueue = upcomingRes.results as EntryRow[];
  const played = playedRes.results as EntryRow[];
  const { results: lists } = await c.env.DB.prepare("SELECT * FROM word_lists ORDER BY name").all<WordListRow>();
  const list = lists.find((l) => l.id === puzzle.word_list_id) ?? null;
  // Mit Liste: Warteschlange = Listenwörter, die dieses Rätsel noch nie hatte
  const upcoming: { id: string; solution: string }[] = list
    ? (await upcomingListWords(c.env.DB, puzzle.id, list.id)).map((w) => ({ id: w, solution: w }))
    : ownQueue;
  const pauses = pausesRes.results as PauseRow[];
  const weekdays = parseWeekdays(puzzle);
  const todayEntry = played.find((e) => e.played_on === today);
  const isPuzzleToday = isPuzzleDay(today, weekdays, pauses);
  const dates = projectDates(upcoming.length, today, !!todayEntry, weekdays, pauses);
  const lastPlayed = played.find((e) => e.played_on! < today);
  const len = wordLength(puzzle);
  const base = `/admin/p/${puzzle.id}/words`;
  const { results: datedMsgs } = await c.env.DB.prepare(
    "SELECT show_on, slot, segment, text, button_text FROM puzzle_messages WHERE puzzle_id = ? AND show_on IS NOT NULL",
  ).bind(puzzle.id).all<Pick<MessageRow, "show_on" | "slot" | "segment" | "text" | "button_text">>();
  const campaigns = new Map<string, typeof datedMsgs>();
  for (const m of datedMsgs) campaigns.set(m.show_on!, [...(campaigns.get(m.show_on!) ?? []), m]);
  const actions = await loadActions(c.env.DB, puzzle.id);
  const ActionOn = ({ date }: { date: string }) => {
    const a = actionForDay(actions, date);
    return a ? <><ActionPill puzzleId={puzzle.id} action={a} />{" "}</> : null;
  };
  const dayUrl = (date: string, word: string) => `/admin/p/${puzzle.id}/day/${date}?word=${encodeURIComponent(word)}`;
  const CampaignLink = ({ date, word }: { date: string; word: string }) => {
    const msgs = campaigns.get(date);
    if (!msgs?.length) return <a class="camp-add camp-toggle" href={dayUrl(date, word)}>＋ CTA</a>;
    const first = msgs.find((m) => m.slot === "win") ?? msgs[0];
    return (
      <a class="camp-on camp-toggle" href={dayUrl(date, word)} title={msgs.map((m) => m.text).join("\n")}>
        📣 {first.button_text ? `«${first.button_text}»` : first.text.slice(0, 28) + (first.text.length > 28 ? "…" : "")}
        {msgs.length > 1 ? ` +${msgs.length - 1}` : ""}
      </a>
    );
  };
  const todayWord = todayEntry?.solution ?? (isPuzzleToday ? upcoming[0]?.solution : null);

  if (puzzle.type === "sudoku") {
    // Sudoku: keine Wörter, die Rätsel entstehen jeden Rätseltag automatisch
    const nextDays = [
      ...(todayEntry || isPuzzleToday ? [today] : []),
      ...projectDates(14, today, true, weekdays, pauses),
    ].slice(0, 14);
    const { results: playStats } = await c.env.DB.prepare(
      `SELECT entry_id, variant, COUNT(*) AS n, SUM(CASE WHEN won = 1 THEN 1 ELSE 0 END) AS w
       FROM plays WHERE puzzle_id = ? AND archive = 0 GROUP BY entry_id, variant`,
    ).bind(puzzle.id).all<{ entry_id: string; variant: string | null; n: number; w: number }>();
    const byEntry = new Map<string, Map<string, { n: number; w: number }>>();
    for (const r of playStats) {
      const m = byEntry.get(r.entry_id) ?? new Map();
      m.set(r.variant ?? "", { n: r.n, w: r.w });
      byEntry.set(r.entry_id, m);
    }
    return c.html(
      <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
        <PuzzleHeader puzzle={puzzle} tab="words" />
        <Flash {...flashFrom(c)} />
        <div class="card">
          <h2>Sudoku des Tages</h2>
          <p>
            An jedem Rätseltag entstehen automatisch vier neue Sudokus (Leicht, Mittel, Schwer, Experte), für alle dieselben.
            Jede Person wählt eine Stufe pro Tag. Nach 3 Fehlern ist das Rätsel verloren, jeder der 3 Tipps kostet 30 Sekunden.
            Die Rangliste gibt es pro Stufe, schnellste Zeit zuerst.
          </p>
          <p class="hint" style="margin: 0">Wörter braucht es keine. Wochentage und Pausen stellst du in den Allgemeinen Einstellungen ein.</p>
        </div>
        <div class="card">
          <h2>Nächste Rätseltage</h2>
          {nextDays.length ? (
            <table>
              <thead><tr><th>Datum</th><th>Kampagne</th></tr></thead>
              <tbody>
                {nextDays.map((d) => (
                  <tr><td>{formatDateCH(d)}{d === today ? " (heute)" : ""}</td>
                    <td class="camp"><ActionOn date={d} /><CampaignLink date={d} word="Sudoku" /></td></tr>
                ))}
              </tbody>
            </table>
          ) : <p>Keine Rätseltage geplant. Wähle Wochentage in den Allgemeinen Einstellungen.</p>}
        </div>
        <div class="card">
          <h2>Gespielt</h2>
          {played.length ? (
            <table>
              <thead><tr><th>Datum</th>{SUDOKU_LEVELS.map((l) => <th>{SUDOKU_LEVEL_LABELS[l]}</th>)}<th>Kampagne</th></tr></thead>
              <tbody>
                {played.map((e) => {
                  const m = byEntry.get(e.id);
                  return (
                    <tr><td>{formatDateCH(e.played_on!)}</td>
                      {SUDOKU_LEVELS.map((l) => {
                        const v = m?.get(l);
                        return <td>{v ? `${v.w} von ${v.n} gelöst` : "–"}</td>;
                      })}
                      <td class="camp"><ActionOn date={e.played_on!} />{campaigns.has(e.played_on!) ? <CampaignLink date={e.played_on!} word="Sudoku" /> : null}</td></tr>
                  );
                })}
              </tbody>
            </table>
          ) : <p>Noch keine Sudokus gespielt.</p>}
        </div>
      </Layout>,
    );
  }

  let todayText: string;
  if (todayEntry) todayText = `${todayEntry.solution} (seit heute aktiv)`;
  else if (isPuzzleToday && upcoming[0]) todayText = `${upcoming[0].solution} (wird beim ersten Aufruf heute aktiv)`;
  else if (lastPlayed) todayText = `${lastPlayed.solution} (vom ${formatDateCH(lastPlayed.played_on!)}, heute kein neues Wort)`;
  else todayText = "– noch keines";

  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="words" />
      <Flash {...flashFrom(c)} />
      {upcoming.length < LOW_QUEUE_WARNING ? (
        <div class="flash warn">
          Nur noch {upcoming.length} {upcoming.length === 1 ? "Wort" : "Wörter"} in der Warteschlange.
          {dates.length ? ` Reicht bis ${formatDateCH(dates[dates.length - 1])}.` : ""}
          {puzzle.word_list_id
            ? " Ist sie leer, kommen alle Wörter der Liste in zufälliger Reihenfolge nochmals dran."
            : " Ist sie leer, bleibt das letzte Wort aktiv."}
        </div>
      ) : null}

      <div class="card">
        <div class="stats">
          <div><strong class="mono">{todayText}</strong><span>Heute</span></div>
          <div><strong>{upcoming.length}</strong><span>in der Warteschlange</span></div>
          <div><strong>{dates.length ? formatDateCH(dates[dates.length - 1]) : "–"}</strong><span>reicht bis</span></div>
        </div>
        {todayWord ? <p style="margin: 12px 0 0">Kampagne heute: <ActionOn date={today} /><CampaignLink date={today} word={todayWord} /></p> : null}
      </div>

      {list ? null : <form class="card" method="post" action={base}>
        <h2 style="margin-top: 0">Wörter hinzufügen</h2>
        <p class="hint">
          Mehrere auf einmal: eines pro Zeile oder mit Komma getrennt. Genau {len} Buchstaben A–Z, ohne Umlaute.
          Neue Wörter kommen ans Ende der Warteschlange.
        </p>
        <textarea name="solutions" placeholder={"APFEL\nSTERN\nWOLKE"} required></textarea>
        <div class="actions"><button type="submit">Hinzufügen</button></div>
      </form>}

      <div class="card">
        <h2 style="margin-top: 0">Warteschlange{list ? ` aus «${list.name}»` : ""}</h2>
        {list ? <>
          <p class="hint">
            Diese Reihenfolge gilt nur für dieses Rätsel. Wörter, die es schon hatte, fallen weg.
            Neue Wörter in der Liste kommen ans Ende, ausser sie werden dort «zufällig eingemischt».
            Zielnummer eintippen und Enter verschiebt ein Wort direkt an diese Stelle.
          </p>
          <form class="inline" method="post" action={`/admin/p/${puzzle.id}/listorder/insert`}
            style="margin: 0 0 12px; flex-wrap: wrap; gap: 8px">
            <input type="text" name="word" required placeholder="Neues Wort" maxlength={len}
              style={`width: ${len * 22 + 60}px; text-transform: uppercase; font-family: monospace`} />
            <button type="submit" class="small">＋ Einfügen</button>
            <span class="hint" style="margin: 0">Kommt zuoberst in die Warteschlange und in die Liste «{list.name}». Danach per ⠿ an den gewünschten Tag ziehen.</span>
          </form>
          <div class="inline" style="margin-bottom: 8px">
            <ConfirmButton action={`/admin/p/${puzzle.id}/listorder/shuffle`} label="Zufällig mischen" confirm="Reihenfolge dieses Rätsels zufällig neu mischen?" class="small secondary" />
          </div>
        </> : null}
        {upcoming.length === 0 ? <p>Leer.</p> : (
          <table class="sortable">
            <thead><tr><th></th><th>Datum</th><th>#</th><th>Wort</th><th>Kampagne</th><th></th><th></th></tr></thead>
            <tbody>
              {upcoming.map((e, i) => {
                const d = dates[i];
                const newWeek = !!d && i > 0 && !!dates[i - 1] && isoWeek(dates[i - 1]) !== isoWeek(d);
                return (
                <tr data-pos={i + 1} class={newWeek ? "week-start" : ""}>
                  <td class="grip" title="Ziehen zum Verschieben">⠿</td>
                  <td class="wdate">
                    {d ? <><span class="wd-short">{formatDateCH(d).slice(0, 2)}</span> {formatDateCH(d).slice(3)}</> : "–"}
                    {d && (i === 0 || newWeek) ? <span class="kw">KW {isoWeek(d)}</span> : null}
                  </td>
                  <td class="num">{i + 1}</td>
                  <td class="mono"><strong>{e.solution}</strong></td>
                  <td class="camp">{d ? <><ActionOn date={d} /><CampaignLink date={d} word={e.solution} /></> : null}</td>
                  <td>
                    {puzzle.type === "wordle" && (!list || list.language === "de") && !isInDictionary(e.solution)
                      ? <span class="badge warn" title="Nicht in der Wortliste. Das Spiel akzeptiert es trotzdem als Lösung.">nicht in Wortliste</span>
                      : null}
                  </td>
                  <td style="text-align: right; white-space: nowrap">
                    {list ? (<>
                      <form class="move" method="post" action={`/admin/p/${puzzle.id}/listorder/move`} style="display: inline">
                        <input type="hidden" name="word" value={e.solution} />
                        <input type="number" name="to" min="1" max={upcoming.length} placeholder={String(i + 1)} style="width: 70px; padding: 3px 6px" title="An Position verschieben" />{" "}
                        <button class="small secondary" name="dir" value="top" disabled={i === 0} title="An den Anfang">⤒</button>{" "}
                        <button class="small secondary" name="dir" value="up" disabled={i === 0} title="Nach oben">↑</button>{" "}
                        <button class="small secondary" name="dir" value="down" disabled={i === upcoming.length - 1} title="Nach unten">↓</button>
                      </form>{" "}
                      <span style="display: inline-block">
                        <ConfirmButton
                          action={`/admin/p/${puzzle.id}/listorder/remove`}
                          fields={{ word: e.solution }}
                          label="✕"
                          confirm={`${e.solution} aus der Wortliste «${list.name}» löschen? Es verschwindet bei allen Rätseln, die diese Liste nutzen.`}
                        />
                      </span>
                    </>
                    ) : <>
                    <form class="move" method="post" action={`${base}/${e.id}/move`} style="display: inline">
                      <input type="hidden" name="to" value="" />
                      <button class="small secondary" name="dir" value="top" disabled={i === 0} title="An den Anfang">⤒</button>{" "}
                      <button class="small secondary" name="dir" value="up" disabled={i === 0} title="Nach oben">↑</button>{" "}
                      <button class="small secondary" name="dir" value="down" disabled={i === upcoming.length - 1} title="Nach unten">↓</button>
                    </form>{" "}
                    <span style="display: inline-block">
                      <ConfirmButton action={`${base}/${e.id}/delete`} label="✕" confirm={`${e.solution} entfernen?`} />
                    </span>
                    </>}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div class="card">
        <h2 style="margin-top: 0">Bereits gespielt</h2>
        <p class="hint">Gespielte Wörter sind fix und können nicht mehr geändert werden.</p>
        {played.length === 0 ? <p>Noch keine.</p> : (
          <table>
            <tbody>
              {played.map((e) => (
                <tr><td style="width: 160px">{formatDateCH(e.played_on!)}</td><td class="mono">{e.solution}</td>
                  <td class="camp"><ActionOn date={e.played_on!} />{campaigns.has(e.played_on!) ? <CampaignLink date={e.played_on!} word={e.solution} /> : null}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <form class="card" method="post" action={`/admin/p/${puzzle.id}/wordsource`}>
        <h2 style="margin-top: 0">⚙ Woher kommen die Wörter?</h2>
        <p class="hint">
          Eine globale Wortliste pflegst du einmal unter <a href="/admin/lists">Wortlisten</a> und kannst sie
          mehreren Rätseln zuweisen. Jedes Rätsel nimmt das nächste Wort der Liste, das es noch nie hatte.
        </p>
        <div class="inline">
          <select name="word_list_id" style="max-width: 420px">
            <option value="" selected={!list}>Eigene Warteschlange dieses Rätsels</option>
            {lists.map((l) => (
              <option value={l.id} selected={l.id === list?.id}>Liste: {l.name} ({LIST_LANGUAGES[l.language]})</option>
            ))}
          </select>
          <button type="submit">Speichern</button>
          {list ? <a class="btn secondary" href={`/admin/lists/${list.id}`}>Liste bearbeiten</a> : null}
        </div>
      </form>
    </Layout>,
  );
});

// ─── Kampagne für einen Tag: Wort + eigener Spruch/CTA ─────────

const CAMPAIGN_SLOTS = [
  { slot: "win", label: "Spruch bei Sieg" },
  { slot: "lose", label: "Spruch bei Niederlage" },
] as const;

const CAMPAIGN_GROUPS = [
  { segment: "member", label: "Member", hint: "z.B. Link zum Artikel", urlHint: "leer = kein Button" },
  { segment: "nonmember", label: "Nicht-Member", hint: "inkl. ehemalige Member", urlHint: "leer = Mitgliedschafts-Link aus «Zugang»" },
] as const;

const CampaignForm: FC<{ puzzleId: string; date: string; word: string; msgs: MessageRow[]; inline?: boolean }> = ({ puzzleId, date, word, msgs, inline }) => {
  const get = (segment: string, slot: string) => msgs.find((m) => m.slot === slot && m.segment === segment);
  const others = msgs.filter((m) => !(CAMPAIGN_GROUPS.some((g) => g.segment === m.segment) && (m.slot === "win" || m.slot === "lose")));
  return (
    <form class={inline ? "camp-form camp-inline" : "card camp-form"} method="post" action={`/admin/p/${puzzleId}/day/${date}?word=${encodeURIComponent(word)}`}>
      {inline ? null : (
        <h2 style="margin-top: 0">
          Kampagne {WEEKDAYS_LONG[isoWeekday(date) - 1]}, {formatDateCH(date).slice(3)}
          {word ? <> · <span class="mono">{word}</span></> : null}
        </h2>
      )}
      <p class="hint" style="margin-top: 0">
        Ersetzt an diesem Tag die zufälligen Sprüche, getrennt für Member und Nicht-Member. Leere Felder = für diese Gruppe
        wie immer zufällig. Die Kampagne hängt am Datum, nicht am Wort.
      </p>
      <div class="row camp-groups">
        {CAMPAIGN_GROUPS.map((g) => {
          const btn = get(g.segment, "win") ?? get(g.segment, "lose");
          return (
            <fieldset class="camp-group">
              <legend>{g.label} <span class="hint">{g.hint}</span></legend>
              {CAMPAIGN_SLOTS.map(({ slot, label }) => (
                <>
                  <label>{label}</label>
                  <textarea name={`${g.segment}_${slot}`} rows={2}>{get(g.segment, slot)?.text ?? ""}</textarea>
                </>
              ))}
              <label>Button-Text</label>
              <input type="text" name={`${g.segment}_button_text`} value={btn?.button_text ?? ""} placeholder={g.segment === "member" ? "z.B. Zum Artikel" : "z.B. Member werden"} />
              <label>Button-Link <span class="hint">{g.urlHint}</span></label>
              <input type="url" name={`${g.segment}_button_url`} value={btn?.button_url ?? ""} placeholder="https://…" />
            </fieldset>
          );
        })}
      </div>
      {others.length ? (
        <p class="hint">
          Dazu {others.length} weitere{others.length === 1 ? "r" : ""} Text{others.length === 1 ? "" : "e"} an diesem Tag
          (bearbeitbar unter <a href={`/admin/p/${puzzleId}/texts`}>Texte & CTAs</a>).
        </p>
      ) : null}
      <div class="actions">
        <button type="submit">Speichern</button>
        {inline
          ? <button type="button" class="secondary camp-close">Schliessen</button>
          : <a class="btn secondary" href={`/admin/p/${puzzleId}/words`}>Abbrechen</a>}
        <span class="ie-status" aria-live="polite"></span>
      </div>
    </form>
  );
};

admin.get("/p/:id/day/:date", async (c) => {
  const puzzle = await loadPuzzle(c);
  const date = c.req.param("date");
  if (!puzzle || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.notFound();
  const word = (c.req.query("word") ?? "").toUpperCase().replace(/[^A-ZÄÖÜ]/g, "");
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM puzzle_messages WHERE puzzle_id = ? AND show_on = ? ORDER BY slot, segment",
  ).bind(puzzle.id, date).all<MessageRow>();
  // Nur das Formular, zum Aufklappen in der Wörterliste
  if (c.req.query("partial")) return c.html(<CampaignForm puzzleId={puzzle.id} date={date} word={word} msgs={results} inline />);
  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="words" />
      <Flash {...flashFrom(c)} />
      <p><a href={`/admin/p/${puzzle.id}/words`}>← zurück zu den Wörtern</a></p>
      <CampaignForm puzzleId={puzzle.id} date={date} word={word} msgs={results} />
    </Layout>,
  );
});

admin.post("/p/:id/day/:date", async (c) => {
  const puzzle = await loadPuzzle(c);
  const date = c.req.param("date");
  if (!puzzle || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.notFound();
  const word = c.req.query("word") ?? "";
  const inline = !!c.req.header("X-Inline");
  const self = `/admin/p/${puzzle.id}/day/${date}?word=${encodeURIComponent(word)}`;
  const fail = (err: string) => (inline ? c.json({ ok: false, error: err }, 400) : back(c, self, { err }));
  const body = await c.req.parseBody();

  const { results } = await c.env.DB.prepare(
    "SELECT * FROM puzzle_messages WHERE puzzle_id = ? AND show_on = ? AND segment IN ('member', 'nonmember') AND slot IN ('win', 'lose')",
  ).bind(puzzle.id, date).all<MessageRow>();
  const stmts: D1PreparedStatement[] = [];
  const saved: { text: string; buttonText: string | null }[] = [];
  for (const g of CAMPAIGN_GROUPS) {
    const buttonText = str(body[`${g.segment}_button_text`]) || null;
    const url = normalizeUrl(body[`${g.segment}_button_url`]);
    if (url.error) return fail(`${g.label}: ${url.error}`);
    for (const { slot } of CAMPAIGN_SLOTS) {
      const text = str(body[`${g.segment}_${slot}`]);
      const existing = results.filter((m) => m.slot === slot && m.segment === g.segment);
      // Pro Tag, Gruppe und Platz genau ein Kampagnen-Text
      for (const extra of existing.slice(1)) stmts.push(c.env.DB.prepare("DELETE FROM puzzle_messages WHERE id = ?").bind(extra.id));
      if (!text) {
        if (existing[0]) stmts.push(c.env.DB.prepare("DELETE FROM puzzle_messages WHERE id = ?").bind(existing[0].id));
        continue;
      }
      saved.push({ text, buttonText });
      if (existing[0]) {
        stmts.push(c.env.DB.prepare(
          "UPDATE puzzle_messages SET text = ?, button_text = ?, button_url = ?, active = 1, updated_at = datetime('now') WHERE id = ?",
        ).bind(text, buttonText, url.url, existing[0].id));
      } else {
        stmts.push(c.env.DB.prepare(
          `INSERT INTO puzzle_messages (id, puzzle_id, segment, slot, text, button_text, button_url, show_on, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        ).bind(crypto.randomUUID(), puzzle.id, g.segment, slot, text, buttonText, url.url, date));
      }
    }
  }
  stmts.push(touch(c.env.DB, puzzle.id));
  await c.env.DB.batch(stmts);
  if (inline) {
    const { results: left } = await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM puzzle_messages WHERE puzzle_id = ? AND show_on = ?",
    ).bind(puzzle.id, date).all<{ n: number }>();
    const first = saved.find((x) => x.buttonText) ?? saved[0];
    return c.json({ ok: true, active: (left[0]?.n ?? 0) > 0, buttonText: first?.buttonText ?? null, text: first?.text ?? "Kampagne" });
  }
  return back(c, `/admin/p/${puzzle.id}/words`, { ok: `Kampagne für ${formatDateCH(date)} gespeichert.` });
});

// ─── Aktionen: wiederkehrende Kampagnen mit Partner ─────────────

const MAX_PARTNER_LOGO_BYTES = 1024 * 1024;
const PARTNER_LOGO_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/svg+xml": "svg",
  "image/webp": "webp",
};

async function loadActions(db: D1Database, puzzleId: string) {
  const { results } = await db
    .prepare("SELECT * FROM puzzle_actions WHERE puzzle_id = ? ORDER BY created_at")
    .bind(puzzleId)
    .all<ActionRow>();
  return results;
}

async function loadAction(c: Ctx, puzzleId: string): Promise<ActionRow | null> {
  return c.env.DB.prepare("SELECT * FROM puzzle_actions WHERE id = ? AND puzzle_id = ?")
    .bind(c.req.param("actionId"), puzzleId)
    .first<ActionRow>();
}

const ActionPill: FC<{ puzzleId: string; action: ActionRow }> = ({ puzzleId, action }) => (
  <a class="act-pill" href={`/admin/p/${puzzleId}/actions/${action.id}`} title={`Aktion: ${describeSchedule(action)}`}>
    {action.emoji ? `${action.emoji} ` : "★ "}{action.name}
  </a>
);

const ActionForm: FC<{ puzzle: PuzzleRow; action: ActionRow | null; msgs: MessageRow[] }> = ({ puzzle, action, msgs }) => {
  const a = action;
  const days = a ? actionWeekdays(a) : [5];
  const skip = a ? actionSkipDates(a) : [];
  const get = (segment: string, slot: string) => msgs.find((m) => m.slot === slot && m.segment === segment);
  const today = todayZurich();
  const upcoming = a ? nextActionDates(a, today, 6) : [];
  return (
    <form class="card" method="post" enctype="multipart/form-data"
      action={a ? `/admin/p/${puzzle.id}/actions/${a.id}` : `/admin/p/${puzzle.id}/actions`}>
      <h2 style="margin-top: 0">{a ? `${a.emoji ?? ""} ${a.name}` : "Neue Aktion"}</h2>
      {a ? (
        <p class="hint" style="margin-top: 0">
          Nächste Termine: {upcoming.length ? upcoming.map((d) => formatDateCH(d)).join(" · ") : "keine"}
        </p>
      ) : null}

      <div class="row">
        <div style="flex: 3">
          <label>Name <span class="hint">erscheint im Spiel als Titel des Banners</span></label>
          <input type="text" name="name" value={a?.name ?? ""} placeholder="Gipfel der Woche" required />
        </div>
        <div style="flex: 1">
          <label>Emoji</label>
          <input type="text" name="emoji" value={a?.emoji ?? ""} placeholder="🥐" maxlength={8} />
        </div>
      </div>

      <h3>Wann</h3>
      <label>Wochentage</label>
      <div>
        {WEEKDAY_LABELS.map((l, i) => (
          <label class="check" style="display: inline-flex; margin-right: 12px">
            <input type="checkbox" name="weekdays" value={String(i + 1)} checked={days.includes(i + 1)} /> {l}
          </label>
        ))}
      </div>
      <div class="row">
        <div>
          <label>Ab</label>
          <input type="date" name="start_date" value={a?.start_date ?? today} required />
        </div>
        <div>
          <label>Bis <span class="hint">leer = ohne Ende</span></label>
          <input type="date" name="end_date" value={a?.end_date ?? ""} />
        </div>
      </div>
      <label>Aussetzen an <span class="hint">einzelne Tage ohne Aktion, z.B. Feiertage; ein Datum pro Zeile (TT.MM.JJJJ)</span></label>
      <textarea name="skip_dates" rows={2} placeholder="02.04.2027">{skip.map((d) => formatDateCH(d).slice(3)).join("\n")}</textarea>

      <label>Für wen</label>
      <select name="audience" style="max-width: 360px">
        {Object.entries(ACTION_AUDIENCES).map(([id, label]) => (
          <option value={id} selected={(a?.audience ?? "all") === id}>{label}</option>
        ))}
      </select>

      <h3>Partner <span class="hint">optional</span></h3>
      <div class="row">
        <div>
          <label>Bezeichnung</label>
          <input type="text" name="partner_label" value={a?.partner_label ?? ""} placeholder="präsentiert von" />
        </div>
        <div>
          <label>Name</label>
          <input type="text" name="partner_name" value={a?.partner_name ?? ""} placeholder="Bäckerei Beispiel" />
        </div>
      </div>
      <label>Link <span class="hint">ein Klick aufs Banner öffnet ihn</span></label>
      <input type="url" name="partner_url" value={a?.partner_url ?? ""} placeholder="https://…" />
      <label>Logo <span class="hint">PNG, JPG, SVG oder WebP, max. 1 MB; ohne Logo steht der Name</span></label>
      {a?.partner_logo_key ? (
        <div class="inline">
          <img class="logo-preview" src={`/${puzzle.slug}/partner/${a.id}?v=${encodeURIComponent(a.partner_logo_key)}`} alt="Logo" />
          <label class="check"><input type="checkbox" name="remove_logo" value="1" /> Logo entfernen</label>
        </div>
      ) : null}
      <input type="file" name="logo" accept="image/png,image/jpeg,image/svg+xml,image/webp" />

      <label>Farbe <span class="hint">ersetzt an diesen Tagen die Akzentfarbe, z.B. #d4881f; leer = wie immer</span></label>
      <input type="text" name="accent_color" value={a?.accent_color ?? ""} placeholder="#d4881f" style="max-width: 160px" />

      <h3>Gutschein</h3>
      <label class="check">
        <input type="checkbox" name="prize_enabled" value="1" checked={!!a?.prize_enabled} /> Wer das Rätsel löst, bekommt einen Gutschein
      </label>
      <p class="hint" style="margin-top: 4px">
        Nur wer über den Newsletter-Link spielt, einer pro Person und Tag, gültig nur an diesem Tag, nicht im Archiv.
        Eingelöst wird an der Theke per Wischen auf dem Handy, danach ist er verbraucht.
      </p>
      <div class="row">
        <div>
          <label>Was gibt es? <span class="hint">erscheint gross auf dem Gutschein</span></label>
          <input type="text" name="prize_label" value={a?.prize_label ?? ""} placeholder="1 Gipfeli" />
        </div>
        <div>
          <label>Wo einlösen?</label>
          <input type="text" name="prize_where" value={a?.prize_where ?? ""} placeholder="In allen Filialen von Bäckerei Beispiel" />
        </div>
      </div>

      <h3>Sprüche</h3>
      <p class="hint" style="margin-top: 0">
        Ersetzen an diesen Tagen die zufälligen Sprüche. Leere Felder = wie immer zufällig.
        Eine Kampagne für einen einzelnen Tag (in der Wörterliste) hat Vorrang.
      </p>
      <div class="row camp-groups">
        {CAMPAIGN_GROUPS.map((g) => {
          const btn = get(g.segment, "win") ?? get(g.segment, "lose");
          return (
            <fieldset class="camp-group">
              <legend>{g.label} <span class="hint">{g.hint}</span></legend>
              {CAMPAIGN_SLOTS.map(({ slot, label }) => (
                <>
                  <label>{label}</label>
                  <textarea name={`${g.segment}_${slot}`} rows={2}>{get(g.segment, slot)?.text ?? ""}</textarea>
                </>
              ))}
              <label>Button-Text</label>
              <input type="text" name={`${g.segment}_button_text`} value={btn?.button_text ?? ""} />
              <label>Button-Link <span class="hint">{g.urlHint}</span></label>
              <input type="url" name={`${g.segment}_button_url`} value={btn?.button_url ?? ""} placeholder="https://…" />
            </fieldset>
          );
        })}
      </div>

      <label class="check" style="margin-top: 14px">
        <input type="checkbox" name="active" value="1" checked={a ? !!a.active : true} /> Eingeschaltet
      </label>
      <div class="actions">
        <button type="submit">{a ? "Speichern" : "Aktion anlegen"}</button>
        <a class="btn secondary" href={`/admin/p/${puzzle.id}/actions`}>Abbrechen</a>
      </div>
    </form>
  );
};

admin.get("/p/:id/actions", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const today = todayZurich();
  const actions = await loadActions(c.env.DB, puzzle.id);
  const { results: dayCampaigns } = await c.env.DB.prepare(
    `SELECT show_on, MIN(text) AS text, MAX(button_text) AS button_text FROM puzzle_messages
     WHERE puzzle_id = ? AND show_on >= ? GROUP BY show_on ORDER BY show_on LIMIT 20`,
  ).bind(puzzle.id, today).all<{ show_on: string; text: string; button_text: string | null }>();
  const running = actionForDay(actions, today);

  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="actions" />
      <Flash {...flashFrom(c)} />
      <div class="card">
        <div class="inline" style="justify-content: space-between">
          <h2 style="margin: 0">Wiederkehrende Aktionen</h2>
          <a class="btn" href={`/admin/p/${puzzle.id}/actions/new`}>＋ Neue Aktion</a>
        </div>
        <p class="hint">
          Eine Aktion läuft automatisch an den gewählten Wochentagen, z.B. jeden Freitag. Sie zeigt ein Partner-Banner über dem
          Spielfeld, kann die Farbe ändern und eigene Sprüche ausspielen. Sie gilt nur fürs Rätsel des Tages, nicht im Archiv.
          {running ? <> Heute läuft: <ActionPill puzzleId={puzzle.id} action={running} /></> : null}
        </p>
        {actions.length === 0 ? <p>Noch keine Aktion.</p> : actions.map((a) => {
          const next = nextActionDates(a, today, 3);
          return (
            <div class="act-row">
              <div class="act-main">
                <div class="inline">
                  <ActionPill puzzleId={puzzle.id} action={a} />
                  <span class={a.active ? "badge on" : "badge"}>{a.active ? "eingeschaltet" : "ausgeschaltet"}</span>
                </div>
                <div>{describeSchedule(a)}</div>
                <div class="hint">
                  {ACTION_AUDIENCES[a.audience]}
                  {a.partner_name ? ` · ${a.partner_label || "präsentiert von"} ${a.partner_name}` : ""}
                  {a.prize_enabled ? ` · 🎟 Gutschein: ${a.prize_label ?? ""}` : ""}
                  {" · "}nächste: {next.length ? next.map((d) => formatDateCH(d)).join(", ") : "keine"}
                </div>
              </div>
              <div class="inline act-buttons">
                <a class="btn small secondary" href={`/admin/p/${puzzle.id}/actions/${a.id}`}>Bearbeiten</a>
                <form method="post" action={`/admin/p/${puzzle.id}/actions/${a.id}/toggle`}>
                  <button class="small secondary" type="submit">{a.active ? "Ausschalten" : "Einschalten"}</button>
                </form>
                <ConfirmButton action={`/admin/p/${puzzle.id}/actions/${a.id}/delete`} label="✕"
                  confirm={`Aktion «${a.name}» mit Logo und Sprüchen löschen?`} />
              </div>
            </div>
          );
        })}
      </div>

      <div class="card">
        <h2 style="margin-top: 0">Einzelne Tage</h2>
        <p class="hint">
          Kampagnen für einen bestimmten Tag trägst du direkt in der <a href={`/admin/p/${puzzle.id}/words`}>Wörterliste</a> ein
          (Spalte «Kampagne»). Sie haben Vorrang vor einer Aktion am selben Tag.
        </p>
        {dayCampaigns.length === 0 ? <p>Keine geplant.</p> : (
          <table>
            <tbody>
              {dayCampaigns.map((d) => (
                <tr><td style="width: 160px">{formatDateCH(d.show_on)}</td>
                  <td>📣 {d.button_text ? `«${d.button_text}» · ` : ""}{d.text.slice(0, 80)}{d.text.length > 80 ? "…" : ""}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Layout>,
  );
});

admin.get("/p/:id/actions/new", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="actions" />
      <Flash {...flashFrom(c)} />
      <p><a href={`/admin/p/${puzzle.id}/actions`}>← alle Aktionen</a></p>
      <ActionForm puzzle={puzzle} action={null} msgs={[]} />
    </Layout>,
  );
});

admin.get("/p/:id/actions/:actionId", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const action = await loadAction(c, puzzle.id);
  if (!action) return c.notFound();
  const { results: msgs } = await c.env.DB.prepare("SELECT * FROM puzzle_messages WHERE action_id = ?")
    .bind(action.id).all<MessageRow>();
  const { results: voucherDays } = await c.env.DB.prepare(
    `SELECT day, COUNT(*) AS issued, COUNT(redeemed_at) AS redeemed FROM action_vouchers
     WHERE action_id = ? GROUP BY day ORDER BY day DESC LIMIT 20`,
  ).bind(action.id).all<{ day: string; issued: number; redeemed: number }>();
  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="actions" />
      <Flash {...flashFrom(c)} />
      <p><a href={`/admin/p/${puzzle.id}/actions`}>← alle Aktionen</a></p>
      <ActionForm puzzle={puzzle} action={action} msgs={msgs} />
      {action.prize_enabled || voucherDays.length ? (
        <div class="card">
          <h2 style="margin-top: 0">Gutscheine</h2>
          {voucherDays.length === 0 ? <p>Noch keine ausgegeben.</p> : (
            <table>
              <thead><tr><th>Tag</th><th>ausgegeben</th><th>eingelöst</th><th>Quote</th></tr></thead>
              <tbody>
                {voucherDays.map((d) => (
                  <tr>
                    <td>{formatDateCH(d.day)}</td><td>{d.issued}</td><td>{d.redeemed}</td>
                    <td>{d.issued ? Math.round((d.redeemed / d.issued) * 100) : 0} %</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}
    </Layout>,
  );
});

/** Anlegen und Bearbeiten: liest das Formular, speichert Aktion, Logo und Sprüche. */
async function saveAction(c: Ctx, puzzle: PuzzleRow, existing: ActionRow | null) {
  const self = existing ? `/admin/p/${puzzle.id}/actions/${existing.id}` : `/admin/p/${puzzle.id}/actions/new`;
  const body = await c.req.parseBody({ all: true });
  const one = (k: string) => str(Array.isArray(body[k]) ? (body[k] as unknown[])[0] : body[k]);

  const name = one("name");
  if (!name) return back(c, self, { err: "Bitte einen Namen eingeben." });
  const weekdays = [...new Set(([] as unknown[]).concat(body.weekdays ?? []).map(Number).filter((d) => d >= 1 && d <= 7))].sort();
  if (!weekdays.length) return back(c, self, { err: "Bitte mindestens einen Wochentag wählen." });
  const start = parseDateInput(one("start_date"));
  if (!start) return back(c, self, { err: "Bitte ein Startdatum wählen." });
  const endRaw = one("end_date");
  const end = endRaw ? parseDateInput(endRaw) : null;
  if (endRaw && !end) return back(c, self, { err: "Das Enddatum ist ungültig." });
  if (end && end < start) return back(c, self, { err: "Das Enddatum liegt vor dem Start." });
  const skip: string[] = [];
  for (const line of one("skip_dates").split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean)) {
    const d = parseDateInput(line);
    if (!d) return back(c, self, { err: `«${line}» ist kein Datum (TT.MM.JJJJ).` });
    skip.push(d);
  }
  const audience = (Object.keys(ACTION_AUDIENCES).includes(one("audience")) ? one("audience") : "all") as ActionAudience;
  const partnerUrl = normalizeUrl(one("partner_url"));
  if (partnerUrl.error) return back(c, self, { err: `Partner-Link: ${partnerUrl.error}` });
  const colorRaw = one("accent_color");
  const color = colorRaw ? normalizeColor(colorRaw) : null;
  if (colorRaw && !color) return back(c, self, { err: "Farbe bitte als #rrggbb, z.B. #d4881f." });

  // Sprüche prüfen, bevor etwas gespeichert wird
  const texts: { segment: string; slot: string; text: string; buttonText: string | null; url: string | null }[] = [];
  for (const g of CAMPAIGN_GROUPS) {
    const url = normalizeUrl(one(`${g.segment}_button_url`));
    if (url.error) return back(c, self, { err: `${g.label}: ${url.error}` });
    const buttonText = one(`${g.segment}_button_text`) || null;
    for (const { slot } of CAMPAIGN_SLOTS) {
      const text = one(`${g.segment}_${slot}`);
      if (text) texts.push({ segment: g.segment, slot, text, buttonText, url: url.url });
    }
  }

  if (one("prize_enabled") === "1" && !one("prize_label")) return back(c, self, { err: "Bitte angeben, was es gibt (z.B. «1 Gipfeli»)." });

  const id = existing?.id ?? crypto.randomUUID();
  let logoKey = existing?.partner_logo_key ?? null;
  const logo = Array.isArray(body.logo) ? body.logo[0] : body.logo;
  if (logo instanceof File && logo.size > 0) {
    const ext = PARTNER_LOGO_TYPES[logo.type];
    if (!ext) return back(c, self, { err: "Logo: nur PNG, JPG, SVG oder WebP." });
    if (logo.size > MAX_PARTNER_LOGO_BYTES) return back(c, self, { err: "Logo ist grösser als 1 MB." });
    logoKey = `partners/${id}-${Date.now()}.${ext}`;
    await c.env.FILES.put(logoKey, await logo.arrayBuffer(), { httpMetadata: { contentType: logo.type } });
  } else if (one("remove_logo") === "1") {
    logoKey = null;
  }
  if (existing?.partner_logo_key && logoKey !== existing.partner_logo_key) await c.env.FILES.delete(existing.partner_logo_key);

  const values = [
    name, one("emoji") || null, JSON.stringify(weekdays), start, end, JSON.stringify([...new Set(skip)].sort()), audience,
    one("partner_label") || null, one("partner_name") || null, partnerUrl.url, logoKey, color, one("active") === "1" ? 1 : 0,
    one("prize_enabled") === "1" ? 1 : 0, one("prize_label") || null, one("prize_where") || null,
  ];
  const db = c.env.DB;
  const stmts: D1PreparedStatement[] = [
    existing
      ? db.prepare(
          `UPDATE puzzle_actions SET name = ?, emoji = ?, weekdays = ?, start_date = ?, end_date = ?, skip_dates = ?, audience = ?,
             partner_label = ?, partner_name = ?, partner_url = ?, partner_logo_key = ?, accent_color = ?, active = ?,
             prize_enabled = ?, prize_label = ?, prize_where = ?, updated_at = datetime('now') WHERE id = ?`,
        ).bind(...values, id)
      : db.prepare(
          `INSERT INTO puzzle_actions (name, emoji, weekdays, start_date, end_date, skip_dates, audience,
             partner_label, partner_name, partner_url, partner_logo_key, accent_color, active,
             prize_enabled, prize_label, prize_where, id, puzzle_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(...values, id, puzzle.id),
    // Sprüche der Aktion neu schreiben
    db.prepare("DELETE FROM puzzle_messages WHERE action_id = ?").bind(id),
    ...texts.map((t) =>
      db.prepare(
        `INSERT INTO puzzle_messages (id, puzzle_id, segment, slot, text, button_text, button_url, action_id, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      ).bind(crypto.randomUUID(), puzzle.id, t.segment, t.slot, t.text, t.buttonText, t.url, id),
    ),
    touch(db, puzzle.id),
  ];
  await db.batch(stmts);
  return back(c, `/admin/p/${puzzle.id}/actions`, { ok: `Aktion «${name}» gespeichert.` });
}

admin.post("/p/:id/actions", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  return saveAction(c, puzzle, null);
});

admin.post("/p/:id/actions/:actionId", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const action = await loadAction(c, puzzle.id);
  if (!action) return c.notFound();
  return saveAction(c, puzzle, action);
});

admin.post("/p/:id/actions/:actionId/toggle", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const action = await loadAction(c, puzzle.id);
  if (!action) return c.notFound();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE puzzle_actions SET active = ?, updated_at = datetime('now') WHERE id = ?").bind(action.active ? 0 : 1, action.id),
    touch(c.env.DB, puzzle.id),
  ]);
  return back(c, `/admin/p/${puzzle.id}/actions`, { ok: `«${action.name}» ${action.active ? "ausgeschaltet" : "eingeschaltet"}.` });
});

admin.post("/p/:id/actions/:actionId/delete", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const action = await loadAction(c, puzzle.id);
  if (!action) return c.notFound();
  if (action.partner_logo_key) await c.env.FILES.delete(action.partner_logo_key);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM puzzle_messages WHERE action_id = ?").bind(action.id),
    c.env.DB.prepare("DELETE FROM action_vouchers WHERE action_id = ?").bind(action.id),
    c.env.DB.prepare("DELETE FROM puzzle_actions WHERE id = ?").bind(action.id),
    touch(c.env.DB, puzzle.id),
  ]);
  return back(c, `/admin/p/${puzzle.id}/actions`, { ok: `Aktion «${action.name}» gelöscht.` });
});

admin.post("/p/:id/words", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const path = `/admin/p/${puzzle.id}/words`;
  const body = await c.req.parseBody();
  const words = splitSolutions(str(body.solutions));
  if (words.length === 0) return back(c, path, { err: "Keine Wörter eingegeben." });

  const len = wordLength(puzzle);
  const errors = words.map((w) => validateWordleSolution(w, len)).filter(Boolean);
  if (errors.length) return back(c, path, { err: `Nichts hinzugefügt. ${errors.join(" ")}` });

  const { results: existing } = await c.env.DB.prepare(
    "SELECT solution, played_on FROM puzzle_entries WHERE puzzle_id = ?",
  ).bind(puzzle.id).all<{ solution: string; played_on: string | null }>();
  const queued = new Set(existing.filter((e) => !e.played_on).map((e) => e.solution));
  const playedBefore = new Set(existing.filter((e) => e.played_on).map((e) => e.solution));

  const unique = [...new Set(words)];
  const toAdd = unique.filter((w) => !queued.has(w));
  const skipped = unique.filter((w) => queued.has(w));
  if (toAdd.length === 0) return back(c, path, { err: "Alle Wörter sind schon in der Warteschlange." });

  const max = await c.env.DB.prepare("SELECT COALESCE(MAX(position), 0) AS m FROM puzzle_entries WHERE puzzle_id = ?")
    .bind(puzzle.id).first<{ m: number }>();
  let pos = max?.m ?? 0;
  await c.env.DB.batch([
    ...toAdd.map((w) =>
      c.env.DB.prepare("INSERT INTO puzzle_entries (id, puzzle_id, solution, position) VALUES (?, ?, ?, ?)")
        .bind(crypto.randomUUID(), puzzle.id, w, ++pos),
    ),
    touch(c.env.DB, puzzle.id),
  ]);

  const notes: string[] = [];
  if (skipped.length) notes.push(`Schon in der Warteschlange, übersprungen: ${skipped.join(", ")}.`);
  const repeats = toAdd.filter((w) => playedBefore.has(w));
  if (repeats.length) notes.push(`Wurden früher schon gespielt: ${repeats.join(", ")}.`);
  const unknown = puzzle.type === "wordle" ? toAdd.filter((w) => !isInDictionary(w)) : [];
  if (unknown.length) notes.push(`Nicht in der Wortliste (funktioniert trotzdem): ${unknown.join(", ")}.`);
  return back(c, path, { ok: `${toAdd.length} ${toAdd.length === 1 ? "Wort" : "Wörter"} hinzugefügt. ${notes.join(" ")}`.trim() });
});

admin.post("/p/:id/words/:entryId/move", async (c) => {
  const puzzleId = c.req.param("id");
  const path = `/admin/p/${puzzleId}/words`;
  const body = await c.req.parseBody();
  const dir = str(body.dir);
  const to = Number(str(body.to));
  const { results } = await c.env.DB.prepare(
    "SELECT id, position FROM puzzle_entries WHERE puzzle_id = ? AND played_on IS NULL ORDER BY position",
  ).bind(puzzleId).all<{ id: string; position: number }>();
  const idx = results.findIndex((e) => e.id === c.req.param("entryId"));
  if (idx === -1) return back(c, path, { err: "Wort nicht gefunden oder schon gespielt." });

  const order = results.map((e) => e.id);
  const [moved] = order.splice(idx, 1);
  const target = Number.isInteger(to) && to >= 1 ? Math.min(order.length, to - 1)
    : dir === "top" ? 0 : dir === "up" ? Math.max(0, idx - 1) : Math.min(order.length, idx + 1);
  order.splice(target, 0, moved);

  // Bestehende Positionswerte in neuer Reihenfolge wiederverwenden: bleibt hinter gespielten Wörtern
  const positions = results.map((e) => e.position);
  await c.env.DB.batch(
    order.map((id, i) =>
      c.env.DB.prepare("UPDATE puzzle_entries SET position = ? WHERE id = ? AND played_on IS NULL").bind(positions[i], id),
    ),
  );
  return back(c, path);
});

admin.post("/p/:id/words/:entryId/delete", async (c) => {
  const puzzleId = c.req.param("id");
  const res = await c.env.DB.prepare("DELETE FROM puzzle_entries WHERE id = ? AND puzzle_id = ? AND played_on IS NULL")
    .bind(c.req.param("entryId"), puzzleId).run();
  return back(c, `/admin/p/${puzzleId}/words`, res.meta.changes
    ? { ok: "Wort entfernt." }
    : { err: "Gespielte Wörter können nicht entfernt werden." });
});

admin.post("/p/:id/wordsource", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const path = `/admin/p/${puzzle.id}/words`;
  const listId = str((await c.req.parseBody()).word_list_id) || null;
  if (listId) {
    const list = await c.env.DB.prepare("SELECT * FROM word_lists WHERE id = ?").bind(listId).first<WordListRow>();
    if (!list) return back(c, path, { err: "Liste nicht gefunden." });
    if (puzzle.type === "wordle" && list.word_length !== wordLength(puzzle)) {
      return back(c, path, { err: `Die Liste hat ${list.word_length}-Buchstaben-Wörter, das Rätsel braucht ${wordLength(puzzle)}.` });
    }
  }
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE puzzles SET word_list_id = ? WHERE id = ?").bind(listId, puzzle.id),
    ...(listId === puzzle.word_list_id ? [] : [c.env.DB.prepare("DELETE FROM puzzle_word_order WHERE puzzle_id = ?").bind(puzzle.id)]),
    touch(c.env.DB, puzzle.id),
  ]);
  return back(c, path, { ok: listId ? "Rätsel nutzt jetzt die Wortliste." : "Rätsel nutzt wieder die eigene Warteschlange." });
});

async function loadListPuzzle(c: Ctx) {
  const puzzle = await loadPuzzle(c);
  return puzzle?.word_list_id ? (puzzle as PuzzleRow & { word_list_id: string }) : null;
}

admin.post("/p/:id/listorder/move", async (c) => {
  const puzzle = await loadListPuzzle(c);
  if (!puzzle) return c.notFound();
  const path = `/admin/p/${puzzle.id}/words`;
  const body = await c.req.parseBody();
  const word = str(body.word);
  const dir = str(body.dir);
  const to = Number(str(body.to));
  const order = await upcomingListWords(c.env.DB, puzzle.id, puzzle.word_list_id);
  const idx = order.indexOf(word);
  if (idx === -1) return back(c, path, { err: "Wort nicht gefunden oder schon gespielt." });
  order.splice(idx, 1);
  let target: number;
  // Eine eingetippte Zielnummer hat Vorrang (Enter im Feld löst sonst den ersten Knopf aus)
  if (Number.isInteger(to) && to >= 1) target = Math.min(order.length, to - 1);
  else if (dir === "top") target = 0;
  else if (dir === "up") target = Math.max(0, idx - 1);
  else if (dir === "down") target = Math.min(order.length, idx + 1);
  else return back(c, path);
  order.splice(target, 0, word);
  await savePuzzleOrder(c.env.DB, puzzle.id, order);
  return back(c, path);
});

// Wort aus der Warteschlange löschen: verschwindet aus der globalen Liste und damit bei allen Rätseln
admin.post("/p/:id/listorder/remove", async (c) => {
  const puzzle = await loadListPuzzle(c);
  if (!puzzle) return c.notFound();
  const path = `/admin/p/${puzzle.id}/words`;
  const word = str((await c.req.parseBody()).word);
  const order = await upcomingListWords(c.env.DB, puzzle.id, puzzle.word_list_id);
  if (!order.includes(word)) return back(c, path, { err: "Wort nicht gefunden oder schon gespielt." });
  const db = c.env.DB;
  await db.batch([
    db.prepare("DELETE FROM word_list_items WHERE list_id = ? AND word = ?").bind(puzzle.word_list_id, word),
    db.prepare("DELETE FROM puzzle_word_order WHERE word = ? AND puzzle_id IN (SELECT id FROM puzzles WHERE word_list_id = ?)")
      .bind(word, puzzle.word_list_id),
  ]);
  // Positionen der Liste lückenlos halten
  const { results } = await db.prepare("SELECT id FROM word_list_items WHERE list_id = ? ORDER BY position")
    .bind(puzzle.word_list_id).all<{ id: string }>();
  await batchChunks(db, [
    ...results.map((r, i) => db.prepare("UPDATE word_list_items SET position = ? WHERE id = ?").bind(i + 1, r.id)),
    touchList(db, puzzle.word_list_id),
  ]);
  return back(c, path, { ok: `${word} wurde aus der Wortliste gelöscht.` });
});

// Wort direkt in der Warteschlange eines Rätsels einfügen; kommt automatisch in die globale Liste
admin.post("/p/:id/listorder/insert", async (c) => {
  const puzzle = await loadListPuzzle(c);
  if (!puzzle) return c.notFound();
  const path = `/admin/p/${puzzle.id}/words`;
  const list = await c.env.DB.prepare("SELECT * FROM word_lists WHERE id = ?").bind(puzzle.word_list_id).first<WordListRow>();
  if (!list) return c.notFound();
  const body = await c.req.parseBody();
  const word = str(body.word).trim().toUpperCase();
  const err = validateWordleSolution(word, list.word_length);
  if (err) return back(c, path, { err });

  const order = await upcomingListWords(c.env.DB, puzzle.id, list.id);
  const inList = await c.env.DB.prepare("SELECT 1 FROM word_list_items WHERE list_id = ? AND word = ?")
    .bind(list.id, word).first();
  if (inList && !order.includes(word)) {
    return back(c, path, { err: `${word} hatte dieses Rätsel schon einmal.` });
  }
  if (!inList) {
    const max = await c.env.DB.prepare("SELECT COALESCE(MAX(position), 0) AS m FROM word_list_items WHERE list_id = ?")
      .bind(list.id).first<{ m: number }>();
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO word_list_items (id, list_id, word, position) VALUES (?, ?, ?, ?)")
        .bind(crypto.randomUUID(), list.id, word, (max?.m ?? 0) + 1),
      touchList(c.env.DB, list.id),
    ]);
  }
  const rest = order.filter((w) => w !== word);
  // Zuoberst einfügen, aber ein heute fälliges, noch nicht aktiviertes Wort nicht verdrängen
  const today = todayZurich();
  const [todayRow, pausesRes] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT 1 FROM puzzle_entries WHERE puzzle_id = ? AND played_on = ?").bind(puzzle.id, today),
    c.env.DB.prepare("SELECT * FROM puzzle_pauses WHERE puzzle_id = ?").bind(puzzle.id),
  ]);
  const todayPending = todayRow.results.length === 0
    && isPuzzleDay(today, parseWeekdays(puzzle), pausesRes.results as PauseRow[]);
  rest.splice(todayPending ? Math.min(1, rest.length) : 0, 0, word);
  await savePuzzleOrder(c.env.DB, puzzle.id, rest);

  const notes: string[] = [];
  notes.push(inList
    ? `${word} war schon in der Liste und steht jetzt zuoberst. Zieh es an den gewünschten Tag.`
    : `${word} steht jetzt zuoberst und ist in der Liste «${list.name}». Zieh es an den gewünschten Tag.`);
  if (list.language === "de" && list.word_length === 5 && !isInDictionary(word)) notes.push("Nicht im Wörterbuch (funktioniert trotzdem).");
  return back(c, path, { ok: notes.join(" ") });
});

admin.post("/p/:id/listorder/shuffle", async (c) => {
  const puzzle = await loadListPuzzle(c);
  if (!puzzle) return c.notFound();
  await savePuzzleOrder(c.env.DB, puzzle.id, shuffle(await upcomingListWords(c.env.DB, puzzle.id, puzzle.word_list_id)));
  return back(c, `/admin/p/${puzzle.id}/words`, { ok: "Reihenfolge neu gemischt." });
});

admin.post("/p/:id/listorder/reset", async (c) => {
  const puzzle = await loadListPuzzle(c);
  if (!puzzle) return c.notFound();
  await c.env.DB.prepare("DELETE FROM puzzle_word_order WHERE puzzle_id = ?").bind(puzzle.id).run();
  return back(c, `/admin/p/${puzzle.id}/words`, { ok: "Reihenfolge der Liste übernommen." });
});

// ─── Globale Wortlisten ─────────────────────────────────────────

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function loadList(c: Ctx) {
  return c.env.DB.prepare("SELECT * FROM word_lists WHERE id = ?").bind(c.req.param("listId")).first<WordListRow>();
}

function touchList(db: D1Database, id: string) {
  return db.prepare("UPDATE word_lists SET updated_at = datetime('now') WHERE id = ?").bind(id);
}

/** D1 erlaubt pro Batch begrenzt viele Statements: in Stücken schreiben. */
async function batchChunks(db: D1Database, stmts: D1PreparedStatement[], size = 90) {
  for (let i = 0; i < stmts.length; i += size) await db.batch(stmts.slice(i, i + size));
}

admin.get("/lists", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT l.*, (SELECT COUNT(*) FROM word_list_items i WHERE i.list_id = l.id) AS words,
       (SELECT group_concat(p.name, ', ') FROM puzzles p WHERE p.word_list_id = l.id) AS used_by
     FROM word_lists l ORDER BY l.name`,
  ).all<WordListRow & { words: number; used_by: string | null }>();
  return c.html(
    <Layout title="Wortlisten" adminEmail={c.get("adminEmail")}>
      <p><a href="/admin">← Alle Rätsel</a></p>
      <h1>Wortlisten</h1>
      <p class="lead">Globale Listen, die du einmal pflegst und beliebig vielen Rätseln zuweist (im Tab «Wörter» des Rätsels).</p>
      <Flash {...flashFrom(c)} />
      <div class="card">
        {results.length === 0 ? <p>Noch keine Listen.</p> : (
          <table>
            <thead><tr><th>Name</th><th>Sprache</th><th>Wörter</th><th>Genutzt von</th></tr></thead>
            <tbody>
              {results.map((l) => (
                <tr>
                  <td><a href={`/admin/lists/${l.id}`}><strong>{l.name}</strong></a></td>
                  <td>{LIST_LANGUAGES[l.language]}</td>
                  <td>{l.words}</td>
                  <td>{l.used_by ?? <span class="hint">–</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <form class="card" method="post" action="/admin/lists">
        <h2 style="margin-top: 0">Neue Liste</h2>
        <div class="row">
          <div><label>Name <span class="hint">z.B. «Englisch 5 Buchstaben»</span></label><input type="text" name="name" required /></div>
          <div>
            <label>Sprache <span class="hint">Nur bei Deutsch werden Rateversuche gegen das Wörterbuch geprüft</span></label>
            <select name="language">
              {Object.entries(LIST_LANGUAGES).map(([id, label]) => <option value={id}>{label}</option>)}
            </select>
          </div>
          <div><label>Wortlänge</label><input type="number" name="word_length" value="5" min="3" max="10" /></div>
        </div>
        <div class="actions"><button type="submit">Anlegen</button></div>
      </form>
    </Layout>,
  );
});

admin.post("/lists", async (c) => {
  const body = await c.req.parseBody();
  const name = str(body.name);
  const language = (str(body.language) || "de") as ListLanguage;
  const len = Number(str(body.word_length) || 5);
  if (!name) return back(c, "/admin/lists", { err: "Name fehlt." });
  if (!LIST_LANGUAGES[language]) return back(c, "/admin/lists", { err: "Unbekannte Sprache." });
  if (!Number.isInteger(len) || len < 3 || len > 10) return back(c, "/admin/lists", { err: "Wortlänge muss 3–10 sein." });
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO word_lists (id, name, language, word_length) VALUES (?, ?, ?, ?)")
    .bind(id, name, language, len).run();
  return back(c, `/admin/lists/${id}`, { ok: "Liste angelegt." });
});

admin.get("/lists/:listId", async (c) => {
  const list = await loadList(c);
  if (!list) return c.notFound();
  const [itemsRes, usedRes] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM word_list_items WHERE list_id = ? ORDER BY position").bind(list.id),
    c.env.DB.prepare("SELECT id, name FROM puzzles WHERE word_list_id = ? ORDER BY name").bind(list.id),
  ]);
  const items = itemsRes.results as WordListItemRow[];
  const usedBy = usedRes.results as { id: string; name: string }[];
  // Welche Wörter hatte welches zugewiesene Rätsel schon?
  const playedBy = new Map<string, string[]>();
  for (const p of usedBy) {
    const { results } = await c.env.DB.prepare(
      "SELECT solution FROM puzzle_entries WHERE puzzle_id = ? AND played_on IS NOT NULL",
    ).bind(p.id).all<{ solution: string }>();
    for (const r of results) playedBy.set(r.solution, [...(playedBy.get(r.solution) ?? []), p.name]);
  }
  const base = `/admin/lists/${list.id}`;
  return c.html(
    <Layout title={list.name} adminEmail={c.get("adminEmail")}>
      <p><a href="/admin/lists">← Alle Wortlisten</a></p>
      <div class="inline"><h1>{list.name}</h1><span class="badge">{LIST_LANGUAGES[list.language]}</span><span class="badge">{list.word_length} Buchstaben</span></div>
      <p class="lead">
        {items.length} Wörter.{" "}
        {usedBy.length
          ? <>Genutzt von {usedBy.map((p, i) => <>{i ? ", " : ""}<a href={`/admin/p/${p.id}/words`}>{p.name}</a></>)}.</>
          : "Noch keinem Rätsel zugewiesen."}
      </p>
      <Flash {...flashFrom(c)} />

      <form class="card" method="post" action={`${base}/words`}>
        <h2 style="margin-top: 0">Wörter hinzufügen</h2>
        <p class="hint">Eines pro Zeile oder mit Komma getrennt. Genau {list.word_length} Buchstaben A–Z, ohne Umlaute. Doppelte werden übersprungen.</p>
        <textarea name="words" placeholder={"APFEL\nSTERN\nWOLKE"} required></textarea>
        <label class="check"><input type="radio" name="where" value="end" checked /> ans Ende</label>
        <label class="check"><input type="radio" name="where" value="random" /> zufällig in die Liste einmischen</label>
        <div class="actions"><button type="submit">Hinzufügen</button></div>
      </form>

      <div class="card">
        <div class="inline" style="justify-content: space-between">
          <h2 style="margin: 0">Reihenfolge</h2>
          {items.length > 1 ? <ConfirmButton action={`${base}/shuffle`} label="Ganze Liste zufällig mischen" confirm="Die ganze Reihenfolge wird zufällig neu gemischt. Fortfahren?" class="secondary" /> : null}
        </div>
        <p class="hint">
          Standard-Reihenfolge der Liste. Jedes Rätsel kann im Tab «Wörter» seine eigene Reihenfolge haben;
          solange es keine hat, gilt diese. Zum Verschieben: Zielnummer eintippen und Enter.
        </p>
        {items.length === 0 ? <p>Leer.</p> : (
          <table class="sortable">
            <thead><tr><th></th><th>#</th><th>Wort</th><th></th><th></th></tr></thead>
            <tbody>
              {items.map((e, i) => (
                <tr data-pos={i + 1}>
                  <td class="grip" title="Ziehen zum Verschieben">⠿</td>
                  <td class="num">{i + 1}</td>
                  <td class="mono"><strong>{e.word}</strong></td>
                  <td>
                    {list.language === "de" && list.word_length === 5 && !isInDictionary(e.word)
                      ? <span class="badge warn" title="Nicht im Wörterbuch. Als Lösung funktioniert es trotzdem.">nicht in Wortliste</span>
                      : null}{" "}
                    {playedBy.get(e.word) ? <span class="badge" title={`Schon gespielt: ${playedBy.get(e.word)!.join(", ")}`}>gespielt</span> : null}
                  </td>
                  <td style="text-align: right; white-space: nowrap">
                    <form class="move" method="post" action={`${base}/items/${e.id}/move`} style="display: inline">
                      <input type="number" name="to" min="1" max={items.length} placeholder={String(i + 1)} style="width: 70px; padding: 3px 6px" title="An Position verschieben" />{" "}
                      <button class="small secondary" name="dir" value="top" disabled={i === 0} title="An den Anfang">⤒</button>{" "}
                      <button class="small secondary" name="dir" value="up" disabled={i === 0} title="Nach oben">↑</button>{" "}
                      <button class="small secondary" name="dir" value="down" disabled={i === items.length - 1} title="Nach unten">↓</button>
                    </form>{" "}
                    <span style="display: inline-block">
                      <ConfirmButton action={`${base}/items/${e.id}/delete`} label="✕" confirm={`${e.word} aus der Liste entfernen?`} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <form class="card" method="post" action={`${base}/settings`}>
        <h2 style="margin-top: 0">Einstellungen</h2>
        <div class="row">
          <div><label>Name</label><input type="text" name="name" value={list.name} required /></div>
          <div>
            <label>Sprache</label>
            <select name="language">
              {Object.entries(LIST_LANGUAGES).map(([id, label]) => <option value={id} selected={id === list.language}>{label}</option>)}
            </select>
          </div>
        </div>
        <div class="actions"><button type="submit">Speichern</button></div>
      </form>

      <div class="card danger-zone">
        <h2 style="margin-top: 0">Liste löschen</h2>
        <p class="hint">Rätsel, die sie nutzen, fallen auf ihre eigene Warteschlange zurück. Bereits gespielte Wörter bleiben im Archiv.</p>
        <ConfirmButton action={`${base}/delete`} label="Liste löschen" confirm={`«${list.name}» mit ${items.length} Wörtern endgültig löschen?`} class="danger" />
      </div>
    </Layout>,
  );
});

admin.post("/lists/:listId/words", async (c) => {
  const list = await loadList(c);
  if (!list) return c.notFound();
  const path = `/admin/lists/${list.id}`;
  const body = await c.req.parseBody();
  const words = splitSolutions(str(body.words));
  if (words.length === 0) return back(c, path, { err: "Keine Wörter eingegeben." });
  const errors = words.map((w) => validateWordleSolution(w, list.word_length)).filter(Boolean);
  if (errors.length) return back(c, path, { err: `Nichts hinzugefügt. ${errors.join(" ")}` });

  const { results: existing } = await c.env.DB.prepare(
    "SELECT id, word FROM word_list_items WHERE list_id = ? ORDER BY position",
  ).bind(list.id).all<{ id: string; word: string }>();
  const have = new Set(existing.map((e) => e.word));
  const unique = [...new Set(words)];
  const toAdd = unique.filter((w) => !have.has(w));
  const skipped = unique.filter((w) => have.has(w));
  if (toAdd.length === 0) return back(c, path, { err: "Alle Wörter sind schon in der Liste." });

  const stmts: D1PreparedStatement[] = [];
  if (str(body.where) === "random") {
    // Neue Wörter an zufälligen Stellen einfügen, bestehende behalten ihre Reihenfolge
    const order: ({ id: string } | { word: string })[] = existing.map((e) => ({ id: e.id }));
    for (const w of shuffle(toAdd)) order.splice(Math.floor(Math.random() * (order.length + 1)), 0, { word: w });
    order.forEach((o, i) => {
      stmts.push("id" in o
        ? c.env.DB.prepare("UPDATE word_list_items SET position = ? WHERE id = ?").bind(i + 1, o.id)
        : c.env.DB.prepare("INSERT INTO word_list_items (id, list_id, word, position) VALUES (?, ?, ?, ?)")
            .bind(crypto.randomUUID(), list.id, o.word, i + 1));
    });
  } else {
    toAdd.forEach((w, i) => stmts.push(
      c.env.DB.prepare("INSERT INTO word_list_items (id, list_id, word, position) VALUES (?, ?, ?, ?)")
        .bind(crypto.randomUUID(), list.id, w, existing.length + i + 1),
    ));
  }
  stmts.push(touchList(c.env.DB, list.id));
  await batchChunks(c.env.DB, stmts);

  if (str(body.where) === "random") {
    // Rätsel mit eigener Reihenfolge: neue Wörter auch dort zufällig einmischen
    const { results: ordered } = await c.env.DB.prepare(
      `SELECT p.id FROM puzzles p WHERE p.word_list_id = ?
         AND EXISTS (SELECT 1 FROM puzzle_word_order o WHERE o.puzzle_id = p.id)`,
    ).bind(list.id).all<{ id: string }>();
    const added = new Set(toAdd);
    for (const p of ordered) {
      const order = (await upcomingListWords(c.env.DB, p.id, list.id)).filter((w) => !added.has(w));
      for (const w of shuffle(toAdd)) order.splice(Math.floor(Math.random() * (order.length + 1)), 0, w);
      await savePuzzleOrder(c.env.DB, p.id, order);
    }
  }

  const notes: string[] = [];
  if (skipped.length) notes.push(`Schon in der Liste, übersprungen: ${skipped.join(", ")}.`);
  const unknown = list.language === "de" && list.word_length === 5 ? toAdd.filter((w) => !isInDictionary(w)) : [];
  if (unknown.length) notes.push(`Nicht im Wörterbuch (funktioniert trotzdem): ${unknown.join(", ")}.`);
  return back(c, path, { ok: `${toAdd.length} ${toAdd.length === 1 ? "Wort" : "Wörter"} hinzugefügt. ${notes.join(" ")}`.trim() });
});

admin.post("/lists/:listId/shuffle", async (c) => {
  const list = await loadList(c);
  if (!list) return c.notFound();
  const { results } = await c.env.DB.prepare("SELECT id FROM word_list_items WHERE list_id = ?").bind(list.id).all<{ id: string }>();
  await batchChunks(c.env.DB, [
    ...shuffle(results).map((r, i) => c.env.DB.prepare("UPDATE word_list_items SET position = ? WHERE id = ?").bind(i + 1, r.id)),
    touchList(c.env.DB, list.id),
  ]);
  return back(c, `/admin/lists/${list.id}`, { ok: "Liste neu gemischt." });
});

admin.post("/lists/:listId/items/:itemId/move", async (c) => {
  const list = await loadList(c);
  if (!list) return c.notFound();
  const path = `/admin/lists/${list.id}`;
  const body = await c.req.parseBody();
  const dir = str(body.dir);
  const to = Number(str(body.to));
  const { results } = await c.env.DB.prepare("SELECT id FROM word_list_items WHERE list_id = ? ORDER BY position")
    .bind(list.id).all<{ id: string }>();
  const order = results.map((r) => r.id);
  const idx = order.indexOf(c.req.param("itemId"));
  if (idx === -1) return back(c, path, { err: "Wort nicht gefunden." });
  const [moved] = order.splice(idx, 1);
  let target: number;
  // Eine eingetippte Zielnummer hat Vorrang (Enter im Feld löst sonst den ersten Knopf aus)
  if (Number.isInteger(to) && to >= 1) target = Math.min(order.length, to - 1);
  else if (dir === "top") target = 0;
  else if (dir === "up") target = Math.max(0, idx - 1);
  else if (dir === "down") target = Math.min(order.length, idx + 1);
  else return back(c, path);
  order.splice(target, 0, moved);
  // Nur die Zeilen zwischen alter und neuer Stelle neu nummerieren
  const lo = Math.min(idx, target), hi = Math.max(idx, target);
  await batchChunks(c.env.DB, order.slice(lo, hi + 1).map((id, k) =>
    c.env.DB.prepare("UPDATE word_list_items SET position = ? WHERE id = ?").bind(lo + k + 1, id)));
  return back(c, path);
});

admin.post("/lists/:listId/items/:itemId/delete", async (c) => {
  const list = await loadList(c);
  if (!list) return c.notFound();
  await c.env.DB.prepare("DELETE FROM word_list_items WHERE id = ? AND list_id = ?").bind(c.req.param("itemId"), list.id).run();
  // Positionen lückenlos halten (das Verschieben nummeriert nur Ausschnitte neu)
  const { results } = await c.env.DB.prepare("SELECT id FROM word_list_items WHERE list_id = ? ORDER BY position")
    .bind(list.id).all<{ id: string }>();
  await batchChunks(c.env.DB, [
    ...results.map((r, i) => c.env.DB.prepare("UPDATE word_list_items SET position = ? WHERE id = ?").bind(i + 1, r.id)),
    touchList(c.env.DB, list.id),
  ]);
  return back(c, `/admin/lists/${list.id}`, { ok: "Wort entfernt." });
});

admin.post("/lists/:listId/settings", async (c) => {
  const list = await loadList(c);
  if (!list) return c.notFound();
  const body = await c.req.parseBody();
  const name = str(body.name);
  const language = str(body.language) as ListLanguage;
  if (!name || !LIST_LANGUAGES[language]) return back(c, `/admin/lists/${list.id}`, { err: "Name oder Sprache ungültig." });
  await c.env.DB.prepare("UPDATE word_lists SET name = ?, language = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(name, language, list.id).run();
  return back(c, `/admin/lists/${list.id}`, { ok: "Gespeichert." });
});

admin.post("/lists/:listId/delete", async (c) => {
  const list = await loadList(c);
  if (!list) return c.notFound();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE puzzles SET word_list_id = NULL WHERE word_list_id = ?").bind(list.id),
    c.env.DB.prepare("DELETE FROM word_list_items WHERE list_id = ?").bind(list.id),
    c.env.DB.prepare("DELETE FROM word_lists WHERE id = ?").bind(list.id),
  ]);
  return back(c, "/admin/lists", { ok: `«${list.name}» gelöscht.` });
});

// ─── Nickname-Listen ────────────────────────────────────────────

admin.get("/nicknames", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT n.*, (SELECT group_concat(p.name, ', ') FROM puzzles p WHERE p.nickname_list_id = n.id) AS used_by
     FROM nickname_lists n ORDER BY n.name`,
  ).all<NicknameListRow & { used_by: string | null }>();
  return c.html(
    <Layout title="Nicknames" adminEmail={c.get("adminEmail")}>
      <p><a href="/admin">← Alle Rätsel</a></p>
      <h1>Nickname-Listen</h1>
      <p class="lead">
        Für die Rangliste bekommt jede Person automatisch einen Namen aus Begriff + Tier, z.B. «Limmat-Luchs».
        Der Name ist fix aus der ID berechnet und bleibt immer gleich. Welche Liste gilt, stellst du pro Rätsel im Tab «Allgemeine Einstellungen» ein.
      </p>
      <Flash {...flashFrom(c)} />
      <div class="card">
        {results.length === 0 ? <p>Noch keine Listen.</p> : (
          <table>
            <thead><tr><th>Name</th><th>Begriffe</th><th>Tiere</th><th>Genutzt von</th></tr></thead>
            <tbody>
              {results.map((l) => (
                <tr>
                  <td><a href={`/admin/nicknames/${l.id}`}><strong>{l.name}</strong></a></td>
                  <td>{splitLines(l.prefixes).length}</td>
                  <td>{splitLines(l.animals).length}</td>
                  <td>{l.used_by ?? <span class="hint">–</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <form class="card" method="post" action="/admin/nicknames">
        <h2 style="margin-top: 0">Neue Liste</h2>
        <label>Name</label><input type="text" name="name" required />
        <div class="actions"><button type="submit">Anlegen</button></div>
      </form>
    </Layout>,
  );
});

admin.post("/nicknames", async (c) => {
  const name = str((await c.req.parseBody()).name);
  if (!name) return back(c, "/admin/nicknames", { err: "Name fehlt." });
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO nickname_lists (id, name, prefixes, animals) VALUES (?, ?, '', '')").bind(id, name).run();
  return back(c, `/admin/nicknames/${id}`, { ok: "Liste angelegt. Jetzt Begriffe und Tiere eintragen." });
});

async function loadNickList(c: Ctx) {
  return c.env.DB.prepare("SELECT * FROM nickname_lists WHERE id = ?").bind(c.req.param("nickId")).first<NicknameListRow>();
}

admin.get("/nicknames/:nickId", async (c) => {
  const list = await loadNickList(c);
  if (!list) return c.notFound();
  const prefixes = splitLines(list.prefixes);
  const animals = splitLines(list.animals);
  const samples = Array.from({ length: 24 }, (_, i) => nicknameFor(`beispiel-${i}-${list.id}`, prefixes, animals));
  const base = `/admin/nicknames/${list.id}`;
  return c.html(
    <Layout title={list.name} adminEmail={c.get("adminEmail")}>
      <p><a href="/admin/nicknames">← Alle Nickname-Listen</a></p>
      <h1>{list.name}</h1>
      <p class="lead">{prefixes.length} Begriffe × {animals.length} Tiere. Wenn möglich mit gleichem Anfangsbuchstaben («Badi-Biber»).</p>
      <Flash {...flashFrom(c)} />
      <div class="card">
        <h2 style="margin-top: 0">Beispiele</h2>
        <p>{samples.map((n, i) => <>{i ? " · " : ""}<strong>{n}</strong></>)}</p>
      </div>
      <form class="card" method="post" action={base}>
        <label>Name</label><input type="text" name="name" value={list.name} required />
        <div class="row">
          <div>
            <label>Begriffe <span class="hint">einer pro Zeile: Orte, Essen, …</span></label>
            <textarea name="prefixes" style="min-height: 360px">{prefixes.join("\n")}</textarea>
          </div>
          <div>
            <label>Tiere <span class="hint">eines pro Zeile, keine Schimpfwort-Tiere</span></label>
            <textarea name="animals" style="min-height: 360px">{animals.join("\n")}</textarea>
          </div>
        </div>
        <p class="hint">Achtung: Änderungen verteilen die Namen neu. Wer heute «Limmat-Luchs» heisst, kann danach anders heissen.</p>
        <div class="actions"><button type="submit">Speichern</button></div>
      </form>
      <div class="card danger-zone">
        <h2 style="margin-top: 0">Liste löschen</h2>
        <p class="hint">Rätsel, die sie nutzen, zeigen danach neutrale Namen («Rätselfan 1234»).</p>
        <ConfirmButton action={`${base}/delete`} label="Liste löschen" confirm={`«${list.name}» löschen?`} class="danger" />
      </div>
    </Layout>,
  );
});

admin.post("/nicknames/:nickId", async (c) => {
  const list = await loadNickList(c);
  if (!list) return c.notFound();
  const body = await c.req.parseBody();
  const name = str(body.name);
  const prefixes = splitLines(str(body.prefixes)).map((w) => w.slice(0, 40));
  const animals = splitLines(str(body.animals)).map((w) => w.slice(0, 40));
  if (!name) return back(c, `/admin/nicknames/${list.id}`, { err: "Name fehlt." });
  await c.env.DB.prepare("UPDATE nickname_lists SET name = ?, prefixes = ?, animals = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(name, prefixes.join("\n"), animals.join("\n"), list.id).run();
  return back(c, `/admin/nicknames/${list.id}`, { ok: "Gespeichert." });
});

admin.post("/nicknames/:nickId/delete", async (c) => {
  const list = await loadNickList(c);
  if (!list) return c.notFound();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE puzzles SET nickname_list_id = NULL WHERE nickname_list_id = ?").bind(list.id),
    c.env.DB.prepare("DELETE FROM nickname_lists WHERE id = ?").bind(list.id),
  ]);
  return back(c, "/admin/nicknames", { ok: `«${list.name}» gelöscht.` });
});

// ─── Tab: Statistik ─────────────────────────────────────────────

interface DayStats {
  date: string;
  plays: number;
  finished: number;
  won: number;
  avg_attempts: number | null;
  avg_time: number | null;
  member: number;
  nonmember: number;
  former: number;
  anon: number;
}

// ─── Tab: Spieler:innen ─────────────────────────────────────────

const PLAYER_SEGMENTS: [string, string][] = [
  ["newsletter", "Mit Newsletter-ID"], ["member", "Member"], ["nonmember", "Nicht-Member"],
  ["former", "Ehemalige"], ["anon", "Anonym"], ["all", "Alle"],
];
const PLAYER_SORTS: [string, string][] = [
  ["played", "Meiste Spiele"], ["winrate", "Beste Gewinnquote"], ["attempts", "Wenigste Versuche"],
  ["time", "Schnellste Zeit"], ["last", "Zuletzt gespielt"],
];
const SEGMENT_LABEL: Record<string, string> = { member: "Member", nonmember: "Nicht-Member", former: "Ehemalig", anon: "Anonym" };

interface PlayerStats {
  uid: string; segment: string | null; played: number; finished: number; won: number;
  avg_attempts: number | null; avg_time: number | null; first: string; last: string; archive: number;
}

async function loadPlayerStats(c: Ctx, puzzle: PuzzleRow) {
  const segment = PLAYER_SEGMENTS.some(([id]) => id === c.req.query("segment")) ? c.req.query("segment")! : "newsletter";
  const sort = PLAYER_SORTS.some(([id]) => id === c.req.query("sort")) ? c.req.query("sort")! : "played";
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  const db = c.env.DB;
  const segFilter =
    segment === "all" ? "" : segment === "newsletter" ? "AND COALESCE(pl.segment, p.segment) != 'anon'" : "AND COALESCE(pl.segment, p.segment) = ?";
  const { results } = await db.prepare(
    `SELECT p.uid, COALESCE(pl.segment, MAX(p.segment)) AS segment, COUNT(*) AS played,
       SUM(p.won IS NOT NULL) AS finished, SUM(p.won = 1) AS won,
       ROUND(AVG(CASE WHEN p.won = 1 THEN p.attempts END), 2) AS avg_attempts,
       ROUND(AVG(CASE WHEN p.won = 1 THEN p.time_seconds END)) AS avg_time,
       MIN(p.date) AS first, MAX(p.date) AS last, SUM(p.archive = 1) AS archive
     FROM plays p LEFT JOIN players pl ON pl.uid = p.uid
     WHERE p.puzzle_id = ? ${segFilter}
     GROUP BY p.uid`,
  ).bind(puzzle.id, ...(segFilter.includes("?") ? [segment] : [])).all<PlayerStats>();

  const list = puzzle.nickname_list_id
    ? await db.prepare("SELECT prefixes, animals FROM nickname_lists WHERE id = ?").bind(puzzle.nickname_list_id)
        .first<{ prefixes: string; animals: string }>()
    : null;
  const prefixes = splitLines(list?.prefixes ?? "");
  const animals = splitLines(list?.animals ?? "");
  let rows = results.map((r) => ({ ...r, name: nicknameFor(r.uid, prefixes, animals) }));
  if (q) rows = rows.filter((r) => r.uid.toLowerCase().includes(q) || r.name.toLowerCase().includes(q));

  const rate = (r: PlayerStats) => (r.finished ? r.won / r.finished : -1);
  const last = (v: number | null) => (v === null ? Infinity : v);
  const sorters: Record<string, (a: PlayerStats, b: PlayerStats) => number> = {
    played: (a, b) => b.played - a.played || rate(b) - rate(a),
    winrate: (a, b) => rate(b) - rate(a) || b.played - a.played,
    attempts: (a, b) => last(a.avg_attempts) - last(b.avg_attempts) || b.played - a.played,
    time: (a, b) => last(a.avg_time) - last(b.avg_time) || b.played - a.played,
    last: (a, b) => b.last.localeCompare(a.last) || b.played - a.played,
  };
  rows.sort(sorters[sort]);
  return { rows, segment, sort, q };
}

const fmtTime = (s: number | null) => (s === null ? "–" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);

admin.get("/p/:id/players", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const { rows, segment, sort, q } = await loadPlayerStats(c, puzzle);
  const shown = rows.slice(0, 300);
  const qs = new URLSearchParams({ segment, sort, ...(q ? { q } : {}) }).toString();
  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="players" />
      <form class="card" method="get" action={`/admin/p/${puzzle.id}/players`}>
        <div class="row">
          <div>
            <label>Gruppe</label>
            <select name="segment" onchange="this.form.submit()">
              {PLAYER_SEGMENTS.map(([id, label]) => <option value={id} selected={id === segment}>{label}</option>)}
            </select>
          </div>
          <div>
            <label>Sortierung</label>
            <select name="sort" onchange="this.form.submit()">
              {PLAYER_SORTS.map(([id, label]) => <option value={id} selected={id === sort}>{label}</option>)}
            </select>
          </div>
          <div>
            <label>Suche <span class="hint">ID oder Nickname</span></label>
            <input type="text" name="q" value={q} placeholder="z.B. Limmat-Luchs" />
          </div>
        </div>
        <p class="hint" style="margin-bottom: 0">
          {rows.length} Personen{rows.length > shown.length ? `, die ersten ${shown.length} angezeigt` : ""}.
          Versuche und Zeit sind Durchschnitte der gewonnenen Spiele. «Gewinnquote» zählt nur beendete Spiele.{" "}
          <a href={`/admin/p/${puzzle.id}/players.csv?${qs}`}>Als CSV herunterladen</a>
        </p>
      </form>
      <div class="card">
        {shown.length === 0 ? <p>Keine Spieler:innen gefunden.</p> : (
          <div style="overflow-x: auto">
            <table>
              <thead>
                <tr><th>#</th><th>Nickname</th><th>ID</th><th>Gruppe</th><th>Spiele</th><th>Gewonnen</th>
                  <th>Quote</th><th>Ø Versuche</th><th>Ø Zeit</th><th>Archiv</th><th>Erstes</th><th>Letztes</th></tr>
              </thead>
              <tbody>
                {shown.map((r, i) => (
                  <tr>
                    <td>{i + 1}</td>
                    <td style="white-space: nowrap"><strong>{r.name}</strong></td>
                    <td class="mono" style="font-size: 12px">{r.uid}</td>
                    <td>{SEGMENT_LABEL[r.segment ?? ""] ?? r.segment}</td>
                    <td>{r.played}</td>
                    <td>{r.won}</td>
                    <td>{r.finished ? `${Math.round((r.won / r.finished) * 100)}%` : "–"}</td>
                    <td>{r.avg_attempts ?? "–"}</td>
                    <td>{fmtTime(r.avg_time)}</td>
                    <td>{r.archive || ""}</td>
                    <td style="white-space: nowrap">{formatDateCH(r.first)}</td>
                    <td style="white-space: nowrap">{formatDateCH(r.last)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Layout>,
  );
});

admin.get("/p/:id/players.csv", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const { rows } = await loadPlayerStats(c, puzzle);
  const cell = (v: unknown) => {
    const t = v === null || v === undefined ? "" : String(v);
    return /[";\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = [
    ["Nickname", "ID", "Gruppe", "Spiele", "Beendet", "Gewonnen", "Quote %", "Ø Versuche", "Ø Zeit (s)", "Archiv", "Erstes", "Letztes"].join(";"),
    ...rows.map((r) => [
      r.name, r.uid, SEGMENT_LABEL[r.segment ?? ""] ?? r.segment, r.played, r.finished, r.won,
      r.finished ? Math.round((r.won / r.finished) * 100) : "", r.avg_attempts ?? "", r.avg_time ?? "", r.archive, r.first, r.last,
    ].map(cell).join(";")),
  ];
  return new Response("\uFEFF" + lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${puzzle.slug}-spielerinnen.csv"`,
    },
  });
});

admin.get("/p/:id/stats", async (c) => {
  const puzzle = await loadPuzzle(c);
  if (!puzzle) return c.notFound();
  const days = [7, 30, 90].includes(Number(c.req.query("days"))) ? Number(c.req.query("days")) : 30;
  const since = addDays(todayZurich(), -(days - 1));
  const db = c.env.DB;

  const [dayRes, playersRes, teaserRes, teaserConvRes] = await db.batch([
    db.prepare(
      `SELECT date, COUNT(*) AS plays,
         SUM(won IS NOT NULL) AS finished, SUM(won = 1) AS won,
         ROUND(AVG(CASE WHEN won = 1 THEN attempts END), 2) AS avg_attempts,
         ROUND(AVG(CASE WHEN won = 1 THEN time_seconds END)) AS avg_time,
         SUM(segment = 'member') AS member, SUM(segment = 'nonmember') AS nonmember,
         SUM(segment = 'former') AS former, SUM(segment = 'anon') AS anon
       FROM plays WHERE puzzle_id = ? AND date >= ? AND archive = 0 GROUP BY date ORDER BY date DESC`,
    ).bind(puzzle.id, since),
    db.prepare(
      `SELECT segment, COUNT(DISTINCT uid) AS n FROM plays WHERE puzzle_id = ? AND date >= ? GROUP BY segment`,
    ).bind(puzzle.id, since),
    db.prepare(
      `SELECT kind, SUM(action = 'view') AS views, SUM(action = 'click') AS clicks,
         COUNT(DISTINCT CASE WHEN action = 'view' THEN uid END) AS people
       FROM teaser_events WHERE puzzle_id = ? AND date >= ? GROUP BY kind`,
    ).bind(puzzle.id, since),
    db.prepare(
      `SELECT COUNT(*) AS seen, SUM(p.converted_at IS NOT NULL AND p.converted_at > t.first_seen) AS converted
       FROM (SELECT uid, MIN(date) AS first_seen FROM teaser_events WHERE puzzle_id = ? AND action = 'view' GROUP BY uid) t
       JOIN players p ON p.uid = t.uid`,
    ).bind(puzzle.id),
  ]);
  const teasers = new Map((teaserRes.results as { kind: string; views: number; clicks: number; people: number }[]).map((r) => [r.kind, r]));
  const teaserConv = (teaserConvRes.results[0] ?? { seen: 0, converted: 0 }) as { seen: number; converted: number | null };
  const archivePlays = await db.prepare(
    `SELECT COUNT(*) AS n, SUM(access = 'trial') AS free FROM plays WHERE puzzle_id = ? AND date >= ? AND archive = 1`,
  ).bind(puzzle.id, since).first<{ n: number; free: number | null }>();
  const randomPlays = await db.prepare(
    "SELECT COUNT(*) AS n, COUNT(DISTINCT uid) AS people FROM random_plays WHERE puzzle_id = ? AND date >= ? AND attempts > 0",
  ).bind(puzzle.id, since).first<{ n: number; people: number }>();
  const rows = dayRes.results as DayStats[];
  const players = Object.fromEntries((playersRes.results as { segment: string; n: number }[]).map((r) => [r.segment, r.n]));

  const total = rows.reduce((a, r) => ({
    plays: a.plays + r.plays, finished: a.finished + r.finished, won: a.won + r.won,
  }), { plays: 0, finished: 0, won: 0 });
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "–");
  const base = `/admin/p/${puzzle.id}/stats`;

  return c.html(
    <Layout title={puzzle.name} adminEmail={c.get("adminEmail")}>
      <PuzzleHeader puzzle={puzzle} tab="stats" />
      <nav class="subtabs">
        {[7, 30, 90].map((d) => <a href={`${base}?days=${d}`} class={d === days ? "active" : ""}>{d} Tage</a>)}
      </nav>

      <div class="card">
        <div class="stats">
          <div><strong>{total.plays}</strong><span>Spiele</span></div>
          <div><strong>{pct(total.won, total.finished)}</strong><span>Gewinnrate</span></div>
          <div><strong>{players.member ?? 0}</strong><span>Member</span></div>
          <div><strong>{players.nonmember ?? 0}</strong><span>Nicht-Member</span></div>
          <div><strong>{players.former ?? 0}</strong><span>Ehemalige</span></div>
          <div><strong>{players.anon ?? 0}</strong><span>ohne Newsletter-Link</span></div>
        </div>
        <p class="hint" style="margin-bottom: 0">Personen = verschiedene Spieler:innen im Zeitraum.</p>
      </div>

      <div class="card">
        <h2 style="margin-top: 0">Member-Teaser</h2>
        <div style="overflow-x: auto">
          <table>
            <thead><tr><th>Teaser</th><th>Personen gesehen</th><th>Klicks</th><th>Klickrate</th></tr></thead>
            <tbody>
              {([["rank", "Rang (verschwommen)"], ["leaderboard", "Rangliste (verschwommen)"], ["stats", "Statistik (verschwommen)"],
                ["archive", "Archiv (gesperrt)"], ["cta", "Member-Kasten / Button"]] as const).map(([kind, label]) => {
                const t = teasers.get(kind);
                return (
                  <tr>
                    <td>{label}</td><td>{t?.people ?? 0}</td><td>{t?.clicks ?? 0}</td>
                    <td>{pct(t?.clicks ?? 0, t?.views ?? 0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div class="stats" style="margin-top: 14px">
          <div><strong>{teaserConv.converted ?? 0} / {teaserConv.seen}</strong><span>nach einem Teaser Member geworden (gesamt)</span></div>
          <div><strong>{archivePlays?.n ?? 0}</strong><span>Archiv-Spiele</span></div>
          <div><strong>{randomPlays?.n ?? 0}</strong><span>Zufallswörter, von {randomPlays?.people ?? 0} {randomPlays?.people === 1 ? "Person" : "Personen"}</span></div>
          <div><strong>{archivePlays?.free ?? 0}</strong><span>davon Gratis-Proben</span></div>
        </div>
        <p class="hint" style="margin-bottom: 0">
          Gesehen und geklickt wird pro Person, Tag und Teaser einmal gezählt. Klicks auf Gesperrtes springen zum Member-Kasten;
          «Member-Kasten / Button» zählt Klicks auf den Membership-Button.
        </p>
      </div>

      <div class="card">
        <h2 style="margin-top: 0">Pro Tag</h2>
        {rows.length === 0 ? <p>Noch keine Spiele im Zeitraum.</p> : (
          <div style="overflow-x: auto">
            <table>
              <thead>
                <tr><th>Tag</th><th>Spiele</th><th>Gewinnrate</th><th>Ø Versuche</th><th>Ø Zeit</th>
                  <th>Member</th><th>Nicht-M.</th><th>Ehem.</th><th>Anonym</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  return (
                    <tr>
                      <td style="white-space: nowrap">{formatDateCH(r.date)}</td>
                      <td>{r.plays}</td>
                      <td>{pct(r.won, r.finished)}</td>
                      <td>{r.avg_attempts ?? "–"}</td>
                      <td>{r.avg_time !== null ? `${Math.floor(r.avg_time / 60)}:${String(r.avg_time % 60).padStart(2, "0")}` : "–"}</td>
                      <td>{r.member}</td><td>{r.nonmember}</td><td>{r.former}</td><td>{r.anon}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Layout>,
  );
});
