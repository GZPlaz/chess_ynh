// Worker thread: measures how accurately one side played a game, using the
// built-in engine. Runs off the main thread so live games are not slowed.

import { parentPort } from 'node:worker_threads';
import { Chess, START_FEN } from '../shared/chess.js';
import { Engine, MATE } from '../shared/engine.js';

const engine = new Engine(16);
const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const toCp = (s) => (Math.abs(s) > MATE - 200 ? (s > 0 ? 10000 : -10000) : Math.max(-3000, Math.min(3000, s)));

function measure({ moves, color, timeMs = 150 }) {
  const pos = new Chess(START_FEN);
  // Score of every position from White's point of view.
  const evals = [];
  for (let i = 0; i <= moves.length; i++) {
    const st = pos.status();
    if (st.over) evals.push(st.result === '1-0' ? MATE : st.result === '0-1' ? -MATE : 0);
    else {
      const r = engine.search(pos, { timeMs, depth: 14, analysis: true });
      evals.push(pos.turn === 0 ? r.score : -r.score);
    }
    if (i < moves.length) pos.move(moves[i]);
  }
  const accs = [];
  let cpLoss = 0;
  for (let i = 0; i < moves.length; i++) {
    const mover = i % 2 === 0 ? 'w' : 'b';
    if (mover !== color) continue;
    const sign = mover === 'w' ? 1 : -1;
    const before = sign * toCp(evals[i]), after = sign * toCp(evals[i + 1]);
    const drop = Math.max(0, winPct(before) - winPct(after));
    accs.push(Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669)));
    cpLoss += Math.max(0, Math.min(1000, before - after));
  }
  const n = accs.length;
  return {
    moves: n,
    accuracy: n ? accs.reduce((a, b) => a + b, 0) / n : 0,
    acpl: n ? cpLoss / n : 0,
  };
}

parentPort.on('message', (job) => {
  try { parentPort.postMessage({ id: job.id, ok: true, ...measure(job) }); }
  catch (e) { parentPort.postMessage({ id: job.id, ok: false, error: e.message }); }
});
