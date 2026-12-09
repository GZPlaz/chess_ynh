// A small alpha-beta engine: iterative deepening, transposition table,
// quiescence search, null-move pruning, late move reductions, killer and
// history move ordering, tapered piece-square evaluation.
// Weaker bots are made by limiting depth and adding evaluation noise.

import {
  WHITE, BLACK, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  moveFrom, moveTo, movePromo, moveFlag, FLAG_EP, FLAG_CASTLE,
} from './chess.js';

export const MATE = 30000;
const INF = 32000;

// Tables are written as seen from white, rank 8 first.
const PST_SRC = {
  [PAWN]: [
     0,  0,  0,  0,  0,  0,  0,  0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
     5,  5, 10, 25, 25, 10,  5,  5,
     0,  0,  0, 20, 20,  0,  0,  0,
     5, -5,-10,  0,  0,-10, -5,  5,
     5, 10, 10,-20,-20, 10, 10,  5,
     0,  0,  0,  0,  0,  0,  0,  0],
  [KNIGHT]: [
    -50,-40,-30,-30,-30,-30,-40,-50,
    -40,-20,  0,  0,  0,  0,-20,-40,
    -30,  0, 10, 15, 15, 10,  0,-30,
    -30,  5, 15, 20, 20, 15,  5,-30,
    -30,  0, 15, 20, 20, 15,  0,-30,
    -30,  5, 10, 15, 15, 10,  5,-30,
    -40,-20,  0,  5,  5,  0,-20,-40,
    -50,-40,-30,-30,-30,-30,-40,-50],
  [BISHOP]: [
    -20,-10,-10,-10,-10,-10,-10,-20,
    -10,  0,  0,  0,  0,  0,  0,-10,
    -10,  0,  5, 10, 10,  5,  0,-10,
    -10,  5,  5, 10, 10,  5,  5,-10,
    -10,  0, 10, 10, 10, 10,  0,-10,
    -10, 10, 10, 10, 10, 10, 10,-10,
    -10,  5,  0,  0,  0,  0,  5,-10,
    -20,-10,-10,-10,-10,-10,-10,-20],
  [ROOK]: [
     0,  0,  0,  0,  0,  0,  0,  0,
     5, 10, 10, 10, 10, 10, 10,  5,
    -5,  0,  0,  0,  0,  0,  0, -5,
    -5,  0,  0,  0,  0,  0,  0, -5,
    -5,  0,  0,  0,  0,  0,  0, -5,
    -5,  0,  0,  0,  0,  0,  0, -5,
    -5,  0,  0,  0,  0,  0,  0, -5,
     0,  0,  0,  5,  5,  0,  0,  0],
  [QUEEN]: [
    -20,-10,-10, -5, -5,-10,-10,-20,
    -10,  0,  0,  0,  0,  0,  0,-10,
    -10,  0,  5,  5,  5,  5,  0,-10,
     -5,  0,  5,  5,  5,  5,  0, -5,
      0,  0,  5,  5,  5,  5,  0, -5,
    -10,  5,  5,  5,  5,  5,  0,-10,
    -10,  0,  5,  0,  0,  0,  0,-10,
    -20,-10,-10, -5, -5,-10,-10,-20],
  [KING]: [
    -30,-40,-40,-50,-50,-40,-40,-30,
    -30,-40,-40,-50,-50,-40,-40,-30,
    -30,-40,-40,-50,-50,-40,-40,-30,
    -30,-40,-40,-50,-50,-40,-40,-30,
    -20,-30,-30,-40,-40,-30,-30,-20,
    -10,-20,-20,-20,-20,-20,-20,-10,
     20, 20,  0,  0,  0,  0, 20, 20,
     20, 30, 10,  0,  0, 10, 30, 20],
};
const KING_EG_SRC = [
  -50,-40,-30,-20,-20,-30,-40,-50,
  -30,-20,-10,  0,  0,-10,-20,-30,
  -30,-10, 20, 30, 30, 20,-10,-30,
  -30,-10, 30, 40, 40, 30,-10,-30,
  -30,-10, 30, 40, 40, 30,-10,-30,
  -30,-10, 20, 30, 30, 20,-10,-30,
  -30,-30,  0,  0,  0,  0,-30,-30,
  -50,-30,-30,-30,-30,-30,-30,-50];
const PAWN_EG_SRC = [
    0,  0,  0,  0,  0,  0,  0,  0,
   90, 90, 90, 90, 90, 90, 90, 90,
   55, 55, 55, 55, 55, 55, 55, 55,
   30, 30, 30, 30, 30, 30, 30, 30,
   15, 15, 15, 15, 15, 15, 15, 15,
    5,  5,  5,  5,  5,  5,  5,  5,
    0,  0,  0,  0,  0,  0,  0,  0,
    0,  0,  0,  0,  0,  0,  0,  0];

const MG_VALUE = [0, 100, 320, 330, 500, 900, 0];
const EG_VALUE = [0, 120, 300, 320, 520, 930, 0];
const PHASE_INC = [0, 0, 1, 1, 2, 4, 0];

// Index [piece code (type|color)][0x88 square] -> score from white's view
const MG = [], EG = [];
for (let p = 0; p < 16; p++) { MG.push(new Int16Array(128)); EG.push(new Int16Array(128)); }
for (let type = PAWN; type <= KING; type++) {
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) continue;
    const rank = sq >> 4, file = sq & 7;
    const wIdx = (7 - rank) * 8 + file;
    const bIdx = rank * 8 + file;
    const mgT = PST_SRC[type], egT = type === KING ? KING_EG_SRC : type === PAWN ? PAWN_EG_SRC : PST_SRC[type];
    MG[type | WHITE][sq] = MG_VALUE[type] + mgT[wIdx];
    EG[type | WHITE][sq] = EG_VALUE[type] + egT[wIdx];
    MG[type | BLACK][sq] = -(MG_VALUE[type] + mgT[bIdx]);
    EG[type | BLACK][sq] = -(EG_VALUE[type] + egT[bIdx]);
  }
}

const ORDER_VALUE = [0, 1, 3, 3, 5, 9, 20];

export function evaluate(pos, noise = 0, seed = 0) {
  const b = pos.board;
  let mg = 0, eg = 0, phase = 0;
  let wBishops = 0, bBishops = 0, wMat = 0, bMat = 0, wPawns = 0, bPawns = 0;
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) { sq += 7; continue; }
    const p = b[sq];
    if (!p) continue;
    mg += MG[p][sq];
    eg += EG[p][sq];
    const t = p & 7;
    phase += PHASE_INC[t];
    if (p & BLACK) { if (t === BISHOP) bBishops++; if (t === PAWN) bPawns++; else bMat += MG_VALUE[t]; }
    else { if (t === BISHOP) wBishops++; if (t === PAWN) wPawns++; else wMat += MG_VALUE[t]; }
  }
  if (wBishops >= 2) { mg += 30; eg += 45; }
  if (bBishops >= 2) { mg -= 30; eg -= 45; }
  if (phase > 24) phase = 24;
  let score = ((mg * phase) + (eg * (24 - phase))) / 24;

  // Mop-up: with a winning material edge and no pawns left for the
  // defender, drive the lone king to the edge and bring ours closer.
  const diff = (wMat + wPawns * 100) - (bMat + bPawns * 100);
  if (Math.abs(diff) >= 300 && phase <= 8) {
    const strongWhite = diff > 0;
    const wk = pos.kings[0], bk = pos.kings[1];
    const loser = strongWhite ? bk : wk, winner = strongWhite ? wk : bk;
    const lf = loser & 7, lr = loser >> 4;
    const centerDist = Math.max(3 - lf, lf - 4) + Math.max(3 - lr, lr - 4);
    const kingDist = Math.abs((wk & 7) - (bk & 7)) + Math.abs((wk >> 4) - (bk >> 4));
    void winner;
    const bonus = centerDist * 10 + (14 - kingDist) * 4;
    score += strongWhite ? bonus : -bonus;
  }

  if (noise) {
    let h = (pos.hashLo ^ seed) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    score += (h % (2 * noise + 1)) - noise;
  }
  score = Math.round(score);
  return pos.turn === WHITE ? score : -score;
}

class StopSearch extends Error {}

export class Engine {
  constructor(ttBits = 19) {
    this.ttSize = 1 << ttBits;
    this.ttMask = this.ttSize - 1;
    this.ttKey = new Uint32Array(this.ttSize);
    this.ttMove = new Int32Array(this.ttSize);
    this.ttScore = new Int16Array(this.ttSize);
    this.ttDepth = new Int8Array(this.ttSize);
    this.ttFlag = new Uint8Array(this.ttSize); // 0 empty, 1 exact, 2 lower, 3 upper
    this.history = new Int32Array(128 * 128);
    this.killers = [];
  }

  clear() {
    this.ttKey.fill(0); this.ttFlag.fill(0); this.history.fill(0);
  }

  // opts: { depth, timeMs, noise, seed, onInfo(info) }
  search(pos, opts = {}) {
    const maxDepth = opts.depth ?? 64;
    const timeMs = opts.timeMs ?? 2000;
    this.noise = opts.noise ?? 0;
    this.seed = opts.seed ?? 0;
    this.deadline = Date.now() + timeMs;
    this.nodes = 0;
    this.stopped = false;
    this.killers = Array.from({ length: 128 }, () => [0, 0]);
    this.history.fill(0);
    this.rootPly = pos.histLo.length;

    const legal = pos.legalMoves();
    if (legal.length === 0) return { move: null, score: pos.inCheck() ? -MATE : 0, depth: 0, pv: [], nodes: 0 };
    let best = { move: legal[0], score: 0, depth: 0, pv: [legal[0]] };
    if (legal.length === 1 && !opts.analysis) {
      return { ...best, score: evaluate(pos), nodes: 1 };
    }
    for (let depth = 1; depth <= maxDepth; depth++) {
      try {
        const score = this.negamax(pos, depth, -INF, INF, 0, true);
        const pv = this.extractPv(pos, depth);
        if (pv.length) best = { move: pv[0], score, depth, pv };
        if (opts.onInfo) opts.onInfo({ depth, score, pv, nodes: this.nodes, ms: timeMs - (this.deadline - Date.now()) });
        if (Math.abs(score) > MATE - 200 && depth > 2) break; // found a forced mate
      } catch (e) {
        if (e instanceof StopSearch) break;
        throw e;
      }
      if (Date.now() > this.deadline - (timeMs * 0.45)) break; // not enough time for another iteration
    }
    return { ...best, nodes: this.nodes };
  }

  extractPv(pos, maxLen) {
    const pv = [];
    const seen = new Set();
    for (let i = 0; i < maxLen; i++) {
      const idx = pos.hashLo & this.ttMask;
      if (this.ttFlag[idx] === 0 || this.ttKey[idx] !== pos.hashHi) break;
      const m = this.ttMove[idx];
      if (!m || !pos.legalMoves().includes(m)) break;
      const key = pos.hashLo + ':' + pos.hashHi;
      if (seen.has(key)) break;
      seen.add(key);
      pv.push(m);
      pos.makeMove(m);
    }
    for (let i = 0; i < pv.length; i++) pos.undoMove();
    return pv;
  }

  checkTime() {
    if ((this.nodes & 2047) === 0 && Date.now() > this.deadline) {
      this.stopped = true;
      throw new StopSearch();
    }
  }

  isDraw(pos, ply) {
    if (pos.halfmove >= 100) return true;
    // repetition inside the search counts as a draw on first recurrence
    const n = pos.histLo.length - 1;
    const lo = pos.hashLo, hi = pos.hashHi;
    const limit = Math.max(0, n - pos.halfmove);
    let count = 0;
    for (let i = n - 2; i >= limit; i -= 2) {
      if (pos.histLo[i] === lo && pos.histHi[i] === hi) {
        if (i >= this.rootPly - 1) return true;
        count++;
        if (count >= 2) return true;
      }
    }
    void ply;
    return false;
  }

  scoreMoves(pos, moves, ttMove, ply) {
    const b = pos.board;
    const scores = new Int32Array(moves.length);
    const k = this.killers[ply] || [0, 0];
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m === ttMove) { scores[i] = 1e9; continue; }
      const to = moveTo(m), from = moveFrom(m);
      const victim = moveFlag(m) & FLAG_EP ? PAWN : (b[to] & 7);
      const promo = movePromo(m);
      if (victim || promo) {
        scores[i] = 1e8 + ORDER_VALUE[victim] * 100 - ORDER_VALUE[b[from] & 7] + (promo === QUEEN ? 5000 : 0);
      } else if (m === k[0]) scores[i] = 9e7;
      else if (m === k[1]) scores[i] = 8e7;
      else scores[i] = this.history[from * 128 + to];
    }
    return scores;
  }

  negamax(pos, depth, alpha, beta, ply, nullOk) {
    this.nodes++;
    this.checkTime();
    const isPv = beta - alpha > 1;
    if (ply > 0) {
      if (this.isDraw(pos, ply) || pos.insufficientMaterial()) return 0;
      // mate distance pruning
      const ma = Math.max(alpha, -MATE + ply), mb = Math.min(beta, MATE - ply - 1);
      if (ma >= mb) return ma;
    }
    const inCheck = pos.inCheck();
    if (inCheck) depth++;
    if (depth <= 0) return this.quiesce(pos, alpha, beta, ply);
    if (ply >= 100) return evaluate(pos, this.noise, this.seed);

    const idx = pos.hashLo & this.ttMask;
    let ttMove = 0;
    if (this.ttFlag[idx] && this.ttKey[idx] === pos.hashHi) {
      ttMove = this.ttMove[idx];
      if (ply > 0 && this.ttDepth[idx] >= depth && !isPv) {
        let s = this.ttScore[idx];
        if (s > MATE - 200) s -= ply; else if (s < -MATE + 200) s += ply;
        const f = this.ttFlag[idx];
        if (f === 1) return s;
        if (f === 2 && s >= beta) return s;
        if (f === 3 && s <= alpha) return s;
      }
    }

    const us = pos.turn;
    if (nullOk && !inCheck && !isPv && depth >= 3 && this.hasPieces(pos, us)) {
      const staticEval = evaluate(pos, this.noise, this.seed);
      if (staticEval >= beta) {
        pos.makeNull();
        const R = depth > 6 ? 3 : 2;
        let s;
        try { s = -this.negamax(pos, depth - 1 - R, -beta, -beta + 1, ply + 1, false); }
        finally { pos.undoNull(); }
        if (s >= beta) return s > MATE - 200 ? beta : s;
      }
    }

    const moves = pos.generate([]);
    const scores = this.scoreMoves(pos, moves, ttMove, ply);
    let bestScore = -INF, bestMove = 0, legalCount = 0;
    const origAlpha = alpha;
    for (let i = 0; i < moves.length; i++) {
      // selection sort step
      let bi = i;
      for (let j = i + 1; j < moves.length; j++) if (scores[j] > scores[bi]) bi = j;
      if (bi !== i) {
        const tm = moves[i]; moves[i] = moves[bi]; moves[bi] = tm;
        const ts = scores[i]; scores[i] = scores[bi]; scores[bi] = ts;
      }
      const m = moves[i];
      const isCapture = pos.board[moveTo(m)] !== 0 || (moveFlag(m) & FLAG_EP) || movePromo(m);
      pos.makeMove(m);
      if (pos.isAttacked(pos.kings[us >> 3], us ^ BLACK)) { pos.undoMove(); continue; }
      legalCount++;
      let s;
      try {
        if (legalCount === 1) {
          s = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1, true);
        } else {
          let reduction = 0;
          if (depth >= 3 && legalCount > 3 && !isCapture && !inCheck && !(moveFlag(m) & FLAG_CASTLE) && !pos.inCheck()) {
            reduction = legalCount > 8 ? 2 : 1;
          }
          s = -this.negamax(pos, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true);
          if (s > alpha && reduction) s = -this.negamax(pos, depth - 1, -alpha - 1, -alpha, ply + 1, true);
          if (s > alpha && s < beta) s = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1, true);
        }
      } finally {
        pos.undoMove();
      }
      if (s > bestScore) {
        bestScore = s; bestMove = m;
        if (s > alpha) {
          alpha = s;
          if (s >= beta) {
            if (!isCapture) {
              const k = this.killers[ply];
              if (k && k[0] !== m) { k[1] = k[0]; k[0] = m; }
              this.history[moveFrom(m) * 128 + moveTo(m)] += depth * depth;
            }
            break;
          }
        }
      }
    }
    if (legalCount === 0) return inCheck ? -MATE + ply : 0;

    let store = bestScore;
    if (store > MATE - 200) store += ply; else if (store < -MATE + 200) store -= ply;
    this.ttKey[idx] = pos.hashHi;
    this.ttMove[idx] = bestMove;
    this.ttScore[idx] = store;
    this.ttDepth[idx] = depth;
    this.ttFlag[idx] = bestScore >= beta ? 2 : bestScore > origAlpha ? 1 : 3;
    return bestScore;
  }

  hasPieces(pos, side) {
    const b = pos.board;
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      const p = b[sq];
      if (p && (p & BLACK) === side) {
        const t = p & 7;
        if (t !== PAWN && t !== KING) return true;
      }
    }
    return false;
  }

  quiesce(pos, alpha, beta, ply) {
    this.nodes++;
    this.checkTime();
    const stand = evaluate(pos, this.noise, this.seed);
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
    if (ply >= 100) return stand;
    const moves = pos.generate([], true);
    const scores = this.scoreMoves(pos, moves, 0, ply);
    const us = pos.turn;
    let best = stand;
    for (let i = 0; i < moves.length; i++) {
      let bi = i;
      for (let j = i + 1; j < moves.length; j++) if (scores[j] > scores[bi]) bi = j;
      if (bi !== i) {
        const tm = moves[i]; moves[i] = moves[bi]; moves[bi] = tm;
        const ts = scores[i]; scores[i] = scores[bi]; scores[bi] = ts;
      }
      const m = moves[i];
      // delta pruning
      const victim = moveFlag(m) & FLAG_EP ? PAWN : (pos.board[moveTo(m)] & 7);
      if (!movePromo(m) && stand + MG_VALUE[victim] + 200 < alpha) continue;
      pos.makeMove(m);
      if (pos.isAttacked(pos.kings[us >> 3], us ^ BLACK)) { pos.undoMove(); continue; }
      let s;
      try { s = -this.quiesce(pos, -beta, -alpha, ply + 1); }
      finally { pos.undoMove(); }
      if (s > best) {
        best = s;
        if (s > alpha) { alpha = s; if (s >= beta) break; }
      }
    }
    return best;
  }
}

// Score as text from white's point of view: "+1.35", "-0.20", "M3", "-M2"
export function formatScore(score, turnIsWhite) {
  const s = turnIsWhite ? score : -score;
  if (Math.abs(s) > MATE - 200) {
    const plies = MATE - Math.abs(s);
    const moves = Math.ceil(plies / 2);
    return (s > 0 ? 'M' : '-M') + moves;
  }
  return (s > 0 ? '+' : '') + (s / 100).toFixed(2);
}

// Picks a move for a bot profile. Returns a move integer.
export function botMove(engine, pos, bot, rng = Math.random) {
  const legal = pos.legalMoves();
  if (!legal.length) return null;
  if (bot.blunder && rng() < bot.blunder) {
    // A "human" slip: a random move, slightly preferring captures and checks.
    const weighted = [];
    for (const m of legal) {
      const cap = pos.board[moveTo(m)] !== 0;
      weighted.push(m);
      if (cap) weighted.push(m, m);
    }
    return weighted[Math.floor(rng() * weighted.length)];
  }
  const res = engine.search(pos, {
    depth: bot.depth,
    timeMs: bot.timeMs ?? 1500,
    noise: bot.noise ?? 0,
    seed: Math.floor(rng() * 0xffffffff),
  });
  return res.move ?? legal[0];
}
