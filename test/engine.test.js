import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../shared/chess.js';
import { Engine, MATE, formatScore } from '../shared/engine.js';

const engine = new Engine(16);

test('finds mate in one', () => {
  const pos = new Chess('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
  const r = engine.search(pos, { depth: 4, timeMs: 3000 });
  assert.equal(pos.uci(r.move), 'd1d8');
  assert.equal(formatScore(r.score, true), 'M1');
});

test('finds mate in two', () => {
  // Classic: 1. Qxh7+? no — use a simple ladder mate.
  const pos = new Chess('7k/8/8/8/8/8/R7/1R4K1 w - - 0 1');
  const r = engine.search(pos, { depth: 6, timeMs: 5000 });
  assert.ok(r.score > MATE - 10, `score ${r.score}`);
});

test('wins a hanging queen', () => {
  const pos = new Chess('rnb1kbnr/pppp1ppp/8/4p1q1/3P4/2N5/PPP1PPPP/R1BQKBNR w KQkq - 0 1');
  const r = engine.search(pos, { depth: 4, timeMs: 3000 });
  assert.equal(pos.uci(r.move), 'c1g5');
});

test('position is restored after search', () => {
  const pos = new Chess();
  pos.move('e4'); pos.move('e5');
  const fen = pos.fen();
  engine.search(pos, { depth: 5, timeMs: 1000 });
  assert.equal(pos.fen(), fen);
  assert.equal(pos.histLo.length, 3);
});

test('reaches a reasonable depth in one second', () => {
  const pos = new Chess('r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4');
  let depth = 0;
  const t = Date.now();
  const r = engine.search(pos, { timeMs: 1000, onInfo: (i) => { depth = i.depth; } });
  console.log(`depth ${depth}, nodes ${r.nodes}, ${Date.now() - t}ms, best ${pos.san(r.move)}`);
  assert.ok(depth >= 5);
});
