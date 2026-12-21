// Rätsel-Frontend (Wordle). Der Spielstand liegt auf dem Server; der Browser merkt sich
// nur die ID aus dem Newsletter-Link, eine anonyme ID und die Startzeit des Timers.
(function () {
  "use strict";

  const app = document.getElementById("app");
  const SLUG = app.dataset.slug;
  const API = "/api/" + encodeURIComponent(SLUG);
  // Vorschau eines inaktiven Rätsels aus dem Backend: Token bei jeder Anfrage mitschicken
  const PREVIEW = app.dataset.preview || null;
  // Spieltyp Sudoku: Spielfeld und Eingabe übernimmt sudoku-game.js, der Rest (Ergebnis, Extras, Archiv) bleibt gleich
  const IS_SUDOKU = app.dataset.type === "sudoku" && !!window.SudokuGame;
  if (IS_SUDOKU) app.classList.add("sudoku");
  function apiFetch(url, opts) {
    if (!PREVIEW) return fetch(url, opts);
    opts = Object.assign({}, opts);
    opts.headers = Object.assign({}, opts.headers, { "X-Preview": PREVIEW });
    return fetch(url, opts);
  }

  const KEYBOARD_ROWS = [
    "QWERTYUIOP".split(""),
    "ASDFGHJKL".split(""),
    ["ENTER"].concat("ZXCVBNM".split(""), ["DELETE"]),
  ];
  const FLIP_STAGGER_MS = 180;
  const FLIP_HALF_MS = 250;
  const WEEKDAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
  const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

  // ---- Speicher (kann in privaten Fenstern fehlen) ----
  function storeGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function storeSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* egal */ }
  }

  // ---- Identität ----
  // Die ID aus dem Newsletter merken und aus der Adresszeile entfernen, damit ein
  // geteilter Link nicht den eigenen Member-Status weitergibt.
  // Mailchimp: ?id=*|MMERGE3|**|UNIQID|*
  // beehiiv:   ?bh={{subscriber_id}}&m=1 (Member) bzw. ohne m (alle anderen), per Dynamic Content
  const params = new URLSearchParams(location.search);
  let playerId = params.get("id");
  const bh = params.get("bh");
  if (bh && !bh.includes("{")) {
    const m = params.get("m");
    playerId = "bh" + (m === "1" ? "1" : m === "-1" ? "-1" : "0") + ":" + bh;
  }
  if (playerId && !playerId.includes("*|") && !playerId.includes("{")) {
    storeSet("raetsel_id", playerId);
  } else {
    playerId = storeGet("raetsel_id");
  }
  if (params.has("id") || params.has("bh") || params.has("m")) {
    params.delete("id");
    params.delete("bh");
    params.delete("m");
    const qs = params.toString();
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
  }
  let anonId = storeGet("raetsel_anon");
  if (!anonId) {
    anonId = "anon-" + (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2));
    storeSet("raetsel_anon", anonId);
  }
  const identity = { id: playerId || "", anon: anonId };

  // ---- Zustand ----
  let cfg = null; // Antwort von /state
  const state = {
    wordLength: 5,
    maxAttempts: 6,
    wordId: null,
    board: [], // { letters, feedback }
    letters: [],
    cursor: 0,
    finished: false,
    won: false,
    solution: null,
    keyStates: {},
    animating: false,
    blocked: false,
    timeSeconds: null,
    archiveDate: null, // gesetzt, wenn ein Archiv-Rätsel läuft
    todayDone: false, // heutiges Rätsel fertig gespielt -> Archiv-Knopf sichtbar
    random: false, // ein Zufallswort läuft (zählt für nichts)
    randomOk: false, // Zufallswörter freigeschaltet
    archiveLocked: false, // Archiv nur für Member -> Schloss am Archiv-Knopf
  };

  const $ = (id) => document.getElementById(id);
  const boardEl = $("board");
  const keyboardEl = $("keyboard");
  const messageEl = $("message");

  function pick(list) {
    return list && list.length ? list[Math.floor(Math.random() * list.length)] : null;
  }

  function fill(text, vars) {
    return String(text || "").replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  }

  function formatNextFree(date) {
    if (!date) return "nächste Woche";
    const d = new Date(date + "T12:00:00Z");
    const wd = WEEKDAYS[(d.getUTCDay() + 6) % 7];
    return wd + ", " + d.getUTCDate() + ". " + MONTHS[d.getUTCMonth()];
  }

  function formatDuration(seconds) {
    if (seconds === null || seconds === undefined) return "–";
    const s = Math.max(0, Math.round(seconds));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  // Meldungen schweben über dem Spielfeld und verschwinden nach ein paar Sekunden (ausser sticky)
  let messageTimer = null;
  function setMessage(text, type, sticky) {
    clearTimeout(messageTimer);
    messageEl.textContent = text || "";
    messageEl.className = type || "";
    if (text && !sticky) messageTimer = setTimeout(() => { messageEl.textContent = ""; }, 2600);
  }

  // ---- Timer: startet beim ersten Buchstaben, übersteht ein Neuladen ----
  function timerKey() { return "raetsel_start_" + state.wordId; }
  function startTimer() {
    if (state.wordId && !storeGet(timerKey())) storeSet(timerKey(), String(Date.now()));
  }
  function elapsedSeconds() {
    const start = Number(storeGet(timerKey()));
    return start ? Math.round((Date.now() - start) / 1000) : null;
  }

  // ---- Darstellung ----
  function renderBoard() {
    boardEl.innerHTML = "";
    for (let r = 0; r < state.maxAttempts; r++) {
      const row = document.createElement("div");
      row.className = "row";
      const submitted = state.board[r];
      const isCurrent = r === state.board.length && !state.finished && !state.blocked;
      for (let c = 0; c < state.wordLength; c++) {
        const tile = document.createElement("div");
        tile.className = "tile";
        if (submitted) {
          tile.textContent = submitted.letters[c] || "";
          tile.classList.add("filled", submitted.feedback[c]);
        } else if (isCurrent) {
          const letter = state.letters[c];
          if (letter) {
            tile.textContent = letter;
            tile.classList.add("filled");
          }
          if (c === state.cursor) tile.classList.add("cursor");
          tile.style.cursor = "pointer";
          tile.addEventListener("click", () => {
            if (state.finished || state.animating) return;
            state.cursor = c;
            renderBoard();
          });
        }
        row.appendChild(tile);
      }
      boardEl.appendChild(row);
    }
  }

  function renderKeyboard() {
    keyboardEl.innerHTML = "";
    KEYBOARD_ROWS.forEach((rowKeys) => {
      const row = document.createElement("div");
      row.className = "kb-row";
      rowKeys.forEach((key) => {
        const btn = document.createElement("button");
        btn.className = "key" + (key.length > 1 ? " wide" : "");
        if (key === "ENTER") btn.classList.add("enter");
        if (key === "DELETE") btn.classList.add("delete");
        btn.textContent = key;
        const cls = state.keyStates[key];
        if (cls) btn.classList.add(cls);
        btn.addEventListener("click", () => handleKey(key));
        row.appendChild(btn);
      });
      keyboardEl.appendChild(row);
    });
  }

  function updateKeyStates(letters, feedback) {
    const priority = { absent: 0, present: 1, correct: 2 };
    letters.forEach((letter, i) => {
      const current = state.keyStates[letter];
      if (!current || priority[feedback[i]] > priority[current]) state.keyStates[letter] = feedback[i];
    });
  }

  function revealRow(rowIndex, letters, feedback) {
    const rowEl = boardEl.querySelectorAll(".row")[rowIndex];
    if (!rowEl) return Promise.resolve();
    const tiles = rowEl.querySelectorAll(".tile");
    tiles.forEach((t) => t.classList.remove("cursor"));
    return new Promise((resolve) => {
      tiles.forEach((tile, i) => {
        setTimeout(() => {
          tile.classList.add("flip");
          setTimeout(() => {
            tile.textContent = letters[i];
            tile.classList.add("filled", feedback[i]);
          }, FLIP_HALF_MS);
        }, i * FLIP_STAGGER_MS);
      });
      setTimeout(resolve, (tiles.length - 1) * FLIP_STAGGER_MS + FLIP_HALF_MS * 2);
    });
  }

  function shakeCurrentRow() {
    const row = boardEl.querySelectorAll(".row")[state.board.length];
    if (!row) return;
    row.querySelectorAll(".tile").forEach((t) => t.classList.add("shake"));
    setTimeout(() => row.querySelectorAll(".tile").forEach((t) => t.classList.remove("shake")), 350);
  }

  // ---- Ergebnis ----
  function sudokuLabel() {
    const sd = state.sudoku;
    const levels = cfg.puzzle.sudokuRules ? cfg.puzzle.sudokuRules.levels : {};
    return sd ? "Sudoku " + (levels[sd.level] || "") : "Sudoku";
  }

  function buildShareGrid() {
    if (IS_SUDOKU) {
      const sd = state.sudoku || { mistakes: 0, hints: 0 };
      const max = cfg.puzzle.sudokuRules.maxMistakes;
      return "🧩 " + sudokuLabel() + "\n❌ " + sd.mistakes + "/" + max + " · 💡 " + sd.hints;
    }
    const emoji = { correct: "🟩", present: "🟧", absent: "⬜" };
    return state.board.map((row) => row.feedback.map((f) => emoji[f]).join(" ")).join("\n");
  }

  function showResult(extras) {
    const won = state.won;
    const box = $("resultMessage");
    const msg = pick(won ? cfg.messages.win : cfg.messages.lose);
    const streak = extras && extras.stats ? extras.stats.streak : 0;

    if (won) {
      const title = pick(cfg.messages.win_title);
      $("resultTitle").textContent = (title ? title.text : "Geschafft!") + " 🎉";
      $("resultSubtitle").innerHTML = "";
      $("resultSubtitle").append("Gelöst in ");
      const strong = document.createElement("strong");
      strong.textContent = formatDuration(state.timeSeconds);
      $("resultSubtitle").append(strong);
      if (!state.archiveDate && !state.random) $("resultSubtitle").append(" · 🔥 Serie: " + streak);
      if (cfg.signup) $("resultSubtitle").innerHTML = "";
    } else {
      $("resultTitle").textContent = "Leider verloren 😔";
      $("resultSubtitle").innerHTML = "";
      if (IS_SUDOKU) {
        $("resultSubtitle").textContent = cfg.puzzle.sudokuRules.maxMistakes + " Fehler. Die Lösung siehst du jetzt auf dem Spielfeld.";
      } else {
      $("resultSubtitle").append("Das Wort war ");
      const strong = document.createElement("strong");
      strong.textContent = state.solution || "?";
      $("resultSubtitle").append(strong);
      }
    }

    // Läuft eine Aktion mit Gutschein, hat sie Vorrang: keine Calls to Action ausser denen der Aktion selbst
    const voucherShown = !!(won && cfg.voucher);
    // Bei Gutschein steht nur der Gutschein-Kasten, keine Sprüche oder CTAs
    if (msg && !voucherShown) {
      $("resultMessageText").textContent = msg.text;
      const btn = $("resultMessageBtn");
      if (msg.buttonText && msg.buttonUrl && (!voucherShown || msg.fromAction)) {
        btn.textContent = msg.buttonText;
        btn.href = msg.buttonUrl;
        btn.classList.remove("hidden");
      } else {
        btn.classList.add("hidden");
      }
      box.classList.remove("hidden");
    } else {
      box.classList.add("hidden");
    }

    renderVoucher(won ? cfg.voucher : null);

    const grid = buildShareGrid();
    $("shareGrid").textContent = won ? grid : "";
    $("shareGrid").style.fontSize = IS_SUDOKU ? "18px" : Math.max(14, 22 - (state.board.length - 1) * 1.4) + "px";
    $("shareRow").classList.toggle("hidden", !won);
    const shareText =
      cfg.puzzle.name + (state.random ? " (Zufallswort)" : state.archiveDate ? " (" + shortDate(state.archiveDate) + ")" : "") +
      " ⏱ " + formatDuration(state.timeSeconds) + "\n" + grid +
      (cfg.puzzle.shareText ? "\n\n" + cfg.puzzle.shareText : "");
    $("shareWhatsapp").onclick = () => {
      // api.whatsapp.com statt wa.me: wa.me zeigt auf WhatsApp Web Emojis teils als «�»
      window.open("https://api.whatsapp.com/send?text=" + encodeURIComponent(shareText), "_blank");
    };
    $("copyResult").onclick = async () => {
      try {
        await navigator.clipboard.writeText(shareText);
        $("copyFeedback").textContent = "In Zwischenablage kopiert!";
      } catch (e) {
        $("copyFeedback").textContent = "Kopieren nicht möglich.";
      }
      setTimeout(() => { $("copyFeedback").textContent = ""; }, 2000);
    };
    renderExtras(extras, voucherShown);

    // Ohne Newsletter-ID: nur die Anmelde-Box, nichts zum Teilen, keine Zahlen
    renderSignup(cfg.signup);
    if (cfg.signup) {
      box.classList.add("hidden");
      $("voucherBox").classList.add("hidden");
      $("shareGrid").textContent = "";
      $("shareRow").classList.add("hidden");
      $("extras").innerHTML = "";
    }
    $("resultModal").classList.remove("hidden");
    $("resultModal").querySelector(".modal").scrollTop = 0;
  }

  function renderSignup(signup) {
    const root = $("signupBox");
    root.innerHTML = "";
    root.classList.toggle("hidden", !signup);
    if (!signup) return;
    root.appendChild(el("h4", null, signup.title));
    root.appendChild(el("p", null, signup.text));
    if (signup.buttonText && signup.buttonUrl) {
      const a = el("a", "paywall-btn", signup.buttonText);
      a.href = signup.buttonUrl;
      a.target = "_blank";
      a.rel = "noopener";
      root.appendChild(a);
    }
  }

  // ---- Member-Extras: Statistik, Rang, Archiv ----
  // Nicht-Member sehen dieselben Bausteine verschwommen. Die echten Zahlen schickt der
  // Server dann gar nicht erst; unter dem Blur stehen Platzhalter.
  const FAKE_STATS = { played: 37, winRate: 89, maxStreak: 14, distribution: [1, 4, 11, 9, 5, 2], bestTime: 71, avgTime: 164 };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function shortDate(date) {
    const d = new Date(date + "T12:00:00Z");
    return WEEKDAYS[(d.getUTCDay() + 6) % 7].slice(0, 2) + " " + d.getUTCDate() + "." + (d.getUTCMonth() + 1) + ".";
  }

  function track(kinds, action) {
    if (!kinds.length) return;
    apiFetch(API + "/teaser", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: identity.id, anon: identity.anon, kinds: kinds, action: action }),
    }).catch(() => {});
  }

  const LOCK_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4.5 7V5.2a3.5 3.5 0 0 1 7 0V7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><rect x="2.5" y="6.5" width="11" height="8.5" rx="2.6" fill="currentColor"/><circle cx="8" cy="10.2" r="1.3" fill="var(--lock-hole, #ffd84d)"/><rect x="7.35" y="10.6" width="1.3" height="2.4" rx=".6" fill="var(--lock-hole, #ffd84d)"/></svg>';

  function lockPill(kind) {
    const pill = el("span", "lock-pill");
    pill.innerHTML = LOCK_SVG + "<span>Für Member</span>";
    pill.addEventListener("click", () => teaserClick(kind));
    return pill;
  }

  /** Klick auf etwas Gesperrtes: zählen und zum Member-Kasten springen. */
  function teaserClick(kind) {
    track([kind], "click");
    const cta = document.querySelector("#resultModal .cta-box") || document.querySelector("#archiveModal .cta-box");
    if (!cta) return;
    cta.scrollIntoView({ behavior: "smooth", block: "center" });
    cta.classList.add("flash");
    setTimeout(() => cta.classList.remove("flash"), 900);
  }

  function makeLocked(node, kind) {
    node.classList.add("locked");
    node.addEventListener("click", () => teaserClick(kind));
    return node;
  }

  function section(title, lockedKind) {
    const box = el("div", "extra");
    const h = el("h3", null, title);
    if (lockedKind) h.appendChild(lockPill(lockedKind));
    box.appendChild(h);
    return box;
  }

  /** Satz über der Rangliste: «Du warst besser als 44 % aller Spieler:innen heute.» */
  function rankSentence(rank, unlocked) {
    const p = el("p", "rank-line");
    if (unlocked && rank.percent === null) {
      p.textContent = "Du bist unter den Ersten, die das heutige Rätsel gelöst haben. 🏅";
    } else if (unlocked && rank.percent === 100) {
      p.textContent = "Du bist heute an der Spitze: niemand war besser. 🏆";
    } else {
      p.append("Du warst besser als ");
      p.append(el("span", "rank-pct" + (unlocked ? "" : " blur"), (unlocked ? rank.percent : 73) + " %"), " aller Spieler:innen heute.");
      if (!unlocked) makeLocked(p, "rank");
    }
    return p;
  }

  const FAKE_LEADERS = ["Limmat-Luchs", "Rösti-Rabe", "Badi-Biber", "Gotthard-Gämse", "Tram-Taube"];

  function fmtTime(sec) {
    if (sec === null || sec === undefined) return "";
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ":" + String(s).padStart(2, "0");
  }

  function leaderRow(r) {
    const tr = el("tr", r.me ? "me" : null);
    tr.append(
      el("td", "lb-rank", r.rank ? r.rank + "." : "–"),
      el("td", "lb-name", r.name + (r.me ? " (du)" : "")),
      el("td", "lb-att", IS_SUDOKU ? (r.attempts !== undefined && r.attempts !== null ? r.attempts + " Fehler" : "") : r.attempts ? r.attempts + "/" + state.maxAttempts : ""),
      el("td", "lb-time", fmtTime(r.time)),
    );
    return tr;
  }

  function renderLeaderboard(lb, rank) {
    const locked = !!lb.locked;
    const box = section("Rangliste heute" + (IS_SUDOKU && state.sudoku ? " · " + sudokuLabel().replace("Sudoku ", "") : ""), locked ? "leaderboard" : null);
    if (rank) box.appendChild(rankSentence(rank, !locked));
    const table = el("table", "leaderboard" + (locked ? " blur" : ""));
    const body = el("tbody");
    if (locked) {
      FAKE_LEADERS.forEach((name, i) => body.appendChild(leaderRow({ rank: i + 1, name: name, attempts: IS_SUDOKU ? (i < 2 ? 0 : 1) : i < 2 ? 3 : 4, time: IS_SUDOKU ? 240 + i * 37 : 41 + i * 17 })));
      table.appendChild(body);
      box.appendChild(makeLocked(table, "leaderboard"));
      return box;
    }
    if (!lb.top.length) {
      box.appendChild(el("p", null, "Heute hat noch niemand gelöst. Sei die erste Person auf der Liste!"));
    } else {
      lb.top.forEach((r) => body.appendChild(leaderRow(r)));
      if (lb.me && lb.me.rank && !lb.top.some((r) => r.me)) {
        const gap = el("tr", "gap");
        gap.appendChild(el("td", null, "…"));
        body.append(gap, leaderRow(lb.me));
      }
      table.appendChild(body);
      box.appendChild(table);
    }
    if (lb.me) box.appendChild(el("p", "lb-note", "Dein Name in der Rangliste: " + lb.me.name));
    return box;
  }

  function renderStats(stats, unlocked) {
    const s = unlocked ? stats : Object.assign({}, FAKE_STATS, { streak: stats.streak });
    const box = section("Deine Statistik", unlocked ? null : "stats");
    const grid = el("div", "stat-grid");
    [
      [s.played, "Gespielt", true],
      [s.winRate + "%", "Gewinn-quote", true],
      [s.streak, "Serie", false], // die Serie sehen alle
      [s.maxStreak, "Beste Serie", true],
    ].forEach(([value, label, lockable]) => {
      const cell = el("div");
      cell.append(el("strong", lockable && !unlocked ? "blur" : "", String(value)), el("span", null, label));
      grid.appendChild(cell);
    });
    box.appendChild(grid);

    const dist = el("div", "dist" + (unlocked ? "" : " blur"));
    const maxCount = Math.max(1, ...(IS_SUDOKU && !unlocked ? [12] : s.distribution));
    const lastAttempts = !state.won || state.archiveDate ? null
      : IS_SUDOKU ? (state.sudoku ? window.SudokuGame.levels.indexOf(state.sudoku.level) + 1 : null)
      : state.board.length;
    const labels = IS_SUDOKU ? window.SudokuGame.levels.map((l) => cfg.puzzle.sudokuRules.levels[l]) : null;
    const distValues = IS_SUDOKU && !unlocked ? [5, 12, 7, 2] : s.distribution;
    distValues.slice(0, labels ? labels.length : state.maxAttempts).forEach((n, i) => {
      const row = el("div", "dist-row" + (labels ? " named" : ""));
      const bar = el("div", "dist-bar" + (lastAttempts === i + 1 ? " best" : ""), String(n));
      bar.style.width = Math.max(8, Math.round((n / maxCount) * 100)) + "%";
      row.append(el("span", null, labels ? labels[i] : String(i + 1)), bar);
      dist.appendChild(row);
    });
    box.appendChild(dist);

    const times = el("div", "stat-times" + (unlocked ? "" : " blur"));
    times.append("Bestzeit ", el("strong", null, formatDuration(s.bestTime)), " · Ø ", el("strong", null, formatDuration(s.avgTime)));
    box.appendChild(times);
    if (!unlocked) makeLocked(box, "stats");
    return box;
  }

  function archivePlayable(archive, item) {
    return archive.unlocked || item.status !== "new" || (archive.freeRemaining || 0) > 0;
  }

  // Zeile in der Archiv-Liste im Ergebnis: «Fr 13.11.  ······  Spielen →»
  function archiveRow(archive, item) {
    const playable = archivePlayable(archive, item);
    const row = el("button", "arch-row " + (playable ? item.status : "lockedrow"));
    row.type = "button";
    const d = new Date(item.date + "T12:00:00Z");
    const label = WEEKDAYS[(d.getUTCDay() + 6) % 7].slice(0, 2) + " " + d.getUTCDate() + "." + (d.getUTCMonth() + 1) + ".";
    const right = !playable ? Object.assign(el("span", "st lock-st"), { innerHTML: LOCK_SVG })
      : el("span", "st", item.status === "won" ? "✓ Gelöst" : item.status === "lost" ? "✗ Verloren" : item.status === "started" ? "Weiterspielen →" : "Spielen →");
    row.append(el("b", null, label), right);
    row.addEventListener("click", () => {
      if (playable) playArchive(item.id);
      else teaserClick("archive");
    });
    return row;
  }

  function archiveLead(archive) {
    if (archive.unlocked) return "Keine Lust zu warten? Spiel weiter im Archiv.";
    if (archive.freeRemaining > 0) {
      return "Keine Lust zu warten? Probier " + (archive.freeRemaining === 1 ? "ein Archiv-Rätsel" : archive.freeRemaining + " Archiv-Rätsel") + " gratis.";
    }
    return "Keine Lust zu warten? Member spielen sofort weiter: " + archive.count + " Rätsel im Archiv.";
  }

  function renderArchiveStrip(archive) {
    const box = section("Archiv · " + archive.count + " Rätsel", archive.unlocked || archive.freeRemaining > 0 ? null : "archive");
    box.appendChild(el("p", null, archiveLead(archive)));
    const list = el("div", "archive-list");
    archive.items.slice(0, 3).forEach((item) => list.appendChild(archiveRow(archive, item)));
    box.appendChild(list);
    const all = el("button", "text-btn", "Alle " + archive.count + " Rätsel");
    all.type = "button";
    all.addEventListener("click", openArchive);
    const actions = el("div", "arch-actions");
    actions.appendChild(all);
    if (state.randomOk) actions.appendChild(randomButton());
    box.appendChild(actions);
    return box;
  }

  function randomButton() {
    const b = el("button", "random-btn", state.random ? "🎲 Noch ein Zufallswort" : "🎲 Zufallswort");
    b.type = "button";
    b.addEventListener("click", playRandom);
    return b;
  }

  function memberCta(archiveCount) {
    const msg = pick(cfg.messages.paywall) || {
      title: "Du willst mehr?",
      text: "Member spielen alle {archiv} Rätsel im Archiv, sehen ihre ganze Statistik und ihren Rang unter allen.",
      buttonText: cfg.ctaUrl ? "Member werden" : null,
      buttonUrl: cfg.ctaUrl,
    };
    const vars = { archiv: String(archiveCount), naechstesGratis: "" };
    const box = el("div", "cta-box");
    if (msg.title) box.appendChild(el("h4", null, fill(msg.title, vars)));
    box.appendChild(el("p", null, fill(msg.text, vars)));
    if (msg.buttonText && msg.buttonUrl) {
      const a = el("a", "paywall-btn", msg.buttonText);
      a.href = msg.buttonUrl;
      a.target = "_blank";
      a.rel = "noopener";
      a.addEventListener("click", () => track(["cta"], "click"));
      box.appendChild(a);
    }
    return box;
  }

  function renderExtras(extras, hideCta) {
    const root = $("extras");
    root.innerHTML = "";
    if (!extras) return;
    const unlocked = extras.unlocked;
    state.archiveLocked = !unlocked;
    state.randomOk = !!extras.random;
    updateArchiveBtn();
    const seen = [];
    if (extras.leaderboard) {
      root.appendChild(renderLeaderboard(extras.leaderboard, extras.rank));
      seen.push("leaderboard");
    }
    if (!state.archiveDate && extras.stats) {
      root.appendChild(renderStats(extras.stats, unlocked));
      seen.push("stats");
    }
    if (extras.archive && extras.archive.count > 0) {
      root.appendChild(renderArchiveStrip(extras.archive));
      seen.push("archive");
    } else if (state.randomOk) {
      // Noch kein Archiv: Zufallswort als eigener Block
      const box = section("Weiterspielen");
      box.appendChild(randomButton());
      root.appendChild(box);
    }
    if (!unlocked && !hideCta) {
      root.appendChild(memberCta(extras.archive ? extras.archive.count : 0));
      seen.push("cta");
    }
    if (!unlocked) track(seen, "view");
  }

  // ---- Archiv ----
  async function openArchive() {
    $("resultModal").classList.add("hidden");
    $("archiveGrid").innerHTML = "";
    $("archiveCta").innerHTML = "";
    $("archiveSubtitle").textContent = "Wird geladen …";
    $("archiveModal").classList.remove("hidden");
    let archive;
    try {
      const qs = new URLSearchParams({ id: identity.id, anon: identity.anon });
      const res = await apiFetch(API + "/archive?" + qs.toString());
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error();
      archive = data.archive;
    } catch (e) {
      $("archiveSubtitle").textContent = "Das Archiv konnte nicht geladen werden.";
      return;
    }
    if (archive.count === 0) {
      $("archiveSubtitle").textContent = "Noch keine früheren Rätsel. Schau morgen wieder vorbei!";
      return;
    }
    const done = archive.items.filter((i) => i.status === "won" || i.status === "lost").length;
    let sub = archive.count === 1 ? "1 früheres Rätsel" : archive.count + " frühere Rätsel";
    if (done) sub += ", " + done + " davon gespielt";
    sub += ".";
    if (!archive.unlocked) sub += " " + archiveLead(archive).replace("Keine Lust zu warten? ", "");
    $("archiveSubtitle").textContent = sub;
    if (!archive.unlocked) {
      $("archiveCta").appendChild(memberCta(archive.count));
      track(["archive", "cta"], "view");
    }
    // Ruhige Liste wie im Ergebnis, nach Monat gruppiert
    let month = null;
    let list = null;
    archive.items.forEach((item) => {
      const d = new Date(item.date + "T12:00:00Z");
      const m = MONTHS[d.getUTCMonth()] + " " + d.getUTCFullYear();
      if (m !== month) {
        month = m;
        $("archiveGrid").appendChild(el("h3", "arch-month", m));
        list = el("div", "archive-list");
        $("archiveGrid").appendChild(list);
      }
      list.appendChild(archiveRow(archive, item));
    });
  }

  function playArchive(entryId) {
    $("resultModal").classList.add("hidden");
    $("archiveModal").classList.add("hidden");
    setMessage("");
    load(entryId);
  }

  function playRandom() {
    $("resultModal").classList.add("hidden");
    $("archiveModal").classList.add("hidden");
    setMessage("");
    load(null, true);
  }

  $("archiveBtn").addEventListener("click", openArchive);
  $("randomBtn").addEventListener("click", playRandom);

  // Der Archiv-Knopf erscheint erst, wenn das heutige Rätsel gespielt ist (oder im Archiv)
  function updateArchiveBtn() {
    $("archiveBtn").classList.toggle("hidden", !(state.todayDone || state.archiveDate || state.random));
    // Während ein Zufallswort läuft, würde der Würfel nur dasselbe Wort nochmals laden
    $("randomBtn").classList.toggle("hidden", !(state.randomOk && (state.todayDone || state.archiveDate) && !(state.random && !state.finished)));
    $("archiveBtn").classList.toggle("locked", state.archiveLocked);
    $("archiveBtn").setAttribute("aria-label", state.archiveLocked ? "Archiv öffnen (nur für Member)" : "Archiv öffnen");
  }
  $("closeArchive").addEventListener("click", () => $("archiveModal").classList.add("hidden"));
  $("archiveModal").addEventListener("click", (e) => { if (e.target === $("archiveModal")) $("archiveModal").classList.add("hidden"); });
  $("backToToday").addEventListener("click", () => { setMessage(""); load(null); });

  $("closeResult").addEventListener("click", () => $("resultModal").classList.add("hidden"));

  // ---- Spielanleitung ----
  const HELP_SEEN_KEY = "raetsel_help_seen";

  function helpOpen() { return !$("helpModal").classList.contains("hidden"); }

  function describeWeekdays(days) {
    const sorted = (days || []).slice().sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    if (sorted.length === 7) return "jeden Tag";
    const names = sorted.map((d) => WEEKDAYS[d - 1]);
    const consecutive = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
    if (consecutive && sorted.length >= 3) return "von " + names[0] + " bis " + names[names.length - 1];
    if (names.length === 1) return "jeweils am " + names[0];
    return "jeweils am " + names.slice(0, -1).join(", ") + " und " + names[names.length - 1];
  }

  function showHelp() {
    document.querySelectorAll('[data-help="attempts"]').forEach((el) => { el.textContent = String(state.maxAttempts); });
    document.querySelectorAll('[data-help="length"]').forEach((el) => { el.textContent = String(state.wordLength); });
    const when = cfg && cfg.puzzle ? describeWeekdays(cfg.puzzle.weekdays) : null;
    const thing = IS_SUDOKU ? "Sudoku" : "Wort";
    $("helpSchedule").textContent = when
      ? "Ein neues " + thing + " gibt es " + when + " – für alle dasselbe. Ein angefangenes Rätsel kannst du später weiterspielen."
      : "Jeden Rätseltag gibt es ein neues " + thing + " – für alle dasselbe.";
    $("helpModal").classList.remove("hidden");
    $("helpModal").querySelector(".modal").scrollTop = 0;
    storeSet(HELP_SEEN_KEY, "1");
    // Kein Fokus auf «Los geht's»: der würde den Dialog ans Ende scrollen. Enter/Escape schliessen ihn trotzdem.
  }

  function hideHelp() {
    $("helpModal").classList.add("hidden");
    $("helpBtn").blur();
  }

  $("helpBtn").addEventListener("click", showHelp);
  $("closeHelp").addEventListener("click", hideHelp);
  $("helpModal").addEventListener("click", (e) => { if (e.target === $("helpModal")) hideHelp(); });

  // ---- Eingabe ----
  function handleKey(key) {
    if (state.finished || state.animating || state.blocked || !state.wordId) return;
    if (key === "ENTER") {
      submitGuess();
    } else if (key === "DELETE") {
      if (state.letters[state.cursor]) {
        state.letters[state.cursor] = "";
      } else if (state.cursor > 0) {
        state.cursor -= 1;
        state.letters[state.cursor] = "";
      }
      renderBoard();
    } else if (/^[A-Z]$/.test(key)) {
      startTimer();
      state.letters[state.cursor] = key;
      if (state.cursor < state.wordLength - 1) state.cursor += 1;
      renderBoard();
    }
  }

  function moveCursor(delta) {
    if (state.finished || state.animating || state.blocked) return;
    state.cursor = Math.min(state.wordLength - 1, Math.max(0, state.cursor + delta));
    renderBoard();
  }

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (!$("archiveModal").classList.contains("hidden")) {
      if (e.key === "Escape") $("archiveModal").classList.add("hidden");
      return;
    }
    if (helpOpen()) {
      if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); hideHelp(); }
      return;
    }
    if (IS_SUDOKU) {
      if ($("resultModal").classList.contains("hidden")) window.SudokuGame.key(e);
      return;
    }
    if (e.key === "Enter") handleKey("ENTER");
    else if (e.key === "Backspace") handleKey("DELETE");
    else if (e.key === "ArrowLeft") moveCursor(-1);
    else if (e.key === "ArrowRight") moveCursor(1);
    else if (/^[a-zA-Z]$/.test(e.key)) handleKey(e.key.toUpperCase());
  });

  async function submitGuess() {
    const guess = state.letters.join("");
    if (state.letters.some((l) => !l) || guess.length !== state.wordLength) {
      setMessage("Zu wenig Buchstaben.", "error");
      shakeCurrentRow();
      return;
    }
    setMessage("");
    state.animating = true;
    let data;
    let res;
    try {
      res = await apiFetch(API + "/guess", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: identity.id,
          anon: identity.anon,
          wordId: state.wordId,
          archive: !!state.archiveDate,
          random: state.random,
          guess: guess,
          elapsedSeconds: elapsedSeconds(),
        }),
      });
      data = await res.json();
    } catch (e) {
      state.animating = false;
      setMessage("Verbindung zum Server fehlgeschlagen.", "error");
      return;
    }

    if (res.status === 402 && data.archiveLocked) {
      state.animating = false;
      openArchive();
      return;
    }
    if (!res.ok) {
      state.animating = false;
      setMessage(data.error || "Fehler bei der Anfrage.", "error");
      if (data.reload) setTimeout(() => load(null, state.random), 1500);
      return;
    }
    if (!data.validWord) {
      state.animating = false;
      setMessage("Kein gültiges Wort.", "error");
      shakeCurrentRow();
      return;
    }

    const letters = guess.split("");
    const rowIndex = state.board.length;
    await revealRow(rowIndex, letters, data.feedback);
    state.animating = false;
    state.board.push({ letters: letters, feedback: data.feedback });
    updateKeyStates(letters, data.feedback);
    state.letters = new Array(state.wordLength).fill("");
    state.cursor = 0;

    if (data.finished) {
      state.finished = true;
      state.won = !!data.solved;
      state.solution = data.solution;
      state.timeSeconds = elapsedSeconds();
      if (!state.archiveDate && !state.random) state.todayDone = true;
      cfg.voucher = data.voucher || null;
      updateArchiveBtn();
      renderBoard();
      renderKeyboard();
      showResult(data.extras);
      return;
    }
    renderBoard();
    renderKeyboard();
  }

  // ---- Aktion (Partner-Banner und Farbe) ----
  const BASE_ACCENT = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  function renderAction(action) {
    const bar = $("actionBar");
    document.documentElement.style.setProperty("--accent", (action && action.accentColor) || BASE_ACCENT);
    bar.textContent = "";
    bar.classList.toggle("hidden", !action);
    if (!action) return;
    const inner = document.createElement(action.partnerUrl ? "a" : "div");
    inner.className = "action-inner";
    if (action.partnerUrl) {
      inner.href = action.partnerUrl;
      inner.target = "_blank";
      inner.rel = "noopener";
    }
    const title = document.createElement("span");
    title.className = "action-title";
    title.textContent = (action.emoji ? action.emoji + " " : "") + action.name;
    inner.appendChild(title);
    if (action.partnerName || action.logoUrl) {
      const by = document.createElement("span");
      by.className = "action-by";
      const label = document.createElement("span");
      label.className = "action-label";
      label.textContent = action.label || "präsentiert von";
      by.appendChild(label);
      if (action.logoUrl) {
        const img = document.createElement("img");
        img.src = action.logoUrl;
        img.alt = action.partnerName || "";
        by.appendChild(img);
      } else {
        const name = document.createElement("strong");
        name.textContent = action.partnerName;
        by.appendChild(name);
      }
      inner.appendChild(by);
    }
    bar.appendChild(inner);
  }

  // ---- Gutschein einer Aktion ----
  function renderVoucher(v) {
    const box = $("voucherBox");
    box.textContent = "";
    box.classList.toggle("hidden", !v);
    if (!v) return;
    // Logo des Partners zuoberst, damit klar ist, wer das Gipfeli spendiert
    const act = cfg.action;
    if (act && act.logoUrl) {
      const wrap = document.createElement(act.partnerUrl ? "a" : "div");
      wrap.className = "voucher-logo";
      if (act.partnerUrl) { wrap.href = act.partnerUrl; wrap.target = "_blank"; wrap.rel = "noopener"; }
      const img = document.createElement("img");
      img.src = act.logoUrl;
      img.alt = act.partnerName || "";
      wrap.appendChild(img);
      box.appendChild(wrap);
    }
    const title = document.createElement("p");
    title.className = "voucher-title";
    const text = document.createElement("p");
    text.className = "voucher-text";
    box.appendChild(title);
    if (v.needsNewsletter) {
      title.textContent = "Heute gibt's " + v.label + "!";
      text.textContent = "Den Gutschein bekommen alle, die das Rätsel über den Newsletter-Link spielen.";
      box.appendChild(text);
      return;
    }
    if (v.redeemed) {
      title.textContent = "✓ " + v.label + " eingelöst";
      text.textContent = "Bis zum nächsten Mal!";
      box.appendChild(text);
    } else {
      title.textContent = "🎉 Du hast " + v.label + " gewonnen!";
      text.textContent = (v.where ? v.where + ". " : "") + "Gültig nur heute.";
      box.appendChild(text);
    }
    const a = document.createElement("a");
    a.className = "message-btn";
    a.href = v.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = v.redeemed ? "Gutschein ansehen" : "Gutschein öffnen";
    box.appendChild(a);
    if (!v.redeemed) {
      const hint = document.createElement("p");
      hint.className = "voucher-hint";
      hint.textContent = "Erst an der Theke einlösen. Du findest den Gutschein wieder, wenn du das Rätsel über den Newsletter-Link öffnest.";
      box.appendChild(hint);
    }
  }

  // ---- Sudoku: Verbindung zu sudoku-game.js ----
  function sudokuCtx() {
    return {
      board: boardEl,
      pad: keyboardEl,
      rules: cfg.puzzle.sudokuRules,
      storeGet: storeGet,
      storeSet: storeSet,
      setMessage: setMessage,
      startTimer: startTimer,
      elapsedSeconds: elapsedSeconds,
      reload: () => load(state.archiveDate ? state.wordId : null),
      onArchiveLocked: openArchive,
      onStart: () => {},
      post: async (body) => {
        let res, data;
        try {
          res = await apiFetch(API + "/sudoku", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(Object.assign({
              id: identity.id, anon: identity.anon, wordId: state.wordId, archive: !!state.archiveDate,
            }, body)),
          });
          data = await res.json();
        } catch (e) {
          throw new Error("Verbindung zum Server fehlgeschlagen.");
        }
        if (res.status === 402 && data.archiveLocked) return data;
        if (!res.ok) {
          const err = new Error(data.error || "Fehler bei der Anfrage.");
          err.data = data;
          throw err;
        }
        return data;
      },
      onFinish: (res) => {
        state.finished = true;
        state.won = !!res.won;
        state.timeSeconds = res.timeSeconds;
        state.sudoku = window.SudokuGame.summary();
        if (!state.archiveDate) state.todayDone = true;
        cfg.voucher = res.voucher || null;
        updateArchiveBtn();
        showResult(res.extras);
      },
    };
  }

  // ---- Laden ----
  async function load(entryId, random) {
    let data;
    try {
      const qs = new URLSearchParams({ id: identity.id, anon: identity.anon });
      if (entryId) qs.set("entry", entryId);
      const res = random
        ? await apiFetch(API + "/random", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: identity.id, anon: identity.anon }),
        })
        : await apiFetch(API + "/state?" + qs.toString());
      data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Fehler");
    } catch (e) {
      setMessage((e && e.message) || "Verbindung zum Server fehlgeschlagen.", "error");
      return;
    }
    cfg = data;
    renderAction(data.action || null);
    state.wordLength = data.puzzle.wordLength;
    state.maxAttempts = data.puzzle.maxAttempts;
    document.documentElement.style.setProperty("--cols", String(state.wordLength));
    document.documentElement.style.setProperty("--rows", String(state.maxAttempts));
    state.letters = new Array(state.wordLength).fill("");
    state.cursor = 0;
    state.board = [];
    state.keyStates = {};
    state.finished = false;
    state.blocked = false;
    state.archiveDate = data.archiveDate || null;
    state.random = !!data.random;
    $("archiveBar").classList.toggle("hidden", !state.archiveDate && !state.random);
    if (state.random) $("archiveBarText").textContent = "🎲 Zufallswort";
    if (state.archiveDate) $("archiveBarText").textContent = "Archiv-Rätsel vom " + formatNextFree(state.archiveDate);
    updateArchiveBtn();

    if (!data.available) {
      if (IS_SUDOKU) { boardEl.innerHTML = ""; keyboardEl.innerHTML = ""; } else { renderBoard(); renderKeyboard(); }
      setMessage("Aktuell ist kein Rätsel verfügbar. Schau morgen wieder vorbei!", "error", true);
      return;
    }

    state.wordId = data.wordId;
    if (IS_SUDOKU) {
      state.sudoku = data.play && data.play.sudoku ? data.play.sudoku : null;
      if (data.play) {
        state.finished = data.play.finished;
        state.won = data.play.won;
        state.timeSeconds = data.play.timeSeconds;
        if (state.finished && !state.archiveDate) state.todayDone = true;
      }
      updateArchiveBtn();
      if (!data.play && data.access && data.access.kind === "blocked" && state.archiveDate) {
        boardEl.innerHTML = "";
        keyboardEl.innerHTML = "";
        openArchive();
        return;
      }
      window.SudokuGame.mount(data, sudokuCtx());
      if (state.finished) showResult(data.extras);
      else if (!data.play && !storeGet(HELP_SEEN_KEY)) showHelp();
      return;
    }
    if (data.play) {
      state.board = data.play.guesses;
      state.board.forEach((row) => updateKeyStates(row.letters, row.feedback));
      state.finished = data.play.finished;
      state.won = data.play.won;
      state.solution = data.play.solution;
      state.timeSeconds = data.play.timeSeconds;
      if (state.finished && !state.archiveDate) state.todayDone = true;
    }
    updateArchiveBtn();
    renderBoard();
    renderKeyboard();
    if (!data.play && data.access && data.access.kind === "blocked" && state.archiveDate) {
      openArchive();
    } else if (state.finished) {
      showResult(data.extras);
    } else if (!data.play && !storeGet(HELP_SEEN_KEY)) {
      // Beim allerersten Besuch einmal von selbst zeigen
      showHelp();
    }
  }

  if (!IS_SUDOKU) {
    renderBoard();
    renderKeyboard();
  }
  load();
})();
