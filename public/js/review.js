// Game review, run entirely in the browser: a Web Worker checks every
// position, then each move is graded by how much winning chance it gave
// away. Results are cached in localStorage, so a game is reviewed once per
// browser and the server never does any of this work.

import { START_FEN, Chess } from '/shared/chess.js';
import { MATE } from '/shared/engine.js';
import { html, raw, el, icon } from './dom.js';
import { StockfishClient } from './stockfish.js';

export const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
export const toCp = (s) => (Math.abs(s) > MATE - 200 ? (s > 0 ? 10000 : -10000) : Math.max(-3000, Math.min(3000, s)));

const CACHE_KEY = 'rk.reviews.v3'; // v3: Stockfish with the second-best line
const CACHE_MAX = 40;

function cacheKey(startFen, moves) { return `${startFen}|${moves.join(' ')}`; }

function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '[]'); } catch { return []; }
}

export function cachedReview(startFen, moves) {
  const key = cacheKey(startFen, moves);
  const hit = readCache().find((e) => e.k === key);
  return hit ? summarize(startFen, moves, hit.e, hit.b, hit.s) : null;
}

function storeReview(startFen, moves, evals, best, second) {
  const key = cacheKey(startFen, moves);
  const list = readCache().filter((e) => e.k !== key);
  list.unshift({ k: key, e: evals, b: best, s: second });
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(list.slice(0, CACHE_MAX))); }
  catch { localStorage.removeItem(CACHE_KEY); } // quota: start over rather than fail
}

// Every move gets one of these, from best to worst. `text` is the mark shown
// in the move list; the quiet kinds have none, so the list stays readable.
export const LABELS = {
  brilliant: { text: '!!', name: 'Brilliant', cls: 'tag-brilliant', phrase: 'brilliant' },
  great: { text: '!', name: 'Great', cls: 'tag-great', phrase: 'a great move' },
  best: { text: '', name: 'Best', cls: 'tag-best', phrase: 'the best move' },
  excellent: { text: '', name: 'Excellent', cls: 'tag-excellent', phrase: 'excellent' },
  good: { text: '', name: 'Good', cls: 'tag-good', phrase: 'good' },
  inaccuracy: { text: '?!', name: 'Inaccuracy', cls: 'tag-inaccuracy', phrase: 'an inaccuracy' },
  mistake: { text: '?', name: 'Mistake', cls: 'tag-mistake', phrase: 'a mistake' },
  miss: { text: '×', name: 'Miss', cls: 'tag-miss', phrase: 'a missed chance' },
  blunder: { text: '??', name: 'Blunder', cls: 'tag-blunder', phrase: 'a blunder' },
};
export const KINDS = Object.keys(LABELS);

// ------------------------------------------------------------ sacrifices

// Material from the side to move's point of view after the best sequence of
// captures (each side may stop capturing whenever it likes).
function captureSearch(pos, depth, alpha, beta) {
  const stand = (pos.turnColor() === 'w' ? 1 : -1) * pos.material().diff;
  if (depth === 0 || stand >= beta) return stand;
  if (stand > alpha) alpha = stand;
  const us = pos.turn;
  for (const m of pos.generate([], true)) {
    pos.makeMove(m);
    if (pos.inCheck(us)) { pos.undoMove(); continue; }
    const v = -captureSearch(pos, depth - 1, -beta, -alpha);
    pos.undoMove();
    if (v >= beta) return v;
    if (v > alpha) alpha = v;
  }
  return alpha;
}

// True if the move gives up at least two pawns' worth of material that the
// opponent can simply take, even after the recaptures.
function isSacrifice(pos, uci) {
  const m = pos.parseMove(uci);
  if (m === null) return false;
  const before = (pos.turnColor() === 'w' ? 1 : -1) * pos.material().diff;
  pos.makeMove(m);
  const after = -captureSearch(pos, 4, -Infinity, Infinity);
  pos.undoMove();
  return before - after >= 2;
}

// ---------------------------------------------------------- classification

// Thresholds are in winning chances (0 to 100) for the side that moved.
const BLUNDER = 30, MISTAKE = 20, INACCURACY = 10, EXCELLENT = 2;
const ONLY_MOVE_GAP = 15; // the next best move is this much worse: the move was "great"
const PUNISH = 15;        // the opponent's last move lost this much: there was something to find

function classify({ drop, isBest, sacrifice, onlyMove, wpBefore, wpAfter, oppDrop }) {
  if (drop >= BLUNDER) return 'blunder';
  if (drop >= INACCURACY && oppDrop >= PUNISH) return 'miss';
  if (drop >= MISTAKE) return 'mistake';
  if (drop >= INACCURACY) return 'inaccuracy';
  const nearBest = isBest || drop < EXCELLENT;
  // Brilliant: a real sacrifice that is also (nearly) the best move and leaves
  // you fine, in a position that was not already won anyway, unless the
  // sacrifice was the only way to win.
  if (nearBest && sacrifice && wpAfter >= 50 && (wpBefore < 95 || onlyMove)) return 'brilliant';
  // Great: the only good move, when it mattered; or finding the punishment
  // for the opponent's error.
  if (isBest && wpBefore > 5 && wpBefore < 98 && (onlyMove || oppDrop >= PUNISH)) return 'great';
  if (isBest) return 'best';
  if (drop < EXCELLENT) return 'excellent';
  return 'good';
}

// evals: score per position (White's view). best: engine move per position.
// second: score of the engine's second choice per position (White's view),
// or null where there was none or the engine could not give one.
export function summarize(startFen, moves, evals, best, second = []) {
  const tags = {};
  const accs = { w: [], b: [] };
  const zero = () => Object.fromEntries(KINDS.map((k) => [k, 0]));
  const counts = { w: zero(), b: zero() };
  const pos = new Chess(startFen);
  let lastDrop = 0;
  for (let i = 0; i < moves.length; i++) {
    const mover = pos.turnColor();
    const sign = mover === 'w' ? 1 : -1;
    const wpBefore = winPct(sign * toCp(evals[i]));
    const wpAfter = winPct(sign * toCp(evals[i + 1]));
    const drop = Math.max(0, wpBefore - wpAfter);
    accs[mover].push(Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669)));
    const isBest = moves[i] === best[i];
    const s2 = second?.[i];
    const onlyMove = s2 != null && wpBefore - winPct(sign * toCp(s2)) >= ONLY_MOVE_GAP;
    const sacrifice = drop < INACCURACY && isSacrifice(pos, moves[i]);
    const kind = classify({ drop, isBest, sacrifice, onlyMove, wpBefore, wpAfter, oppDrop: i > 0 ? lastDrop : 0 });
    counts[mover][kind]++;
    tags[i + 1] = { kind, cls: LABELS[kind].cls, text: LABELS[kind].text };
    lastDrop = drop;
    pos.move(moves[i]);
  }
  const avg = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '–');
  return { evals, best, second, tags, counts, acc: { w: avg(accs.w), b: avg(accs.b) } };
}

// Starts (or returns from cache) a review. onProgress(done, total).
// Returns { promise, cancel }. The promise resolves to null if cancelled.
export function runReview({ startFen = START_FEN, moves, onProgress }) {
  const hit = cachedReview(startFen, moves);
  if (hit) return { promise: Promise.resolve(hit), cancel() {} };
  const engine = new StockfishClient();
  const total = moves.length + 1;
  // Spend roughly 20 seconds on a long game, less per move as games get longer.
  const timeMs = Math.round(Math.max(120, Math.min(350, 20000 / total)));
  const promise = engine.run({ type: 'review', fen: startFen, moves, timeMs, depth: 14 }, (info) => onProgress?.(info.i + 1, total))
    .then((res) => {
      engine.destroy();
      if (!res) return null;
      storeReview(startFen, moves, res.evals, res.best, res.second);
      return summarize(startFen, moves, res.evals, res.best, res.second);
    });
  return { promise, cancel: () => engine.destroy() };
}

// ------------------------------------------------------------------ views

export function graphSvg(evals, ply = null) {
  const n = evals.length - 1 || 1;
  const pts = evals.map((s, i) => [(i / n) * 300, 70 - (winPct(toCp(s)) / 100) * 70]);
  const area = `M0,70 ${pts.map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`).join(' ')} L300,70 Z`;
  const cursor = ply == null ? '' : `<line x1="${(ply / n) * 300}" x2="${(ply / n) * 300}" y1="0" y2="70" stroke="#e2a640" stroke-width="1.5"/>`;
  return `<path d="${area}" fill="#efe7d6"/><line x1="0" x2="300" y1="35" y2="35" stroke="#7a7262" stroke-width=".6" stroke-dasharray="3 3"/>${cursor}`;
}

export function summaryTable(r, names) {
  return html`<div class="acc">
    <span></span><span class="label">${names.w}</span><span class="label">${names.b}</span>
    <span class="muted">Accuracy</span><span class="big num">${r.acc.w}</span><span class="big num">${r.acc.b}</span>
    ${KINDS.map((k) => html`
      <span class="${LABELS[k].cls}"><span class="kind-dot"></span>${LABELS[k].name}</span>
      <span class="num ${r.counts.w[k] ? LABELS[k].cls : 'faint'}">${r.counts.w[k]}</span><span class="num ${r.counts.b[k] ? LABELS[k].cls : 'faint'}">${r.counts.b[k]}</span>`)}
  </div>`;
}

// One-line verdict for the person who played `you`.
export function verdict(r, you) {
  if (!you) return null;
  const c = r.counts[you];
  const parts = [];
  if (c.brilliant) parts.push(`${c.brilliant} brilliant move${c.brilliant > 1 ? 's' : ''}`);
  if (c.blunder) parts.push(`${c.blunder} blunder${c.blunder > 1 ? 's' : ''}`);
  if (c.miss) parts.push(`${c.miss} missed chance${c.miss > 1 ? 's' : ''}`);
  if (c.mistake) parts.push(`${c.mistake} mistake${c.mistake > 1 ? 's' : ''}`);
  if (c.inaccuracy) parts.push(`${c.inaccuracy} inaccurac${c.inaccuracy > 1 ? 'ies' : 'y'}`);
  const errors = c.blunder + c.mistake + c.inaccuracy + c.miss;
  if (!errors) parts.push(parts.length ? 'and no real errors' : 'No real errors. Clean game.');
  return parts.join(', ');
}

// The review card shown on game pages once a game is over. It also mirrors
// a compact summary into the result dialog when one is attached.
export class ReviewCard {
  constructor({ startFen = START_FEN, moves, names, you, analysisUrl, onDone, onSelectPly }) {
    Object.assign(this, { startFen, moves, names, you, analysisUrl, onDone, onSelectPly });
    this.root = el('<div class="review-summary"></div>');
    this.review = null;
    this.progress = [0, moves.length + 1];
    this.modalSlot = null;
    this.ply = moves.length;
    this.root.addEventListener('click', (e) => {
      const g = e.target.closest('.evalgraph');
      if (g && this.onSelectPly) {
        const rect = g.getBoundingClientRect();
        this.onSelectPly(Math.round(((e.clientX - rect.left) / rect.width) * this.moves.length));
      }
    });
  }

  start() {
    if (this.job || this.review) return;
    if (this.moves.length < 2) { this.root.innerHTML = '<span class="small faint">Too short to review.</span>'; return; }
    this.job = runReview({
      startFen: this.startFen,
      moves: this.moves,
      onProgress: (done, total) => { this.progress = [done, total]; this.render(); },
    });
    this.render();
    this.job.promise.then((r) => {
      if (!r) return;
      this.review = r;
      this.render();
      this.onDone?.(r);
    }).catch(() => {
      this.root.innerHTML = '<span class="small faint">Review failed in this browser.</span>';
    });
  }

  attachModal(slot) { this.modalSlot = slot; this.render(); }

  setPly(ply) {
    this.ply = ply;
    const g = this.root.querySelector('.evalgraph');
    if (g && this.review) g.innerHTML = graphSvg(this.review.evals, ply);
  }

  render() {
    const [done, total] = this.progress;
    const pct = Math.round((done / total) * 100);
    if (!this.review) {
      this.root.innerHTML = String(html`<div class="row between small"><span>${icon('chart', 15)} Reviewing the game in your browser…</span><span class="num faint">${done} / ${total}</span></div>
        <div class="progress" style="margin-top:8px"><div style="width:${pct}%"></div></div>`);
      if (this.modalSlot) {
        this.modalSlot.innerHTML = String(html`<div class="row between small"><span class="muted">Free game review</span><span class="num faint">${pct}%</span></div>
          <div class="progress" style="margin-top:6px"><div style="width:${pct}%"></div></div>`);
      }
      return;
    }
    const r = this.review;
    this.root.innerHTML = String(html`
      <svg class="evalgraph" viewBox="0 0 300 70" preserveAspectRatio="none">${raw(graphSvg(r.evals, this.ply))}</svg>
      <div style="margin-top:10px">${summaryTable(r, this.names)}</div>
      <a class="btn btn-sm btn-block" style="margin-top:10px" href="${this.analysisUrl}">${icon('search', 15)} Full review, move by move</a>`);
    if (this.modalSlot) {
      const you = this.you;
      const mine = you ? r.acc[you] : null;
      this.modalSlot.innerHTML = String(html`
        <div class="row between small"><span class="muted">Free game review</span><span class="faint">done</span></div>
        <div class="review-mini">
          ${you ? html`<div><span class="big num">${mine}</span><span class="label">your accuracy</span></div>
            <div class="grow small">${verdict(r, you)}</div>`
          : html`<div><span class="big num">${r.acc.w}</span><span class="label">${this.names.w}</span></div>
            <div><span class="big num">${r.acc.b}</span><span class="label">${this.names.b}</span></div>`}
        </div>`);
    }
  }

  destroy() { this.job?.cancel(); }
}

// Best move in SAN for the position before ply `ply`, or null.
export function betterMove(fenBefore, bestUci) {
  if (!bestUci) return null;
  const c = new Chess(fenBefore);
  const m = c.parseMove(bestUci);
  return m === null ? null : c.san(m);
}
