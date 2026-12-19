// Gutschein-Seite: /g/:id zeigt den persönlichen Gutschein einer Aktion.
// An der Theke wischt die Person vor dem Personal über «Einlösen». Danach erscheint ein
// animierter Bestätigungs-Bildschirm mit laufender Uhr (gegen Screenshots), und der Gutschein ist verbraucht.
import { Hono } from "hono";
import type { FC } from "hono/jsx";
import { formatDateCH, todayZurich } from "../lib/dates";
import type { ActionRow, Env, PuzzleRow, VoucherRow } from "../lib/types";

/** So lange nach dem Einlösen bleibt der animierte Bestätigungs-Bildschirm stehen. */
const CONFIRM_MINUTES = 15;

type Loaded = { v: VoucherRow; a: ActionRow; p: Pick<PuzzleRow, "slug" | "name" | "accent_color"> };

async function load(db: D1Database, id: string): Promise<Loaded | null> {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(id)) return null;
  const v = await db.prepare("SELECT * FROM action_vouchers WHERE id = ?").bind(id).first<VoucherRow>();
  if (!v) return null;
  const a = await db.prepare("SELECT * FROM puzzle_actions WHERE id = ?").bind(v.action_id).first<ActionRow>();
  const p = await db.prepare("SELECT slug, name, accent_color FROM puzzles WHERE id = ?").bind(v.puzzle_id)
    .first<Pick<PuzzleRow, "slug" | "name" | "accent_color">>();
  return a && p ? { v, a, p } : null;
}

function zurichTime(utc: string): string {
  const d = new Date(utc.replace(" ", "T") + "Z");
  return new Intl.DateTimeFormat("de-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit" }).format(d);
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font-family:"Space Grotesk",system-ui,sans-serif;background:#f6f4ef;color:#1a1a1b;min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:24px 16px}
.card{width:100%;max-width:400px;background:#fff;border-radius:20px;padding:24px 20px;box-shadow:0 8px 30px rgba(0,0,0,.08);text-align:center;border-top:8px solid var(--accent)}
.logo{height:72px;max-width:200px;object-fit:contain;mix-blend-mode:multiply;display:block;margin:0 auto 8px}
.action{font-weight:700;font-size:15px;color:#555;margin:0}
.prize{font-size:30px;font-weight:700;margin:14px 0 4px;line-height:1.15}
.where{margin:0 0 6px;color:#444}
.valid{display:inline-block;margin:8px 0 0;padding:4px 12px;border-radius:999px;background:color-mix(in srgb,var(--accent) 15%,#fff);font-weight:600;font-size:14px}
.code{font-family:ui-monospace,monospace;letter-spacing:.25em;font-size:20px;font-weight:700;margin:16px 0 0;color:#333}
.hint{font-size:13px;color:#666;margin:18px 0 0;line-height:1.4}
.swipe{position:relative;margin:22px 0 0;height:60px;border-radius:999px;background:color-mix(in srgb,var(--accent) 18%,#fff);overflow:hidden;user-select:none;touch-action:none}
.swipe-label{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-weight:700;color:#333;padding-left:50px}
.swipe-knob{position:absolute;top:4px;left:4px;width:52px;height:52px;border-radius:50%;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-size:24px;cursor:grab;box-shadow:0 2px 8px rgba(0,0,0,.2)}
.swipe-fill{position:absolute;top:0;left:0;bottom:0;width:0;background:color-mix(in srgb,var(--accent) 35%,#fff)}
.nojs-btn{margin-top:22px;width:100%;padding:16px;border:0;border-radius:14px;background:var(--accent);color:#fff;font:inherit;font-weight:700;font-size:17px}
.done{color:#777}
.done .prize{text-decoration:line-through;color:#999}
/* Bestätigung: bewegt sich und zeigt die laufende Uhr, damit kein Screenshot durchgeht */
.ok{position:relative;overflow:hidden;color:#fff;border-top:0;background:linear-gradient(135deg,var(--accent),#1a1a1b,var(--accent));background-size:300% 300%;animation:bg 4s ease infinite}
.ok .action,.ok .where{color:rgba(255,255,255,.85)}
.ok .logo{background:#fff;border-radius:12px;padding:6px;mix-blend-mode:normal}
.check{width:96px;height:96px;margin:10px auto 0;border-radius:50%;background:#fff;color:var(--accent);display:flex;align-items:center;justify-content:center;font-size:56px;font-weight:700;animation:pulse 1.2s ease-in-out infinite}
.clock{font-family:ui-monospace,monospace;font-size:44px;font-weight:700;margin:14px 0 0;letter-spacing:.04em}
.ok .code{color:#fff}
.ok .valid{background:rgba(255,255,255,.2)}
.sparkle{position:absolute;font-size:22px;animation:float 3s linear infinite;opacity:.8}
@keyframes bg{0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%}}
@keyframes pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.08)}}
@keyframes float{from{transform:translateY(40px) rotate(0)}to{transform:translateY(-420px) rotate(360deg)}}
.foot{margin-top:18px;font-size:12px;color:#888}
`;

const SWIPE_JS = `
(function(){
  var swipe=document.getElementById("swipe"); if(!swipe) return;
  var form=document.getElementById("redeemForm"); form.querySelector(".nojs-btn").style.display="none"; swipe.style.display="block";
  var knob=swipe.querySelector(".swipe-knob"), fill=swipe.querySelector(".swipe-fill"), start=null, max=0, done=false;
  function pos(x){ var v=Math.max(0,Math.min(max,x)); knob.style.left=(4+v)+"px"; fill.style.width=(v+30)+"px"; return v; }
  knob.addEventListener("pointerdown",function(e){ if(done) return; start=e.clientX; max=swipe.clientWidth-60; knob.setPointerCapture(e.pointerId); knob.style.transition="none"; });
  knob.addEventListener("pointermove",function(e){ if(start===null) return;
    // Maus ohne gedrückte Taste: Loslassen ging verloren -> zurück an den Anfang, nichts einlösen
    if(e.pointerType==="mouse" && e.buttons===0){ start=null; knob.style.transition="left .2s"; pos(0); return; }
    pos(e.clientX-start); });
  function end(e){ if(start===null) return; var v=pos(e.clientX-start); start=null;
    if(v>=max*0.9){ done=true; pos(max); swipe.querySelector(".swipe-label").textContent="Wird eingelöst…"; form.submit(); }
    else { knob.style.transition="left .2s"; pos(0); } }
  knob.addEventListener("pointerup",end); knob.addEventListener("pointercancel",end);
})();`;

const CLOCK_JS = `
(function(){
  var el=document.getElementById("clock"); if(!el) return;
  function t(){ var d=new Date(); el.textContent=[d.getHours(),d.getMinutes(),d.getSeconds()].map(function(n){return (n<10?"0":"")+n}).join(":"); }
  t(); setInterval(t,1000);
  var card=document.querySelector(".ok");
  for(var i=0;i<8;i++){ var s=document.createElement("span"); s.className="sparkle"; s.textContent=["✨","🥐","⭐"][i%3];
    s.style.left=(5+i*12)+"%"; s.style.bottom="-30px"; s.style.animationDelay=(i*0.4)+"s"; card.appendChild(s); }
  // Nach Ablauf der Bestätigungszeit auf die ruhige Ansicht wechseln
  setTimeout(function(){ location.reload(); }, ${CONFIRM_MINUTES} * 60000);
})();`;

const Page: FC<{ title: string; accent: string; children?: unknown }> = ({ title, accent, children }) => (
  <html lang="de">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex" />
      <title>{title}</title>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet" />
      <style dangerouslySetInnerHTML={{ __html: `:root{--accent:${accent}}` + CSS }} />
    </head>
    <body>{children}</body>
  </html>
);

export const vouchers = new Hono<{ Bindings: Env }>();

vouchers.get("/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const data = await load(c.env.DB, c.req.param("id"));
  if (!data) {
    return c.html(
      <Page title="Gutschein" accent="#888">
        <div class="card"><p class="prize">Diesen Gutschein gibt es nicht.</p></div>
      </Page>,
      404,
    );
  }
  const { v, a, p } = data;
  const accent = a.accent_color ?? p.accent_color ?? "#2f80ed";
  const today = todayZurich();
  const label = a.prize_label || "Gutschein";
  const logo = a.partner_logo_key
    ? <img class="logo" src={`/${p.slug}/partner/${a.id}?v=${encodeURIComponent(a.partner_logo_key)}`} alt={a.partner_name ?? ""} />
    : null;
  const head = <>
    {logo}
    <p class="action">{a.emoji ? `${a.emoji} ` : ""}{a.name}{a.partner_name && !logo ? ` · ${a.partner_name}` : ""}</p>
  </>;
  const dateText = formatDateCH(v.day);
  const redeemedMs = v.redeemed_at ? new Date(v.redeemed_at.replace(" ", "T") + "Z").getTime() : null;

  // Gerade eingelöst: bewegter Bestätigungs-Bildschirm
  if (redeemedMs && Date.now() - redeemedMs < CONFIRM_MINUTES * 60000) {
    return c.html(
      <Page title={`${label} eingelöst`} accent={accent}>
        <div class="card ok">
          {head}
          <div class="check">✓</div>
          <p class="prize">{label}</p>
          <p class="where">eingelöst um {zurichTime(v.redeemed_at!)}</p>
          <div class="clock" id="clock"></div>
          <p class="valid">{dateText}</p>
          <p class="code">{v.code}</p>
        </div>
        <p class="foot">{p.name}</p>
        <script dangerouslySetInnerHTML={{ __html: CLOCK_JS }} />
      </Page>,
    );
  }
  // Schon länger eingelöst
  if (redeemedMs) {
    return c.html(
      <Page title={`${label} eingelöst`} accent={accent}>
        <div class="card done">
          {head}
          <p class="prize">{label}</p>
          <p class="where">Eingelöst am {dateText} um {zurichTime(v.redeemed_at!)}.</p>
          <p class="code">{v.code}</p>
        </div>
        <p class="foot">{p.name}</p>
      </Page>,
    );
  }
  // Abgelaufen
  if (v.day !== today) {
    return c.html(
      <Page title="Gutschein abgelaufen" accent={accent}>
        <div class="card done">
          {head}
          <p class="prize">{label}</p>
          <p class="where">Dieser Gutschein galt nur am {dateText}.</p>
        </div>
        <p class="foot">{p.name}</p>
      </Page>,
    );
  }
  // Gültig: Einlösen per Wischen
  return c.html(
    <Page title={label} accent={accent}>
      <div class="card">
        {head}
        <p class="prize">🎉 {label}</p>
        {a.prize_where ? <p class="where">{a.prize_where}</p> : null}
        <p class="valid">Gültig nur heute, {dateText}</p>
        <form id="redeemForm" method="post" action={`/g/${v.id}/redeem`}>
          <div class="swipe" id="swipe" style="display:none">
            <div class="swipe-fill"></div>
            <div class="swipe-label">Zum Einlösen wischen</div>
            <div class="swipe-knob" aria-hidden="true">→</div>
          </div>
          <button class="nojs-btn" type="submit">Jetzt einlösen</button>
        </form>
        <p class="hint">
          Erst an der Theke und vor dem Personal wischen. Danach gilt der Gutschein nicht mehr.
        </p>
      </div>
      <p class="foot">{p.name}</p>
      <script dangerouslySetInnerHTML={{ __html: SWIPE_JS }} />
    </Page>,
  );
});

vouchers.post("/:id/redeem", async (c) => {
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(id)) return c.notFound();
  // Nur am Gültigkeitstag und nur einmal
  await c.env.DB.prepare(
    "UPDATE action_vouchers SET redeemed_at = datetime('now') WHERE id = ? AND redeemed_at IS NULL AND day = ?",
  ).bind(id, todayZurich()).run();
  return c.redirect(`/g/${id}`, 303);
});
