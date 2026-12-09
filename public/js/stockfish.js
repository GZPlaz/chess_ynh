// Stockfish in the browser, for analysis, game review and engine assist.
//
// Stockfish (GPLv3) runs in its own Web Worker and speaks UCI. This client
// gives it the same interface as EngineClient in components.js:
//   analyze(fen, moves, {timeMs, depth}, onInfo) and run({type: 'review', ...}, onInfo).
// Scores come back from White's point of view in centipawns, with mates as
// +/-(MATE - plies), the same convention as the built-in engine. If Stockfish
// cannot start in this browser, the built-in engine is used instead.
// The bots keep using the built-in engine, which is tuned to play like people.

import { Chess } from '/shared/chess.js';
import { MATE } from '/shared/engine.js';
import { EngineClient } from './components.js';

const ENGINE_URL = '/vendor/stockfish/stockfish-19-lite-single.js';
const START_TIMEOUT_MS = 15000;

let broken = false; // Stockfish failed to start once in this tab: stop trying

function position(fen, moves) {
  const pos = new Chess(fen);
  for (const u of moves || []) {
    const m = pos.parseMove(u);
    if (m === null) throw new Error(`Bad move ${u}`);
    pos.makeMove(m);
  }
  return pos;
}

// SAN and normalised UCI for a principal variation.
function pvLine(pos, pv) {
  const san = [], uci = [];
  let made = 0;
  for (const u of pv) {
    const m = pos.parseMove(u);
    if (m === null) break;
    const legal = pos.legalMoves();
    if (!legal.includes(m)) break;
    san.push(pos.san(m, legal));
    uci.push(pos.uci(m));
    pos.makeMove(m);
    made++;
  }
  for (let i = 0; i < made; i++) pos.undoMove();
  return { san, uci };
}

// UCI scores are from the side to move. Convert to White's view and to MATE - plies.
function toScore(kind, value, whiteToMove) {
  let s;
  if (kind === 'mate') {
    if (value > 0) s = MATE - (2 * value - 1);
    else s = -(MATE - 2 * -value);
  } else s = value;
  return whiteToMove ? s : -s;
}

function parseInfo(line) {
  if (!line.startsWith('info ') || !line.includes(' pv ') || line.includes(' bound')) return null;
  const t = line.split(' ');
  const out = { depth: 0, nodes: 0, pv: [], multipv: 1 };
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth': out.depth = +t[++i]; break;
      case 'nodes': out.nodes = +t[++i]; break;
      case 'multipv': out.multipv = +t[++i]; break;
      case 'score': out.kind = t[++i]; out.value = +t[++i]; break;
      case 'pv': out.pv = t.slice(i + 1); i = t.length; break;
      default: break;
    }
  }
  return out.kind ? out : null;
}

export class StockfishClient {
  constructor() {
    this.worker = null;
    this.ready = null;      // Promise<boolean>: true when Stockfish answered
    this.fallback = null;   // EngineClient, if Stockfish is unavailable
    this.listener = null;   // current line handler
    this.idle = Promise.resolve(); // resolves when no search is running
    this.cancelCurrent = null;
    this.seq = 0;
  }

  _start() {
    if (this.ready) return this.ready;
    if (broken || typeof WebAssembly !== 'object') { this.ready = Promise.resolve(false); return this.ready; }
    this.ready = new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!ok) { broken = true; this.worker?.terminate(); this.worker = null; }
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), START_TIMEOUT_MS);
      try {
        this.worker = new Worker(ENGINE_URL);
      } catch { finish(false); return; }
      this.worker.onerror = () => finish(false);
      this.worker.onmessage = (e) => {
        const line = typeof e.data === 'string' ? e.data : '';
        if (!done) {
          if (line === 'uciok') {
            this.worker.postMessage('setoption name Hash value 32');
            this.worker.postMessage('isready');
          } else if (line === 'readyok') finish(true);
          return;
        }
        this.listener?.(line);
      };
      this.worker.postMessage('uci');
    });
    return this.ready;
  }

  _fallback() {
    this.fallback ??= new EngineClient();
    return this.fallback;
  }

  // Stops the running search, if any; its promise resolves to null.
  stop() {
    this.seq++;
    this.fallback?.stop();
    if (this.cancelCurrent) {
      const c = this.cancelCurrent;
      this.cancelCurrent = null;
      c();
    }
  }

  // One search: resolves with the last full info line and the best move.
  _go(fen, moves, { timeMs, depth }, onInfo) {
    const whiteToMove = position(fen, moves).turnColor() === 'w';
    const cmd = `position fen ${fen}${moves.length ? ' moves ' + moves.join(' ') : ''}`;
    const run = this.idle.then(() => new Promise((resolve) => {
      if (!this.worker) { resolve(null); return; }
      let last = null, second = null;
      let stopped = false;
      const finish = (bestmove) => {
        this.listener = null;
        this.cancelCurrent = null;
        resolve(stopped ? null : { last, second, bestmove });
      };
      this.cancelCurrent = () => { stopped = true; this.worker?.postMessage('stop'); };
      this.listener = (line) => {
        if (line.startsWith('bestmove')) { finish(line.split(' ')[1]); return; }
        const info = parseInfo(line);
        if (!info) return;
        const scored = { ...info, score: toScore(info.kind, info.value, whiteToMove) };
        if (info.multipv === 2) { second = scored; return; }
        if (info.multipv !== 1) return;
        last = scored;
        if (!stopped) onInfo?.(last);
      };
      this.worker.postMessage(cmd);
      this.worker.postMessage(`go movetime ${Math.round(timeMs)}${depth ? ` depth ${depth}` : ''}`);
    }));
    this.idle = run.then(() => {}, () => {});
    return run;
  }

  async analyze(fen, moves = [], opts = {}, onInfo) {
    this.stop();
    const my = ++this.seq;
    if (!(await this._start())) return this._fallback().analyze(fen, moves, opts, onInfo);
    if (my !== this.seq) return null;
    const pos = position(fen, moves);
    const st = pos.status();
    if (st.over) return null;
    const view = (info) => ({ depth: info.depth, score: info.score, nodes: info.nodes, ...pvLine(pos, info.pv) });
    const res = await this._go(fen, moves, { timeMs: opts.timeMs ?? 3000, depth: opts.depth }, (info) => {
      if (my === this.seq) onInfo?.(view(info));
    });
    if (!res || my !== this.seq) return null;
    const out = res.last ? view(res.last) : { depth: 0, score: 0, nodes: 0, san: [], uci: [] };
    return { ...out, best: res.bestmove && res.bestmove !== '(none)' ? out.uci[0] ?? res.bestmove : null };
  }

  // Whole-game review: one search per position, like the built-in worker's 'review'.
  async run(msg, onInfo) {
    if (msg.type !== 'review') return this._fallback().run(msg, onInfo);
    this.stop();
    const my = ++this.seq;
    if (!(await this._start())) return this._fallback().run(msg, onInfo);
    const { fen, moves, timeMs = 250 } = msg;
    const game = new Chess(fen);
    const evals = [], best = [], second = [], depthOf = [];
    // Two lines per position: the gap to the second choice tells "only moves" apart.
    this.worker.postMessage('setoption name MultiPV value 2');
    const total = moves.length + 1;
    for (let i = 0; i < total; i++) {
      if (my !== this.seq) return null;
      const st = game.status();
      let score, bestMove = null;
      if (st.over) {
        score = st.result === '1-0' ? MATE : st.result === '0-1' ? -MATE : 0;
      } else {
        const res = await this._go(fen, moves.slice(0, i), { timeMs, depth: msg.reviewDepth }, null);
        if (!res || my !== this.seq) return null;
        score = res.last ? res.last.score : 0;
        depthOf[i] = res.last?.depth ?? 0;
        // The second line from the final depth only; a stale shallow one would mislead.
        second[i] = res.second && res.last && res.second.depth >= res.last.depth - 1 ? res.second.score : null;
        if (res.bestmove && res.bestmove !== '(none)') {
          const m = game.parseMove(res.bestmove);
          bestMove = m === null ? null : game.uci(m);
        }
      }
      second[i] ??= null;
      evals.push(score);
      best.push(bestMove);
      onInfo?.({ type: 'info', i, total, score, best: bestMove });
      if (i < moves.length) {
        const m = game.parseMove(moves[i]);
        if (m === null) throw new Error(`Bad move ${moves[i]}`);
        game.makeMove(m);
      }
    }
    // Second look: a short search can misjudge a sharp position, and one bad
    // number is enough to call a good move a mistake. Re-search both sides of
    // every big swing with four times the time and keep the deeper answer.
    const wp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-3000, Math.min(3000, cp)))) - 1);
    const recheck = new Set();
    for (let i = 0; i + 1 < total; i++) {
      if (Math.abs(wp(evals[i]) - wp(evals[i + 1])) >= 20) { recheck.add(i); recheck.add(i + 1); }
    }
    for (const i of [...recheck].slice(0, 24)) {
      if (my !== this.seq) return null;
      const pos = position(fen, moves.slice(0, i));
      if (pos.status().over) continue;
      const res = await this._go(fen, moves.slice(0, i), { timeMs: timeMs * 4 }, null);
      if (!res || my !== this.seq) return null;
      if (!res.last || res.last.depth < (depthOf[i] ?? 0)) continue;
      evals[i] = res.last.score;
      second[i] = res.second && res.second.depth >= res.last.depth - 1 ? res.second.score : second[i];
      if (res.bestmove && res.bestmove !== '(none)') {
        const m = pos.parseMove(res.bestmove);
        if (m !== null) best[i] = pos.uci(m);
      }
    }
    this.worker?.postMessage('setoption name MultiPV value 1');
    return { type: 'done', evals, best, second };
  }

  destroy() {
    this.seq++;
    // Settle a running search before the worker goes away.
    this.cancelCurrent?.();
    this.listener?.('bestmove (none)');
    this.worker?.terminate();
    this.worker = null;
    this.fallback?.destroy();
    this.fallback = null;
  }
}
