import { Chess } from '/shared/chess.js';
import { Engine, botMove, MATE } from '/shared/engine.js';

const engine = new Engine(20);

function position(fen, moves) {
  const pos = new Chess(fen);
  for (const u of moves || []) {
    const m = pos.parseMove(u);
    if (m === null) throw new Error(`Bad move ${u}`);
    pos.makeMove(m);
  }
  return pos;
}

// SAN line for a principal variation, from the position it starts in.
function pvSan(pos, pv) {
  const out = [];
  let made = 0;
  for (const m of pv) {
    const legal = pos.legalMoves();
    if (!legal.includes(m)) break;
    out.push(pos.san(m, legal));
    pos.makeMove(m);
    made++;
  }
  const uci = [];
  for (let i = 0; i < made; i++) pos.undoMove();
  for (const m of pv.slice(0, made)) uci.push(pos.uci(m));
  return { san: out, uci };
}

self.onmessage = (e) => {
  const { id, type, fen, moves } = e.data;
  try {
    const pos = position(fen, moves);
    if (type === 'bot') {
      const m = botMove(engine, pos, e.data.bot);
      self.postMessage({ id, type: 'done', move: m == null ? null : pos.uci(m) });
      return;
    }
    if (type === 'review') {
      // Walk the game once, searching each position. Reusing one engine keeps
      // its transposition table warm between neighbouring positions.
      const game = new Chess(fen);
      const evals = [], best = [];
      const total = moves.length + 1;
      for (let i = 0; i < total; i++) {
        const st = game.status();
        let score, bestMove = null;
        if (st.over) {
          score = st.result === '1-0' ? MATE : st.result === '0-1' ? -MATE : 0;
        } else {
          const r = engine.search(game, { timeMs: e.data.timeMs ?? 250, depth: e.data.depth ?? 14, analysis: true });
          score = game.turn === 0 ? r.score : -r.score;
          bestMove = r.move == null ? null : game.uci(r.move);
        }
        evals.push(score);
        best.push(bestMove);
        self.postMessage({ id, type: 'info', i, total, score, best: bestMove });
        if (i < moves.length) {
          const m = game.parseMove(moves[i]);
          if (m === null) throw new Error(`Bad move ${moves[i]}`);
          game.makeMove(m);
        }
      }
      self.postMessage({ id, type: 'done', evals, best });
      return;
    }
    if (type === 'analyze') {
      const turnWhite = pos.turn === 0;
      const res = engine.search(pos, {
        timeMs: e.data.timeMs ?? 3000,
        depth: e.data.depth ?? 64,
        analysis: true,
        onInfo: (info) => {
          const line = pvSan(pos, info.pv);
          self.postMessage({ id, type: 'info', depth: info.depth, score: turnWhite ? info.score : -info.score, san: line.san, uci: line.uci, nodes: info.nodes });
        },
      });
      const line = pvSan(pos, res.pv || []);
      self.postMessage({
        id, type: 'done', depth: res.depth, best: res.move == null ? null : pos.uci(res.move),
        score: turnWhite ? res.score : -res.score, san: line.san, uci: line.uci, nodes: res.nodes,
      });
    }
  } catch (err) {
    self.postMessage({ id, type: 'error', message: err.message });
  }
};
