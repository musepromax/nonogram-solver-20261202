// solver.ts
//
// A deterministic nonogram solver.
//
// Each row and column is a line constrained by its block clues. A line is
// solved exactly with a forward/backward dynamic program over a small block
// automaton: that gives every cell the line forces, plus the exact per-cell
// fill marginals. Forced cells are pushed through rows and columns with a
// worklist until nothing moves. When propagation stalls, we branch: first on
// the line with the fewest completions (up to 128), trying its completions
// best-first by their marginal score; otherwise on the single most ambiguous
// cell. Search is capped by a node budget that depends only on puzzle size,
// so the result never depends on the wall clock.
//
// Cell values: -1 unknown, 0 empty, 1 filled.

export interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

export function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n');
  const head = lines[0].trim().split(/\s+/).map(Number);
  const width = head[0];
  const height = head[1];
  const readClues = (line: string | undefined): number[] => {
    if (line === undefined) return [];
    const s = line.trim();
    if (s === '') return [];
    return s
      .split(/\s+/)
      .map(Number)
      .filter((x) => x > 0);
  };
  const rows: number[][] = [];
  for (let r = 0; r < height; r++) rows.push(readClues(lines[1 + r]));
  const cols: number[][] = [];
  for (let c = 0; c < width; c++) cols.push(readClues(lines[1 + height + c]));
  return { width, height, rows, cols };
}

export function gridText(p: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let r = 0; r < p.height; r++) {
    let line = '';
    for (let c = 0; c < p.width; c++) {
      line += grid[r * p.width + c] === 1 ? '#' : '.';
    }
    out.push(line);
  }
  return out.join('\n') + '\n';
}

// ---- block automaton -------------------------------------------------
//
// States: gap states 0..k, where gap j means j blocks are finished and we
// are between blocks; then run states (block j, run length t). A line is
// accepted when every block is placed and we end in the trailing gap, or
// when the last block ends exactly at the line's end.

interface Automaton {
  states: number;
  to0: Int32Array; // transition on an empty cell, -1 = dead
  to1: Int32Array; // transition on a filled cell, -1 = dead
  accept: Uint8Array;
}

function buildAutomaton(clues: number[]): Automaton {
  const k = clues.length;
  const prefix = new Int32Array(k + 1);
  for (let j = 0; j < k; j++) prefix[j + 1] = prefix[j] + clues[j];
  const total = k + 1 + prefix[k];
  const to0 = new Int32Array(total).fill(-1);
  const to1 = new Int32Array(total).fill(-1);
  const runId = (j: number, t: number): number => k + 1 + prefix[j] + (t - 1);
  for (let j = 0; j <= k; j++) {
    to0[j] = j; // an empty cell keeps us in the gap
    if (j < k) to1[j] = runId(j, 1); // a filled cell starts block j
  }
  for (let j = 0; j < k; j++) {
    for (let t = 1; t <= clues[j]; t++) {
      const s = runId(j, t);
      if (t < clues[j]) to1[s] = runId(j, t + 1); // extend the block
      if (t === clues[j]) to0[s] = j + 1; // block done, back to a gap
    }
  }
  const accept = new Uint8Array(total);
  accept[k] = 1;
  if (k > 0) accept[runId(k - 1, clues[k - 1])] = 1;
  return { states: total, to0, to1, accept };
}

// ---- exact line solving ----------------------------------------------

interface LineCache {
  count: number; // number of completions of this line
  forced: Int8Array; // -1 not forced, else the forced value
  marg: Float64Array; // exact per-cell fill probability
}

function matchesClues(clues: number[], cells: Int8Array): boolean {
  let j = 0;
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === 1) {
      run++;
    } else if (run > 0) {
      if (j >= clues.length || run !== clues[j]) return false;
      j++;
      run = 0;
    }
  }
  if (run > 0) {
    if (j >= clues.length || run !== clues[j]) return false;
    j++;
  }
  return j === clues.length;
}

// Forward/backward counting over the automaton. A cell is forced to a value
// exactly when the count of completions with the other value is zero; the
// counts are sums of non-negative terms, so a zero sum means no completion.
function solveLine(auto: Automaton, clues: number[], cells: Int8Array): LineCache {
  const n = cells.length;
  const S = auto.states;
  let unknowns = 0;
  for (let i = 0; i < n; i++) if (cells[i] < 0) unknowns++;
  if (unknowns === 0) {
    const ok = matchesClues(clues, cells);
    const marg = new Float64Array(n);
    for (let i = 0; i < n; i++) marg[i] = cells[i];
    return { count: ok ? 1 : 0, forced: cells.slice(), marg };
  }
  const fwd = new Float64Array((n + 1) * S);
  fwd[0] = 1; // gap 0 before the first cell
  for (let i = 0; i < n; i++) {
    const base = i * S;
    const next = base + S;
    const v = cells[i];
    for (let s = 0; s < S; s++) {
      const f = fwd[base + s];
      if (f === 0) continue;
      if (v !== 1) {
        const t = auto.to0[s];
        if (t >= 0) fwd[next + t] += f;
      }
      if (v !== 0) {
        const t = auto.to1[s];
        if (t >= 0) fwd[next + t] += f;
      }
    }
  }
  const bwd = new Float64Array((n + 1) * S);
  for (let s = 0; s < S; s++) bwd[n * S + s] = auto.accept[s];
  for (let i = n - 1; i >= 0; i--) {
    const base = i * S;
    const next = base + S;
    const v = cells[i];
    for (let s = 0; s < S; s++) {
      let sum = 0;
      if (v !== 1) {
        const t = auto.to0[s];
        if (t >= 0) sum += bwd[next + t];
      }
      if (v !== 0) {
        const t = auto.to1[s];
        if (t >= 0) sum += bwd[next + t];
      }
      bwd[base + s] = sum;
    }
  }
  let total = 0;
  for (let s = 0; s < S; s++) if (auto.accept[s]) total += fwd[n * S + s];
  const forced = new Int8Array(n).fill(-1);
  const marg = new Float64Array(n);
  if (total > 0) {
    for (let i = 0; i < n; i++) {
      const base = i * S;
      const next = base + S;
      const v = cells[i];
      let ones = 0;
      let zeros = 0;
      for (let s = 0; s < S; s++) {
        const f = fwd[base + s];
        if (f === 0) continue;
        if (v !== 0) {
          const t = auto.to1[s];
          if (t >= 0) ones += f * bwd[next + t];
        }
        if (v !== 1) {
          const t = auto.to0[s];
          if (t >= 0) zeros += f * bwd[next + t];
        }
      }
      if (ones === 0) forced[i] = 0;
      else if (zeros === 0) forced[i] = 1;
      marg[i] = ones / (ones + zeros);
    }
  }
  return { count: total, forced, marg };
}

// Enumerate a line's completions (at most `limit`), pruning with backward
// reachability. Order does not matter here: the caller ranks them.
function enumerateLine(auto: Automaton, cells: Int8Array, limit: number): Int8Array[] {
  const n = cells.length;
  const S = auto.states;
  const reach = new Uint8Array((n + 1) * S);
  for (let s = 0; s < S; s++) reach[n * S + s] = auto.accept[s];
  for (let i = n - 1; i >= 0; i--) {
    const base = i * S;
    const next = base + S;
    const v = cells[i];
    for (let s = 0; s < S; s++) {
      let ok = 0;
      if (v !== 1) {
        const t = auto.to0[s];
        if (t >= 0 && reach[next + t]) ok = 1;
      }
      if (ok === 0 && v !== 0) {
        const t = auto.to1[s];
        if (t >= 0 && reach[next + t]) ok = 1;
      }
      reach[base + s] = ok;
    }
  }
  const out: Int8Array[] = [];
  const cur = new Int8Array(n);
  const walk = (i: number, s: number): void => {
    if (out.length >= limit) return;
    if (i === n) {
      if (auto.accept[s]) out.push(cur.slice());
      return;
    }
    const v = cells[i];
    if (v !== 1) {
      const t = auto.to0[s];
      if (t >= 0 && reach[(i + 1) * S + t]) {
        cur[i] = 0;
        walk(i + 1, t);
      }
    }
    if (out.length >= limit) return;
    if (v !== 0) {
      const t = auto.to1[s];
      if (t >= 0 && reach[(i + 1) * S + t]) {
        cur[i] = 1;
        walk(i + 1, t);
      }
    }
  };
  walk(0, 0);
  return out;
}

// Log-likelihood of a completion under the line's marginals, for ranking.
function completionScore(comp: Int8Array, marg: Float64Array): number {
  let s = 0;
  for (let i = 0; i < comp.length; i++) {
    let m = marg[i];
    if (m < 1e-9) m = 1e-9;
    else if (m > 1 - 1e-9) m = 1 - 1e-9;
    s += comp[i] === 1 ? Math.log(m) : Math.log(1 - m);
  }
  return s;
}

function compareCompletions(a: Int8Array, b: Int8Array): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

// ---- board ------------------------------------------------------------
//
// Holds the grid plus one cached exact solve per line. A line's cache is
// recomputed lazily when its cells change; propagation keeps a worklist of
// lines to re-solve. Line ids are rows 0..H-1, then columns H..H+W-1.

class Board {
  p: Puzzle;
  grid: Int8Array;
  rowAuto: Automaton[];
  colAuto: Automaton[];
  rowInfo: (LineCache | null)[];
  colInfo: (LineCache | null)[];
  rowDirty: boolean[];
  colDirty: boolean[];
  rowUnknown: number[];
  colUnknown: number[];
  totalUnknown: number;
  queue: number[];
  inQueue: boolean[];

  constructor(p: Puzzle) {
    this.p = p;
    const w = p.width;
    const h = p.height;
    this.grid = new Int8Array(w * h).fill(-1);
    this.rowAuto = p.rows.map((clues) => buildAutomaton(clues));
    this.colAuto = p.cols.map((clues) => buildAutomaton(clues));
    this.rowInfo = new Array(h).fill(null);
    this.colInfo = new Array(w).fill(null);
    this.rowDirty = new Array(h).fill(true);
    this.colDirty = new Array(w).fill(true);
    this.rowUnknown = new Array(h).fill(w);
    this.colUnknown = new Array(w).fill(h);
    this.totalUnknown = w * h;
    this.queue = [];
    this.inQueue = new Array(h + w).fill(false);
    for (let id = 0; id < h + w; id++) this.enqueue(id);
  }

  enqueue(id: number): void {
    if (!this.inQueue[id]) {
      this.inQueue[id] = true;
      this.queue.push(id);
    }
  }

  // skipId: a line that need not be re-queued (the line whose forced cells
  // are being applied: setting them cannot change its own completion set).
  setCell(r: number, c: number, v: number, skipId = -1): void {
    const at = r * this.p.width + c;
    const old = this.grid[at];
    if (old === v) return;
    if (old < 0) {
      this.rowUnknown[r]--;
      this.colUnknown[c]--;
      this.totalUnknown--;
    }
    this.grid[at] = v;
    this.rowDirty[r] = true;
    this.colDirty[c] = true;
    if (r !== skipId) this.enqueue(r);
    const cid = this.p.height + c;
    if (cid !== skipId) this.enqueue(cid);
  }

  setRow(r: number, comp: Int8Array): void {
    for (let c = 0; c < this.p.width; c++) {
      if (this.grid[r * this.p.width + c] < 0) this.setCell(r, c, comp[c]);
    }
  }

  setCol(c: number, comp: Int8Array): void {
    for (let r = 0; r < this.p.height; r++) {
      if (this.grid[r * this.p.width + c] < 0) this.setCell(r, c, comp[r]);
    }
  }

  rowCells(r: number): Int8Array {
    const cells = new Int8Array(this.p.width);
    for (let c = 0; c < this.p.width; c++) cells[c] = this.grid[r * this.p.width + c];
    return cells;
  }

  colCells(c: number): Int8Array {
    const cells = new Int8Array(this.p.height);
    for (let r = 0; r < this.p.height; r++) cells[r] = this.grid[r * this.p.width + c];
    return cells;
  }

  lineInfo(isRow: boolean, idx: number): LineCache {
    if (isRow) {
      if (!this.rowDirty[idx]) return this.rowInfo[idx] as LineCache;
      const info = solveLine(this.rowAuto[idx], this.p.rows[idx], this.rowCells(idx));
      this.rowInfo[idx] = info;
      this.rowDirty[idx] = false;
      return info;
    }
    if (!this.colDirty[idx]) return this.colInfo[idx] as LineCache;
    const info = solveLine(this.colAuto[idx], this.p.cols[idx], this.colCells(idx));
    this.colInfo[idx] = info;
    this.colDirty[idx] = false;
    return info;
  }

  // Solve queued lines to a fixed point. False means some line has no
  // completion left: a contradiction.
  propagate(): boolean {
    while (this.queue.length > 0) {
      const id = this.queue.pop() as number;
      this.inQueue[id] = false;
      const isRow = id < this.p.height;
      const idx = isRow ? id : id - this.p.height;
      const info = this.lineInfo(isRow, idx);
      if (info.count === 0) return false;
      const n = isRow ? this.p.width : this.p.height;
      for (let i = 0; i < n; i++) {
        const f = info.forced[i];
        if (f < 0) continue;
        const r = isRow ? idx : i;
        const c = isRow ? i : idx;
        if (this.grid[r * this.p.width + c] < 0) this.setCell(r, c, f, id);
      }
    }
    return true;
  }

  clone(): Board {
    const b = Object.create(Board.prototype) as Board;
    b.p = this.p;
    b.grid = this.grid.slice();
    b.rowAuto = this.rowAuto;
    b.colAuto = this.colAuto;
    const copyInfo = (info: LineCache | null): LineCache | null =>
      info === null
        ? null
        : { count: info.count, forced: info.forced.slice(), marg: info.marg.slice() };
    b.rowInfo = this.rowInfo.map(copyInfo);
    b.colInfo = this.colInfo.map(copyInfo);
    b.rowDirty = this.rowDirty.slice();
    b.colDirty = this.colDirty.slice();
    b.rowUnknown = this.rowUnknown.slice();
    b.colUnknown = this.colUnknown.slice();
    b.totalUnknown = this.totalUnknown;
    b.queue = [];
    b.inQueue = new Array(this.p.height + this.p.width).fill(false);
    return b;
  }

  // The unknown cell whose combined row/column marginal is closest to a
  // coin flip: the most ambiguous cell. Row-major order breaks ties.
  pickCell(): { r: number; c: number; p: number } | null {
    let bestR = -1;
    let bestC = -1;
    let bestP = 0.5;
    let bestDist = Infinity;
    for (let r = 0; r < this.p.height; r++) {
      if (this.rowUnknown[r] === 0) continue;
      const rm = this.lineInfo(true, r).marg;
      for (let c = 0; c < this.p.width; c++) {
        if (this.grid[r * this.p.width + c] >= 0) continue;
        const cm = this.lineInfo(false, c).marg[r];
        let a = rm[c];
        let d = cm;
        if (a < 1e-9) a = 1e-9;
        else if (a > 1 - 1e-9) a = 1 - 1e-9;
        if (d < 1e-9) d = 1e-9;
        else if (d > 1 - 1e-9) d = 1 - 1e-9;
        const p = (a * d) / (a * d + (1 - a) * (1 - d));
        const dist = Math.abs(p - 0.5);
        if (dist < bestDist) {
          bestDist = dist;
          bestR = r;
          bestC = c;
          bestP = p;
        }
      }
    }
    if (bestR < 0) return null;
    return { r: bestR, c: bestC, p: bestP };
  }
}

// ---- search ------------------------------------------------------------

// Depth-first search. Every call is one node; the budget counts nodes only,
// never wall time, so two runs always take the same path.
function search(b: Board, budget: number, counter: { nodes: number }): Int8Array | null {
  counter.nodes++;
  if (counter.nodes > budget) return null;
  if (!b.propagate()) return null;
  if (b.totalUnknown === 0) return b.grid;

  // Branch on the line with the fewest completions, when it has at most 128.
  let bestIsRow = true;
  let bestIdx = -1;
  let bestCount = Infinity;
  for (let r = 0; r < b.p.height; r++) {
    if (b.rowUnknown[r] === 0) continue;
    const count = b.lineInfo(true, r).count;
    if (count < bestCount) {
      bestCount = count;
      bestIsRow = true;
      bestIdx = r;
    }
  }
  for (let c = 0; c < b.p.width; c++) {
    if (b.colUnknown[c] === 0) continue;
    const count = b.lineInfo(false, c).count;
    if (count < bestCount) {
      bestCount = count;
      bestIsRow = false;
      bestIdx = c;
    }
  }
  if (bestIdx >= 0 && bestCount <= 128) {
    const auto = bestIsRow ? b.rowAuto[bestIdx] : b.colAuto[bestIdx];
    const clues = bestIsRow ? b.p.rows[bestIdx] : b.p.cols[bestIdx];
    const cells = bestIsRow ? b.rowCells(bestIdx) : b.colCells(bestIdx);
    const marg = b.lineInfo(bestIsRow, bestIdx).marg;
    const ranked = enumerateLine(auto, cells, 129)
      .map((comp) => ({ comp, score: completionScore(comp, marg) }))
      .sort((x, y) => y.score - x.score || compareCompletions(x.comp, y.comp));
    for (const item of ranked) {
      const child = b.clone();
      if (bestIsRow) child.setRow(bestIdx, item.comp);
      else child.setCol(bestIdx, item.comp);
      const res = search(child, budget, counter);
      if (res !== null) return res;
      if (counter.nodes > budget) return null;
    }
    return null;
  }

  // No narrow line: branch on one cell, likelier value first.
  const pick = b.pickCell();
  if (pick === null) return null;
  const order = pick.p >= 0.5 ? [1, 0] : [0, 1];
  for (const v of order) {
    const child = b.clone();
    child.setCell(pick.r, pick.c, v);
    const res = search(child, budget, counter);
    if (res !== null) return res;
    if (counter.nodes > budget) return null;
  }
  return null;
}

// Node budget by puzzle size (cells = width * height).
export function solvePuzzle(p: Puzzle): Int8Array {
  const cells = p.width * p.height;
  const budget = cells <= 900 ? 20000 : cells <= 2600 ? 3000 : 1000;
  const counter = { nodes: 0 };
  const root = new Board(p);
  const solved = search(root, budget, counter);
  if (solved !== null) return solved;
  // Unsolved within budget: answer with the propagated grid, unknowns empty.
  // The format stays valid; such an instance scores 0.
  const grid = root.grid.slice();
  for (let i = 0; i < grid.length; i++) if (grid[i] < 0) grid[i] = 0;
  return grid;
}
