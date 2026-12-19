import type { Child, FC } from "hono/jsx";
import type { PuzzleRow } from "../lib/types";

const CSS = `
:root {
  --bg: #f6f5f1; --surface: #ffffff; --ink: #1a1a1b; --muted: #6b6656; --line: #e2dfd4;
  --accent: #1d4ed8; --accent-ink: #ffffff; --ok-bg: #e7f6ec; --ok: #1f7a43;
  --err-bg: #fdecea; --err: #b3261e; --warn-bg: #fff6e0; --warn: #8a5a00;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink);
  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
a { color: var(--accent); }
header.top { background: var(--surface); border-bottom: 1px solid var(--line); }
header.top .inner { max-width: 1040px; margin: 0 auto; padding: 12px 16px; display: flex; gap: 16px; align-items: center; }
header.top .brand { font-weight: 700; text-decoration: none; color: var(--ink); }
header.top .user { margin-left: auto; color: var(--muted); font-size: 13px; }
main { max-width: 1040px; margin: 0 auto; padding: 24px 16px 64px; }
h1 { font-size: 24px; margin: 0 0 4px; }
h2 { font-size: 18px; margin: 28px 0 8px; }
h3 { font-size: 15px; margin: 20px 0 6px; }
p.lead { color: var(--muted); margin: 0 0 20px; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 18px; margin-bottom: 16px; }
.tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--line); margin: 16px 0 20px; flex-wrap: wrap; }
.tabs a { padding: 8px 14px; text-decoration: none; color: var(--muted); border-bottom: 2px solid transparent; margin-bottom: -1px; }
.tabs a.active { color: var(--ink); border-color: var(--ink); font-weight: 600; }
.tabs .tabs-sep { flex: 1; }
.tabs a.setting { font-size: 14px; }
.tabs a.setting::before { content: "⚙ "; opacity: .6; }
.subtabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 16px; }
.subtabs a { padding: 5px 12px; border-radius: 999px; border: 1px solid var(--line); text-decoration: none; color: var(--ink); background: var(--surface); font-size: 14px; }
.subtabs a.active { background: var(--ink); color: #fff; border-color: var(--ink); }
label { display: block; font-weight: 600; font-size: 14px; margin: 14px 0 4px; }
label .hint, .hint { font-weight: 400; color: var(--muted); font-size: 13px; }
input[type=text], input[type=url], input[type=number], input[type=date], select, textarea {
  width: 100%; padding: 8px 10px; border: 1px solid #cfcbbf; border-radius: 6px; font: inherit; background: #fff; }
textarea { min-height: 80px; resize: vertical; }
input[type=number] { max-width: 140px; }
.row { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0 16px; }
.inline { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.check { display: inline-flex; gap: 6px; align-items: center; font-weight: 400; margin: 4px 14px 4px 0; }
button, .btn { display: inline-block; padding: 8px 14px; border-radius: 6px; border: 1px solid var(--ink);
  background: var(--ink); color: #fff; font: inherit; font-weight: 600; cursor: pointer; text-decoration: none; }
button.secondary, .btn.secondary { background: #fff; color: var(--ink); border-color: #cfcbbf; }
button.small { padding: 3px 9px; font-size: 13px; font-weight: 500; }
button.danger { background: #fff; color: var(--err); border-color: #e7b4ae; }
.actions { margin-top: 18px; display: flex; gap: 8px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--line); vertical-align: middle; }
th { font-size: 13px; color: var(--muted); font-weight: 600; }
td.num { color: var(--muted); width: 40px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .06em; }
.badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #eceae3; color: var(--muted); }
.badge.on { background: var(--ok-bg); color: var(--ok); }
.badge.warn { background: var(--warn-bg); color: var(--warn); }
.flash { padding: 10px 14px; border-radius: 8px; margin-bottom: 16px; }
.flash.ok { background: var(--ok-bg); color: var(--ok); }
.flash.err { background: var(--err-bg); color: var(--err); }
.flash.warn { background: var(--warn-bg); color: var(--warn); }
.msg { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; background: #fff; display: flex; gap: 12px; }
.msg.inactive { opacity: .5; }
.msg .body { flex: 1; min-width: 0; }
.msg .meta { font-size: 13px; color: var(--muted); margin-top: 4px; word-break: break-all; }
.msg form { display: inline; }
details > summary { cursor: pointer; color: var(--accent); font-weight: 600; margin: 6px 0; }
.snippet { display: flex; gap: 8px; }
.snippet input { font-family: ui-monospace, Menlo, monospace; font-size: 13px; }
.logo-preview { max-height: 64px; max-width: 220px; display: block; margin: 6px 0; background: #fff; border: 1px solid var(--line); border-radius: 6px; padding: 6px; }
.stats { display: flex; gap: 24px; flex-wrap: wrap; }
.stats div strong { display: block; font-size: 22px; }
.stats div span { color: var(--muted); font-size: 13px; }
.danger-zone { border-color: #e7b4ae; }
.inline-edit { display: flex; flex-direction: column; gap: 6px; }
.inline-edit input, .inline-edit textarea { border-color: transparent; background: #faf9f6; padding: 6px 8px; min-height: 0; }
.inline-edit input:hover, .inline-edit textarea:hover { border-color: #e2dfd4; }
.inline-edit input:focus, .inline-edit textarea:focus { border-color: var(--accent); background: #fff; outline: none; }
.inline-edit .ie-title { font-weight: 600; }
.inline-edit .ie-row { display: grid; grid-template-columns: 1fr 2fr; gap: 6px; }
.inline-edit .ie-row input { font-size: 13px; }
.inline-edit .ie-date { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--muted); }
.inline-edit .ie-date label { margin: 0; font-size: 13px; }
.inline-edit .ie-date input, .inline-edit .ie-date select { width: auto; font-size: 13px; padding: 3px 6px; }
h3.msg-group { font-size: 14px; margin: 14px 0 6px; }
.ie-status { font-size: 12px; color: var(--muted); min-height: 1em; }
.ie-status.ok { color: var(--ok); }
.ie-status.err { color: var(--err); }
/* Wochentage in der Warteschlange */
tr.week-start td { border-top: 2px solid var(--ink); }
td.wday { white-space: nowrap; }
.wd-pill { display: inline-block; min-width: 86px; padding: 2px 8px; border-radius: 6px; font-size: 13px; font-weight: 600; text-align: center; }
tr.wd1 .wd-pill { background: #e3eefc; color: #1d4f91; }
tr.wd2 .wd-pill { background: #e5f5e8; color: #1f6b34; }
tr.wd3 .wd-pill { background: #fff1d6; color: #8a5a00; }
tr.wd4 .wd-pill { background: #f6e3f3; color: #84306f; }
tr.wd5 .wd-pill { background: #fde4e1; color: #9b2c1f; }
tr.wd6 .wd-pill, tr.wd7 .wd-pill { background: #eee; color: #555; }
td.wdate { color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
td.wdate .kw { margin-left: 8px; font-size: 11px; font-weight: 700; color: var(--ink); background: var(--line); border-radius: 4px; padding: 1px 5px; }
td.camp { white-space: nowrap; font-size: 13px; }
tr.camp-row > td { background: #fffaf0; padding: 12px 16px 16px; border-top: none; }
.camp-form.camp-inline .row { gap: 12px; }
.camp-groups { align-items: start; }
fieldset.camp-group { border: 1px solid var(--line); border-radius: 10px; padding: 4px 14px 14px; margin: 0; background: #fff; }
fieldset.camp-group legend { font-weight: 700; padding: 0 6px; }
.camp-form.camp-inline textarea { min-height: 0; }
.camp-form .actions { align-items: center; }
a.camp-add { color: var(--muted); text-decoration: none; opacity: .55; }
tr:hover a.camp-add, a.camp-add:focus { opacity: 1; text-decoration: underline; }
a.act-pill { display: inline-block; padding: 1px 8px; border-radius: 999px; background: #ffe9c7; color: #6b3d00; font-size: 12px; font-weight: 600; text-decoration: none; white-space: nowrap; }
a.act-pill:hover { background: #ffd89a; }
.act-row { display: flex; flex-wrap: wrap; gap: 10px 16px; justify-content: space-between; align-items: center; padding: 12px 0; border-top: 1px solid var(--line, #e5e2da); }
.act-main { display: grid; gap: 4px; min-width: 240px; flex: 1; }
.act-buttons { gap: 6px; }
a.camp-on { display: inline-block; padding: 2px 8px; border-radius: 6px; background: #fff1d6; color: #6b4600; text-decoration: none; font-weight: 600; max-width: 220px; overflow: hidden; text-overflow: ellipsis; vertical-align: middle; }
td.grip { width: 22px; cursor: grab; color: #b3ae9f; font-size: 18px; user-select: none; touch-action: none; }
tr.dragging { opacity: .45; background: #f0eee6; }
table.sortable.busy { opacity: .6; pointer-events: none; }
@media (max-width: 600px) { .msg { flex-direction: column; } }
`;

const SORT_JS = `
// Kampagne eines Tages in der Wörterliste aufklappen und ohne Neuladen speichern.
(function () {
  document.addEventListener("click", function (e) {
    var a = e.target.closest("a.camp-toggle"); if (!a) return;
    var tr = a.closest("tr"); if (!tr) return; // ausserhalb einer Tabelle: normale Seite öffnen
    e.preventDefault();
    var open = tr.nextElementSibling && tr.nextElementSibling.classList.contains("camp-row") ? tr.nextElementSibling : null;
    if (open) { open.remove(); return; }
    var row = document.createElement("tr"); row.className = "camp-row";
    var td = document.createElement("td"); td.colSpan = tr.children.length; td.textContent = "Lädt …";
    row.appendChild(td); tr.after(row);
    fetch(a.href + "&partial=1").then(function (r) { return r.text(); }).then(function (html) {
      td.innerHTML = html;
      var f = td.querySelector("form"), status = f.querySelector(".ie-status");
      f.querySelector(".camp-close").addEventListener("click", function () { row.remove(); });
      var first = f.querySelector("textarea"); if (first) first.focus();
      f.addEventListener("submit", function (ev) {
        ev.preventDefault();
        status.className = "ie-status"; status.textContent = "Speichert …";
        fetch(f.action, { method: "POST", headers: { "X-Inline": "1" }, body: new URLSearchParams(new FormData(f)) })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!j.ok) throw new Error(j.error || "Fehler");
            status.className = "ie-status ok"; status.textContent = "Gespeichert ✓";
            if (j.active) {
              a.className = "camp-on camp-toggle";
              a.textContent = "📣 " + (j.buttonText ? "«" + j.buttonText + "»" : j.text.slice(0, 28) + (j.text.length > 28 ? "…" : ""));
            } else { a.className = "camp-add camp-toggle"; a.textContent = "＋ CTA"; }
          })
          .catch(function (err) { status.className = "ie-status err"; status.textContent = "Nicht gespeichert: " + err.message; });
      });
    });
  });
})();

// Texte direkt im Feld bearbeiten: beim Verlassen eines geänderten Felds speichern, ohne Neuladen.
(function () {
  document.querySelectorAll("form.inline-edit").forEach(function (f) {
    var status = f.querySelector(".ie-status"), timer;
    f.querySelectorAll("textarea").forEach(function (t) {
      var fit = function () { t.style.height = "auto"; t.style.height = t.scrollHeight + 2 + "px"; };
      fit(); t.addEventListener("input", fit);
    });
    function save() {
      if (!f.checkValidity()) { f.reportValidity(); return; }
      status.className = "ie-status"; status.textContent = "Speichert …";
      fetch(f.action, { method: "POST", body: new URLSearchParams(new FormData(f)) })
        .then(function (r) {
          var u = new URL(r.url);
          if (!r.ok || u.searchParams.get("err")) throw new Error(u.searchParams.get("err") || "Fehler");
          status.className = "ie-status ok"; status.textContent = "Gespeichert ✓";
          clearTimeout(timer); timer = setTimeout(function () { status.textContent = ""; }, 2500);
        })
        .catch(function (e) { status.className = "ie-status err"; status.textContent = "Nicht gespeichert: " + e.message; });
    }
    f.addEventListener("change", function (e) {
      save();
      // Datum geändert: Seite neu laden, damit der Text in die richtige Gruppe rutscht
      if (e.target.name === "show_on" || e.target.name === "segment") setTimeout(function () { location.reload(); }, 700);
    });
    f.addEventListener("submit", function (e) { e.preventDefault(); save(); });
    f.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.target.blur(); }
    });
  });
})();

// Wörter per Drag & Drop am Griff verschieben (Maus und Touch). Speichert über das Verschiebe-Formular der Zeile.
(function () {
  var y = sessionStorage.getItem("adminScroll");
  if (y !== null) { sessionStorage.removeItem("adminScroll"); window.scrollTo(0, +y); }
  document.querySelectorAll("table.sortable tbody").forEach(function (tb) {
    var row = null;
    tb.addEventListener("pointerdown", function (e) {
      var g = e.target.closest("td.grip"); if (!g) return;
      row = g.parentElement; row.classList.add("dragging");
      tb.querySelectorAll("tr.camp-row").forEach(function (x) { x.remove(); });
      g.setPointerCapture(e.pointerId); e.preventDefault();
    });
    tb.addEventListener("pointermove", function (e) {
      if (!row) return;
      var over = document.elementFromPoint(e.clientX, e.clientY);
      var tr = over && over.closest("tr[data-pos]");
      if (tr && tr !== row && tr.parentElement === tb) {
        var r = tr.getBoundingClientRect();
        tb.insertBefore(row, e.clientY > r.top + r.height / 2 ? tr.nextSibling : tr);
      }
      if (e.clientY < 40) window.scrollBy(0, -12); else if (e.clientY > innerHeight - 40) window.scrollBy(0, 12);
    });
    function end() {
      if (!row) return;
      var r = row; row = null; r.classList.remove("dragging");
      var pos = Array.prototype.indexOf.call(tb.querySelectorAll("tr[data-pos]"), r) + 1;
      if (pos === +r.dataset.pos) return;
      var f = r.querySelector("form.move"), to = f && f.querySelector("[name=to]");
      if (!to) return location.reload();
      to.value = pos;
      sessionStorage.setItem("adminScroll", String(window.scrollY));
      tb.parentElement.classList.add("busy");
      f.submit();
    }
    tb.addEventListener("pointerup", end);
    tb.addEventListener("pointercancel", end);
  });
})();
`;

export const Layout: FC<{ title: string; adminEmail?: string; children?: Child }> = ({ title, adminEmail, children }) => (
  <html lang="de-CH">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex" />
      <title>{title} · Rätsel-Backend</title>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
    </head>
    <body>
      <header class="top">
        <div class="inner">
          <a class="brand" href="/admin">🧩 Rätsel-Backend</a>
          {adminEmail ? <span class="user">{adminEmail}</span> : null}
          {adminEmail === "Admin" ? (
            <form method="post" action="/admin/logout" style="margin: 0">
              <button class="small secondary" type="submit">Abmelden</button>
            </form>
          ) : null}
        </div>
      </header>
      <main>{children}</main>
      <script dangerouslySetInnerHTML={{ __html: SORT_JS }} />
    </body>
  </html>
);

export const Flash: FC<{ ok?: string; err?: string }> = ({ ok, err }) => (
  <>
    {ok ? <div class="flash ok">{ok}</div> : null}
    {err ? <div class="flash err">{err}</div> : null}
  </>
);

export type PuzzleTab = "general" | "access" | "texts" | "words" | "stats" | "actions";

export const PuzzleHeader: FC<{ puzzle: PuzzleRow; tab: PuzzleTab }> = ({ puzzle, tab }) => {
  // Vorne das Tagesgeschäft, hinten (rechts, dezenter) die Einstellungen, die sich selten ändern.
  const daily: [PuzzleTab, string][] = [
    ["words", "Wörter"],
    ["stats", "Statistik"],
    ["texts", "Texte & CTAs"],
    ["actions", "Aktionen"],
  ];
  const settings: [PuzzleTab, string][] = [
    ["access", "Zugang"],
    ["general", "Allgemeine Einstellungen"],
  ];
  return (
    <>
      <div class="inline">
        <h1>{puzzle.name}</h1>
        <span class={puzzle.active ? "badge on" : "badge"}>{puzzle.active ? "aktiv" : "inaktiv"}</span>
      </div>
      <p class="lead">
        {puzzle.active
          ? <a href={`/${puzzle.slug}`} target="_blank" rel="noopener">/{puzzle.slug}</a>
          : <a href={`/admin/p/${puzzle.id}/preview`} target="_blank" rel="noopener" title="Inaktiv: öffnet eine Vorschau, die nur du siehst">/{puzzle.slug} (Vorschau)</a>}
      </p>
      <nav class="tabs">
        {daily.map(([id, label]) => (
          <a href={`/admin/p/${puzzle.id}/${id}`} class={id === tab ? "active" : ""}>{label}</a>
        ))}
        <span class="tabs-sep" aria-hidden="true"></span>
        {settings.map(([id, label]) => (
          <a href={`/admin/p/${puzzle.id}/${id}`} class={id === tab ? "active setting" : "setting"}>{label}</a>
        ))}
      </nav>
    </>
  );
};

/** Formular-Button mit Bestätigungsdialog. */
export const ConfirmButton: FC<{ action: string; label: string; confirm: string; class?: string; fields?: Record<string, string> }> = (p) => (
  <form method="post" action={p.action} onsubmit={`return confirm(${JSON.stringify(p.confirm)})`}>
    {Object.entries(p.fields ?? {}).map(([k, v]) => <input type="hidden" name={k} value={v} />)}
    <button class={p.class ?? "small danger"} type="submit">{p.label}</button>
  </form>
);
