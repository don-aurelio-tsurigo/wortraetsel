/*
 * Sudoku des Tages im Rätsel-Tool.
 * Spielfeld und Darstellung angelehnt an github.com/0xPacman/Sudoku (MIT-Lizenz, siehe LICENSES/sudoku-MIT.txt).
 * Die Lösung kennt nur der Server: jede Zahl wird dort geprüft (game.js stellt ctx.post bereit).
 */
(function () {
  "use strict";

  const LEVELS = ["easy", "medium", "hard", "expert"];
  const DOTS = { easy: 1, medium: 2, hard: 3, expert: 4 };

  let ctx = null;
  let s = null; // Zustand des laufenden Sudoku
  let queue = Promise.resolve();
  let clock = null;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function fmt(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
  }

  // ---- Lokaler Speicher: Notizen und falsche Zahlen (der Server kennt nur die richtigen) ----
  function memKey() { return "raetsel_sudoku_" + s.wordId; }
  function saveMem() {
    const notes = {};
    s.notes.forEach((set, i) => { if (set.size) notes[i] = Array.from(set); });
    ctx.storeSet(memKey(), JSON.stringify({ notes: notes, wrong: s.wrong }));
  }
  function loadMem() {
    try {
      const m = JSON.parse(ctx.storeGet(memKey()) || "{}");
      Object.keys(m.notes || {}).forEach((i) => { s.notes[i] = new Set(m.notes[i]); });
      s.wrong = m.wrong || {};
      Object.keys(s.wrong).forEach((i) => { if (s.grid[i] !== 0) delete s.wrong[i]; });
    } catch (e) { /* egal */ }
  }

  // ---- Einstieg ----
  function mount(data, context) {
    ctx = context;
    clearInterval(clock);
    queue = Promise.resolve();
    ctx.board.innerHTML = "";
    ctx.pad.innerHTML = "";
    const play = data.play && data.play.sudoku ? data.play : null;
    if (!play) {
      renderChooser(data);
      return;
    }
    start(data, play);
  }

  function start(data, play) {
    const level = play.sudoku.level;
    const givens = (data.sudoku && data.sudoku[level]) || play.sudoku.grid;
    s = {
      wordId: data.wordId,
      level: level,
      given: givens.split("").map((c) => c !== "0"),
      grid: play.sudoku.grid.split("").map(Number),
      solution: play.solution ? play.solution.split("").map(Number) : null,
      mistakes: play.sudoku.mistakes || 0,
      hints: play.sudoku.hints || 0,
      notes: Array.from({ length: 81 }, () => new Set()),
      wrong: {},
      hinted: {},
      pending: {},
      selected: null,
      notesMode: false,
      finished: !!play.finished,
      won: !!play.won,
      timeSeconds: play.timeSeconds,
      done: new Set(),
    };
    loadMem();
    build();
    if (!s.finished) {
      ctx.startTimer();
      clock = setInterval(updateClock, 1000);
    }
    updateClock();
  }

  // ---- Stufenwahl ----
  function renderChooser(data) {
    const box = el("div", "sdk-chooser");
    box.appendChild(el("h2", null, "Wähle deine Stufe"));
    box.appendChild(el("p", null, "Heute kannst du eine Stufe spielen. Die Rangliste gibt es pro Stufe."));
    const grid = el("div", "sdk-levels");
    LEVELS.forEach((lvl) => {
      const b = el("button", "sdk-level");
      b.type = "button";
      b.appendChild(el("span", null, ctx.rules.levels[lvl]));
      const dots = el("span", "dots");
      for (let i = 1; i <= 4; i++) dots.appendChild(el(i <= DOTS[lvl] ? "b" : "i", null, "●"));
      b.appendChild(dots);
      b.addEventListener("click", () => choose(data, lvl, grid));
      grid.appendChild(b);
    });
    box.appendChild(grid);
    ctx.board.appendChild(box);
  }

  async function choose(data, level, grid) {
    grid.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try {
      const res = await ctx.post({ action: "start", level: level });
      if (res.archiveLocked) { ctx.onArchiveLocked(); return; }
      ctx.board.innerHTML = "";
      start(data, res.play);
      ctx.onStart();
    } catch (e) {
      grid.querySelectorAll("button").forEach((b) => { b.disabled = false; });
      ctx.setMessage(e.message, "error");
      if (e.data && e.data.reload) setTimeout(ctx.reload, 1500);
    }
  }

  // ---- Aufbau ----
  let cells = [];
  let keys = [];
  function build() {
    const board = ctx.board;
    board.innerHTML = "";
    const hud = el("div", "sdk-hud");
    hud.innerHTML =
      '<div class="stat"><span class="label">Stufe</span><span class="value" id="sdkLevel"></span></div>' +
      '<div class="stat"><span class="label">Fehler</span><span class="value" id="sdkMistakes"></span></div>' +
      '<div class="stat"><span class="label">Tipps</span><span class="value" id="sdkHints"></span></div>' +
      '<div class="stat"><span class="label">Zeit</span><span class="value" id="sdkTime"></span></div>';
    board.appendChild(hud);

    const grid = el("div", "sdk-board");
    grid.setAttribute("role", "grid");
    const boxes = [];
    for (let b = 0; b < 9; b++) { const x = el("div", "sdk-box"); boxes.push(x); grid.appendChild(x); }
    cells = [];
    for (let i = 0; i < 81; i++) {
      const r = Math.floor(i / 9), c = i % 9;
      const cell = el("div", "sdk-cell");
      cell.setAttribute("role", "gridcell");
      cell.addEventListener("pointerdown", () => select(i));
      boxes[Math.floor(r / 3) * 3 + Math.floor(c / 3)].appendChild(cell);
      cells.push(cell);
    }
    board.appendChild(grid);

    const pad = ctx.pad;
    pad.innerHTML = "";
    const nums = el("div", "sdk-pad");
    keys = [];
    for (let v = 1; v <= 9; v++) {
      const k = el("button", "sdk-key");
      k.type = "button";
      k.innerHTML = v + '<span class="count"></span>';
      k.addEventListener("click", () => input(v));
      nums.appendChild(k);
      keys.push(k);
    }
    const tools = el("div", "sdk-tools");
    tools.append(
      tool("sdkNotes", "✎", "Notizen", toggleNotes),
      tool("sdkErase", "⌫", "Löschen", erase),
      tool("sdkHint", "💡", "Tipp", hint),
    );
    pad.append(nums, tools);
    renderAll();
  }

  function tool(id, icon, label, fn) {
    const b = el("button", "sdk-tool");
    b.type = "button";
    b.id = id;
    b.append(el("span", "icon", icon), el("span", null, label));
    b.addEventListener("click", fn);
    return b;
  }

  // ---- Darstellung ----
  function shown(i) {
    if (s.grid[i]) return s.grid[i];
    if (s.pending[i]) return s.pending[i];
    if (s.wrong[i]) return s.wrong[i];
    if (s.finished && s.solution) return s.solution[i];
    return 0;
  }

  function renderCell(i) {
    const cell = cells[i];
    const v = shown(i);
    cell.className = "sdk-cell";
    if (s.given[i]) cell.classList.add("given");
    else if (s.grid[i]) cell.classList.add("user");
    if (s.hinted[i]) cell.classList.add("hinted");
    if (!s.grid[i] && s.wrong[i] && !s.pending[i]) cell.classList.add("error");
    if (s.pending[i]) cell.classList.add("pending");
    if (!s.grid[i] && !s.wrong[i] && s.finished && s.solution) cell.classList.add("reveal");
    if (v) {
      cell.innerHTML = '<span class="val">' + v + "</span>";
    } else if (s.notes[i].size) {
      let h = '<div class="notes">';
      for (let n = 1; n <= 9; n++) h += "<i>" + (s.notes[i].has(n) ? n : "") + "</i>";
      cell.innerHTML = h + "</div>";
    } else {
      cell.innerHTML = "";
    }
  }

  function peers(a, b) {
    const ra = Math.floor(a / 9), ca = a % 9, rb = Math.floor(b / 9), cb = b % 9;
    return ra === rb || ca === cb || (Math.floor(ra / 3) === Math.floor(rb / 3) && Math.floor(ca / 3) === Math.floor(cb / 3));
  }

  function renderHighlights() {
    const sel = s.selected;
    const sv = sel !== null ? shown(sel) : 0;
    cells.forEach((cell, i) => {
      cell.classList.remove("selected", "peer", "same");
      if (sel === null || s.finished) return;
      if (i === sel) cell.classList.add("selected");
      else if (peers(i, sel)) cell.classList.add("peer");
      if (sv && i !== sel && s.grid[i] === sv) cell.classList.add("same");
    });
  }

  function renderPad() {
    const counts = new Array(10).fill(0);
    s.grid.forEach((v) => counts[v]++);
    keys.forEach((k, idx) => {
      const left = 9 - counts[idx + 1];
      k.querySelector(".count").textContent = left;
      k.classList.toggle("done", left <= 0);
      k.disabled = s.finished;
    });
    const notes = document.getElementById("sdkNotes");
    notes.classList.toggle("active", s.notesMode);
    const hintBtn = document.getElementById("sdkHint");
    const left = ctx.rules.maxHints - s.hints;
    hintBtn.querySelector("span:last-child").textContent = "Tipp (" + left + ")";
    hintBtn.disabled = s.finished || left <= 0;
    document.getElementById("sdkErase").disabled = s.finished;
    notes.disabled = s.finished;
  }

  function renderHud() {
    document.getElementById("sdkLevel").textContent = ctx.rules.levels[s.level];
    const m = document.getElementById("sdkMistakes");
    m.textContent = s.mistakes + "/" + ctx.rules.maxMistakes;
    m.classList.toggle("bad", s.mistakes > 0);
    document.getElementById("sdkHints").textContent = String(ctx.rules.maxHints - s.hints);
  }

  function updateClock() {
    if (!s) return;
    const t = document.getElementById("sdkTime");
    if (!t) return;
    if (s.finished) { t.textContent = s.timeSeconds !== null && s.timeSeconds !== undefined ? fmt(s.timeSeconds) : "–"; return; }
    t.textContent = fmt((ctx.elapsedSeconds() || 0) + s.hints * ctx.rules.hintPenalty);
  }

  function renderAll() {
    for (let i = 0; i < 81; i++) renderCell(i);
    renderHighlights();
    renderPad();
    renderHud();
    updateClock();
    ctx.board.classList.toggle("sdk-finished", s.finished);
  }

  function nudge(i) {
    const c = cells[i];
    c.classList.remove("shake");
    void c.offsetWidth;
    c.classList.add("shake");
  }

  // ---- Eingabe ----
  function select(i) {
    if (!s || s.finished) return;
    s.selected = i;
    renderHighlights();
  }

  function toggleNotes() {
    if (s.finished) return;
    s.notesMode = !s.notesMode;
    renderPad();
  }

  function erase() {
    const i = s.selected;
    if (i === null || s.finished || s.given[i] || s.grid[i]) return;
    delete s.wrong[i];
    s.notes[i].clear();
    renderCell(i);
    renderHighlights();
    saveMem();
  }

  function pruneNotes(i, v) {
    for (let j = 0; j < 81; j++) {
      if (j !== i && peers(i, j) && s.notes[j].delete(v)) renderCell(j);
    }
  }

  function celebrate(i) {
    const r = Math.floor(i / 9), c = i % 9;
    const units = [
      ["r" + r, Array.from({ length: 9 }, (_, k) => r * 9 + k)],
      ["c" + c, Array.from({ length: 9 }, (_, k) => k * 9 + c)],
    ];
    const br = r - (r % 3), bc = c - (c % 3);
    const box = [];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) box.push((br + a) * 9 + bc + b);
    units.push(["b" + br + bc, box]);
    units.forEach(([key, list]) => {
      if (s.done.has(key) || !list.every((j) => s.grid[j])) return;
      s.done.add(key);
      list.forEach((j, n) => setTimeout(() => {
        cells[j].classList.remove("wave");
        void cells[j].offsetWidth;
        cells[j].classList.add("wave");
      }, n * 40));
    });
  }

  function input(v) {
    const i = s.selected;
    if (i === null || s.finished) return;
    if (s.given[i] || s.grid[i]) { nudge(i); return; }
    if (s.notesMode) {
      if (s.notes[i].has(v)) s.notes[i].delete(v); else s.notes[i].add(v);
      renderCell(i);
      saveMem();
      return;
    }
    if (s.pending[i] || s.wrong[i] === v) return;
    s.pending[i] = v;
    delete s.wrong[i];
    renderCell(i);
    renderHighlights();
    send({ action: "move", cell: i, value: v }, i, v);
  }

  function hint() {
    if (s.finished || s.hints >= ctx.rules.maxHints) return;
    const i = s.selected;
    send({ action: "hint", cell: i !== null && !s.grid[i] && !s.pending[i] ? i : null }, null, null);
  }

  // Züge laufen nacheinander, damit der Server sie in der richtigen Reihenfolge prüft
  function send(body, cell, value) {
    queue = queue.then(async () => {
      if (s.finished) { if (cell !== null) delete s.pending[cell]; return; }
      let res;
      try {
        res = await ctx.post(Object.assign({ elapsedSeconds: ctx.elapsedSeconds() }, body));
      } catch (e) {
        if (cell !== null) { delete s.pending[cell]; renderCell(cell); }
        ctx.setMessage(e.message, "error");
        if (e.data && e.data.reload) setTimeout(ctx.reload, 1500);
        return;
      }
      apply(res, cell, value);
    });
  }

  function apply(res, cell, value) {
    const i = res.cell;
    if (cell !== null) delete s.pending[cell];
    s.mistakes = res.mistakes;
    s.hints = res.hints;
    if (res.correct) {
      s.grid[i] = Number(res.value);
      delete s.wrong[i];
      s.notes[i].clear();
      if (cell === null) s.hinted[i] = true;
      pruneNotes(i, s.grid[i]);
      celebrate(i);
    } else {
      s.wrong[i] = value;
      nudge(i);
      const m = document.getElementById("sdkMistakes");
      m.classList.remove("hot");
      void m.offsetWidth;
      m.classList.add("hot");
    }
    if (res.finished) {
      s.finished = true;
      s.won = !!res.won;
      s.timeSeconds = res.timeSeconds;
      s.solution = res.solution ? res.solution.split("").map(Number) : null;
      s.selected = null;
      clearInterval(clock);
    }
    renderAll();
    saveMem();
    if (res.finished) setTimeout(() => ctx.onFinish(res), s.won ? 900 : 1400);
  }

  // ---- Tastatur ----
  function key(e) {
    if (!s || s.finished) return;
    if (/^[1-9]$/.test(e.key)) { input(Number(e.key)); e.preventDefault(); return; }
    if (e.key === "Backspace" || e.key === "Delete" || e.key === "0") { erase(); e.preventDefault(); return; }
    if (e.key === "n" || e.key === "N") { toggleNotes(); return; }
    if (e.key === "h" || e.key === "H") { hint(); return; }
    const moves = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 };
    if (e.key in moves) {
      e.preventDefault();
      const cur = s.selected === null ? 40 : s.selected;
      let next = cur + moves[e.key];
      if (e.key === "ArrowLeft" && cur % 9 === 0) next = cur + 8;
      if (e.key === "ArrowRight" && cur % 9 === 8) next = cur - 8;
      if (next < 0) next += 81;
      if (next > 80) next -= 81;
      select(next);
    }
  }

  function summary() {
    return s ? { level: s.level, mistakes: s.mistakes, hints: s.hints } : null;
  }

  window.SudokuGame = { mount: mount, key: key, summary: summary, levels: LEVELS };
})();
