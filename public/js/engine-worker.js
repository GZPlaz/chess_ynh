import { Chess } from '/shared/chess.js';
import { Engine, botMove } from '/shared/engine.js';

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
