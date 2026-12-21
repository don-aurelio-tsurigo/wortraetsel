import type { FC } from "hono/jsx";
import type { PuzzleRow } from "../lib/types";

// Version der statischen Dateien: bei Änderungen an game.js/game.css hochzählen
const ASSET_VERSION = "43";

/** Beispielzeile für die Spielanleitung; `mark` = Index des markierten Buchstabens. */
const HelpExample: FC<{ word: string; mark: number; kind: "correct" | "present" | "absent" }> = ({ word, mark, kind }) => (
  <div class="help-example" aria-hidden="true">
    {word.split("").map((l, i) => (
      <span class={"help-tile" + (i === mark ? " " + kind : "")}>{l}</span>
    ))}
  </div>
);

/** Spielanleitung fürs Sudoku */
const SudokuHelp: FC = () => (
  <>
    <p>
      Fülle das Feld so, dass in jeder <strong>Zeile</strong>, jeder <strong>Spalte</strong> und jedem{" "}
      <strong>3×3-Block</strong> jede Zahl von 1 bis 9 genau einmal vorkommt.
    </p>
    <ul>
      <li>Wähle zuerst eine Stufe: Leicht, Mittel, Schwer oder Experte. Pro Tag kannst du nur eine Stufe spielen.</li>
      <li>Tippe auf ein Feld und dann auf eine Zahl. Falsche Zahlen werden rot. Nach 3 Fehlern ist das Rätsel verloren.</li>
      <li>Mit <strong>Notizen</strong> merkst du dir mögliche Zahlen. <strong>Löschen</strong> entfernt Notizen oder eine falsche Zahl.</li>
      <li>Ein <strong>Tipp</strong> deckt ein Feld auf. Du hast 3 Tipps, jeder kostet 30 Sekunden Strafzeit.</li>
      <li>Die Zeit läuft ab der Wahl der Stufe. Die Rangliste gibt es pro Stufe: schnellste Zeit zuerst.</li>
    </ul>
  </>
);

export const GamePage: FC<{ puzzle: PuzzleRow; preview?: string | null }> = ({ puzzle, preview }) => {
  const accent = puzzle.accent_color ?? "#2f80ed";
  const sudoku = puzzle.type === "sudoku";
  return (
    <html lang="de-CH">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
        <meta name="robots" content="noindex" />
        <meta name="theme-color" content="#ffffff" />
        <title>{puzzle.name}</title>
        <meta property="og:title" content={puzzle.name} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
        <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet" />
        <link rel="stylesheet" href={`/static/game.css?v=${ASSET_VERSION}`} />
        <style dangerouslySetInnerHTML={{ __html: `:root{--accent:${accent}}` }} />
      </head>
      <body>
        {/* Eigener Header: ausserhalb von #app, damit er die volle Fensterbreite nutzt */}
        {puzzle.header_html ? (
          <div id="customHeader" dangerouslySetInnerHTML={{ __html: puzzle.header_html }} />
        ) : null}
        {preview ? (
          <div id="previewBar">Vorschau: Dieses Rätsel ist inaktiv und für andere nicht sichtbar. Der Link gilt 24 Stunden.</div>
        ) : null}
        <div id="app" data-slug={puzzle.slug} data-preview={preview ?? undefined} data-type={puzzle.type}>
          <h1 class="sr-only">{puzzle.name}</h1>
          {/* Partner-Banner einer Aktion, z.B. «Gipfel der Woche, präsentiert von …» (füllt game.js) */}
          <div id="actionBar" class="hidden"></div>
          <div id="archiveBar" class="hidden">
            <span id="archiveBarText"></span>
            <button class="link-btn" id="backToToday" type="button">Zum heutigen Rätsel</button>
          </div>
          {/* Archiv- und Hilfe-Knopf stehen links und rechts neben dem Spielfeld, Meldungen schweben darüber */}
          <div id="boardWrap">
            <button class="side-btn left hidden" id="archiveBtn" type="button" title="Weitere Rätsel im Archiv" aria-label="Archiv öffnen">
              {/* Mini-Spielfeld als Symbol für «weitere Rätsel» */}
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                <rect x="2" y="2" width="5.5" height="5.5" rx="1.2" /><rect x="9.25" y="2" width="5.5" height="5.5" rx="1.2" /><rect x="16.5" y="2" width="5.5" height="5.5" rx="1.2" />
                <rect x="2" y="9.25" width="5.5" height="5.5" rx="1.2" /><rect x="9.25" y="9.25" width="5.5" height="5.5" rx="1.2" /><rect x="16.5" y="9.25" width="5.5" height="5.5" rx="1.2" opacity=".35" />
                <rect x="2" y="16.5" width="5.5" height="5.5" rx="1.2" opacity=".35" /><rect x="9.25" y="16.5" width="5.5" height="5.5" rx="1.2" opacity=".35" /><rect x="16.5" y="16.5" width="5.5" height="5.5" rx="1.2" opacity=".35" />
              </svg>
              <span class="lock-badge" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="10" height="10"><path d="M4.5 7V5.2a3.5 3.5 0 0 1 7 0V7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" /><rect x="2.5" y="6.5" width="11" height="8.5" rx="2.6" fill="currentColor" /></svg>
              </span>
            </button>
            {/* Zufallswort für Member, direkt unter dem Archiv-Knopf */}
            <button class="side-btn left second hidden" id="randomBtn" type="button" title="Zufälliges Wort spielen" aria-label="Zufälliges Wort spielen">
              <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="2.2" />
                <circle cx="8.2" cy="8.2" r="1.7" fill="currentColor" /><circle cx="15.8" cy="8.2" r="1.7" fill="currentColor" /><circle cx="12" cy="12" r="1.7" fill="currentColor" />
                <circle cx="8.2" cy="15.8" r="1.7" fill="currentColor" /><circle cx="15.8" cy="15.8" r="1.7" fill="currentColor" />
              </svg>
            </button>
            <div id="board"></div>
            <button class="side-btn right" id="helpBtn" type="button" title="So funktioniert's" aria-label="Spielanleitung öffnen">?</button>
            <div id="message" role="status" aria-live="polite"></div>
          </div>
          <div id="keyboard"></div>
          <footer>
            {puzzle.name}
            {puzzle.impressum_url ? (
              <>
                {" · "}
                <a href={puzzle.impressum_url} target="_blank" rel="noopener">Impressum</a>
              </>
            ) : null}
          </footer>
        </div>

        <div id="resultModal" class="modal-overlay hidden">
          <div class="modal" role="dialog" aria-modal="true" aria-labelledby="resultTitle">
            <h2 id="resultTitle"></h2>
            <p class="modal-subtitle" id="resultSubtitle"></p>
            <div class="message-box hidden" id="resultMessage">
              <p id="resultMessageText"></p>
              <a class="message-btn hidden" id="resultMessageBtn" href="#" target="_blank" rel="noopener"></a>
            </div>
            {/* Gutschein einer Aktion, z.B. «Du hast 1 Gipfeli gewonnen» (füllt game.js) */}
            <div class="voucher-box hidden" id="voucherBox"></div>
            {/* Ohne Newsletter-ID: statt Zeit, Serie, Teilen und Extras nur die Anmelde-Box */}
            <div class="cta-box hidden" id="signupBox"></div>
            <div class="share-grid" id="shareGrid"></div>
            <div class="icon-btn-row" id="shareRow">
              <button class="icon-btn whatsapp" id="shareWhatsapp" title="Via WhatsApp teilen" aria-label="Via WhatsApp teilen">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12c0 1.85.5 3.58 1.36 5.07L2 22l5.11-1.34A9.94 9.94 0 0 0 12 22c5.52 0 10-4.48 10-10S17.52 2 12 2zm0 18c-1.6 0-3.1-.43-4.4-1.19l-.32-.19-3.03.8.81-2.95-.21-.31A7.95 7.95 0 0 1 4 12c0-4.41 3.59-8 8-8s8 3.59 8 8-3.59 8-8 8zm4.38-5.93c-.24-.12-1.4-.69-1.62-.77-.22-.08-.38-.12-.54.12-.16.24-.62.77-.76.93-.14.16-.28.18-.52.06-.24-.12-1.02-.38-1.94-1.2-.72-.64-1.2-1.44-1.34-1.68-.14-.24-.02-.37.11-.49.11-.11.24-.28.36-.42.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.54-1.3-.74-1.78-.2-.47-.4-.4-.54-.41h-.46c-.16 0-.42.06-.64.3-.22.24-.84.82-.84 2s.86 2.32.98 2.48c.12.16 1.7 2.6 4.12 3.64.58.25 1.03.4 1.38.51.58.18 1.11.16 1.53.1.47-.07 1.4-.57 1.6-1.12.2-.55.2-1.02.14-1.12-.06-.1-.22-.16-.46-.28z" /></svg>
              </button>
              <button class="icon-btn copy" id="copyResult" title="In Zwischenablage kopieren" aria-label="In Zwischenablage kopieren">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
              </button>
            </div>
            <p class="copy-feedback" id="copyFeedback"></p>
            <div id="extras"></div>
            <button class="modal-close" id="closeResult">Schliessen</button>
          </div>
        </div>

        <div id="helpModal" class="modal-overlay hidden">
          <div class="modal help" role="dialog" aria-modal="true" aria-labelledby="helpTitle">
            <h2 id="helpTitle">So funktioniert's</h2>
            {sudoku ? (
              <SudokuHelp />
            ) : (
              <>
            <p>
              Errate das gesuchte Wort in <strong data-help="attempts">6</strong> Versuchen. Jeder Versuch muss ein
              Wort mit <strong data-help="length">5</strong> Buchstaben sein. Mit <strong>Enter</strong> bestätigst du.
            </p>
            <p>Nach jedem Versuch zeigen die Farben, wie nah du dran bist:</p>
            <HelpExample word="TRAUM" mark={0} kind="correct" />
            <p class="help-caption"><strong>T</strong> ist im Wort und an der richtigen Stelle.</p>
            <HelpExample word="BIRNE" mark={2} kind="present" />
            <p class="help-caption"><strong>R</strong> ist im Wort, aber an einer anderen Stelle.</p>
            <HelpExample word="WOLKE" mark={3} kind="absent" />
            <p class="help-caption"><strong>K</strong> kommt im Wort nicht vor.</p>
            <ul>
              <li>Kommt ein Buchstabe mehrmals vor, wird er nur so oft eingefärbt, wie er im Wort steckt.</li>
              <li>Umlaute schreibst du aus: Ä = AE, Ö = OE, Ü = UE, ß = SS.</li>
              <li>Wörter, die das Spiel nicht kennt, zählen nicht als Versuch.</li>
              <li>Tippe auf ein Feld, um dort einen Buchstaben zu ändern. Die Tastatur zeigt, welche Buchstaben du schon probiert hast.</li>
              <li>Die Zeit läuft ab dem ersten Buchstaben. Die Serie zählt, wie viele Rätsel du nacheinander gelöst hast.</li>
            </ul>
              </>
            )}
            <p class="help-schedule" id="helpSchedule">Jeden Rätseltag gibt es ein neues Wort – für alle dasselbe.</p>
            <button class="help-start" id="closeHelp" type="button">Los geht's</button>
          </div>
        </div>

        <div id="archiveModal" class="modal-overlay hidden">
          <div class="modal archive" role="dialog" aria-modal="true" aria-labelledby="archiveTitle">
            <h2 id="archiveTitle">Archiv</h2>
            <p class="modal-subtitle" id="archiveSubtitle"></p>
            <div id="archiveCta"></div>
            <div class="archive-grid" id="archiveGrid"></div>
            <button class="modal-close" id="closeArchive" type="button">Schliessen</button>
          </div>
        </div>

        {sudoku ? <script src={`/static/sudoku-game.js?v=${ASSET_VERSION}`} defer></script> : null}
        <script src={`/static/game.js?v=${ASSET_VERSION}`} defer></script>
      </body>
    </html>
  );
};

export const NotFoundPage: FC = () => (
  <html lang="de-CH">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Rätsel nicht gefunden</title>
      <style dangerouslySetInnerHTML={{ __html: "body{font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#1a1a1b;text-align:center;padding:16px}" }} />
    </head>
    <body>
      <div>
        <h1>Dieses Rätsel gibt es nicht (mehr).</h1>
        <p>Den Link zum aktuellen Rätsel findest du jeweils zuunterst im Newsletter.</p>
      </div>
    </body>
  </html>
);
