import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { GameManager, FIRST_MOVE_MS } from '../server/games.js';
import { getRating } from '../server/ratings.js';

function setup() {
  const db = openDb(':memory:');
  const add = (u) => Number(db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, 0)').run(u, 'x').lastInsertRowid);
  const a = { id: add('white'), username: 'white' }, b = { id: add('black'), username: 'black' };
  let t = 1_000_000;
  const gm = new GameManager(db, { now: () => t });
  return { db, gm, a, b, advance: (ms) => { t += ms; }, now: () => t };
}

test('clocks: increment, flag fall and Elo', () => {
  const { db, gm, a, b, advance } = setup();
  const g = gm.create({ whiteId: a.id, blackId: b.id, initialMs: 60000, incrementMs: 1000, rated: true });
  gm.move(g, a, 'e2e4', 0);
  advance(5000);
  gm.move(g, b, 'e7e5', 1); // clocks start after both first moves
  assert.deepEqual([g.clock.w, g.clock.b], [60000, 60000]);
  advance(3000);
  gm.move(g, a, 'g1f3', 2);
  assert.equal(g.clock.w, 58000); // 60s - 3s + 1s
  advance(61000);
  assert.equal(gm.checkTime(g), true);
  assert.equal(g.result, '1-0');
  assert.equal(g.reason, 'timeout');
  assert.equal(getRating(db, a.id, g.ratingKey).rating, 1220);
  gm.shutdown();
});

test('first move window aborts the game', () => {
  const { gm, a, b, advance } = setup();
  const g = gm.create({ whiteId: a.id, blackId: b.id, initialMs: 180000, incrementMs: 0, rated: true });
  advance(FIRST_MOVE_MS + 1);
  assert.equal(gm.checkTime(g), true);
  assert.equal(g.status, 'aborted');
  gm.shutdown();
});

test('flagging against a queen loses', () => {
  const { gm, a, b, advance } = setup();
  const g = gm.create({ whiteId: a.id, blackId: b.id, initialMs: 60000, incrementMs: 0, rated: false });
  // Fake an endgame: white K+Q vs black lone K, black to move and out of time.
  g.chess.load('7k/8/8/8/8/8/8/KQ6 w - - 0 1');
  gm.move(g, a, 'b1c1', 0); gm.move(g, b, 'h8g8', 1); gm.move(g, a, 'c1d1', 2);
  advance(60001);
  gm.checkTime(g);
  assert.equal(g.result, '1-0');
  assert.equal(g.reason, 'timeout');
  gm.shutdown();
});

test('white flags while black has only a king: draw', () => {
  const { gm, a, b, advance } = setup();
  const g = gm.create({ whiteId: a.id, blackId: b.id, initialMs: 60000, incrementMs: 0, rated: false });
  g.chess.load('7k/8/8/8/8/8/8/KQ6 w - - 0 1');
  gm.move(g, a, 'b1c1', 0); gm.move(g, b, 'h8g8', 1);
  advance(60001);
  gm.checkTime(g);
  assert.equal(g.result, '1/2-1/2');
  assert.equal(g.reason, 'timeout vs insufficient material');
  gm.shutdown();
});
