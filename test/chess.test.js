import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess, parsePgn, START_FEN } from '../shared/chess.js';

function perft(pos, depth) {
  if (depth === 0) return 1;
  const moves = pos.legalMoves();
  if (depth === 1) return moves.length;
  let n = 0;
  for (const m of moves) { pos.makeMove(m); n += perft(pos, depth - 1); pos.undoMove(); }
  return n;
}

// Reference counts from the Chess Programming Wiki perft results page.
const cases = [
  [START_FEN, [20, 400, 8902, 197281]],
  ['r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862]],
  ['8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238]],
  ['r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467]],
  ['rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379]],
  ['r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890]],
];

for (const [fen, counts] of cases) {
  test(`perft ${fen.split(' ')[0]}`, () => {
    const pos = new Chess(fen);
    const hash = [pos.hashLo, pos.hashHi];
    counts.forEach((c, i) => assert.equal(perft(pos, i + 1), c, `depth ${i + 1}`));
    assert.deepEqual([pos.hashLo, pos.hashHi], hash, 'hash restored');
    assert.equal(pos.fen(), new Chess(fen).fen());
  });
}

test('incremental hash matches recomputed hash', () => {
  const g = new Chess();
  for (const mv of ['e4', 'd5', 'exd5', 'c6', 'dxc6', 'Nf6', 'cxb7', 'e5', 'bxa8=Q', 'Bc5', 'Nf3', 'O-O', 'd4', 'exd4', 'c4', 'dxc3']) {
    assert.ok(g.move(mv), mv);
    const copy = new Chess(g.fen());
    assert.equal(g.hashLo, copy.hashLo, `after ${mv}`);
    assert.equal(g.hashHi, copy.hashHi, `after ${mv}`);
  }
});

test('SAN, checkmate and disambiguation', () => {
  const g = new Chess();
  for (const mv of ['f3', 'e5', 'g4']) g.move(mv);
  const info = g.move('Qh4');
  assert.equal(info.san, 'Qh4#');
  assert.deepEqual(g.status(), { over: true, result: '0-1', reason: 'checkmate' });
  const d = new Chess('4k3/8/8/8/8/8/6K1/R6R w - - 0 1');
  assert.equal(d.move('a1d1').san, 'Rad1');
  const e = new Chess('4k3/8/8/2N3N1/8/8/8/4K3 w - - 0 1');
  assert.equal(e.move('Nge4').san, 'Nge4');
  const f = new Chess('7k/8/8/1Q6/8/1Q1Q4/8/4K3 w - - 0 1');
  assert.equal(f.move('Qb3c4').san, 'Qb3c4');
});

test('draw detection', () => {
  const g = new Chess();
  for (const mv of ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1']) g.move(mv);
  assert.equal(g.status().over, false);
  g.move('Ng8');
  assert.equal(g.status().reason, 'threefold repetition');
  assert.equal(new Chess('8/8/8/4k3/8/8/2B5/4K3 w - - 0 1').status().reason, 'insufficient material');
  assert.equal(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').status().reason, 'stalemate');
});

test('en passant, castling, promotion via UCI', () => {
  const g = new Chess();
  for (const mv of ['e2e4', 'a7a6', 'e4e5', 'd7d5']) g.move(mv);
  assert.equal(g.fen().split(' ')[3], 'd6');
  assert.equal(g.move('e5d6').san, 'exd6');
  const c = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  assert.equal(c.move('e1g1').san, 'O-O');
  assert.equal(c.move('O-O-O').san, 'O-O-O');
  const p = new Chess('8/P6k/8/8/8/8/8/K7 w - - 0 1');
  assert.equal(p.move('a7a8n').san, 'a8=N');
});

test('PGN round trip', () => {
  const g = new Chess();
  ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O'].forEach((m) => g.move(m));
  const pgn = g.pgn({ White: 'a', Black: 'b' });
  const { game } = parsePgn(pgn + '\n');
  assert.equal(game.fen(), g.fen());
  const { game: g2 } = parsePgn('1. e4 {best by test} e5 (1... c5 2. Nf3) 2. Nf3 $1 Nc6 *');
  assert.equal(g2.sanHistory.join(' '), 'e4 e5 Nf3 Nc6');
});
