'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io } = require('socket.io-client');
const { Scoreboard } = require('../src/scoreboard');
const { createServer } = require('../src/server');

test('set adds or replaces (case-insensitive) and ranks with ties', () => {
  const b = new Scoreboard();
  b.set('Ava', 10); b.set('ben', 7); b.set('Cy', 10); b.set('Dee', 3);
  b.set('BEN', 12);
  assert.deepEqual(b.ranking().map((r) => [r.rank, r.name, r.score]), [
    [1, 'BEN', 12], [2, 'Ava', 10], [2, 'Cy', 10], [4, 'Dee', 3],
  ]);
  b.add('dee', -5);
  assert.equal(b.ranking().at(-1).score, -2);
  b.remove('cy');
  assert.equal(b.ranking().length, 3);
  assert.throws(() => b.set('', 1), /name/);
  assert.throws(() => b.set('Ed', 'abc'), /number/);
  assert.throws(() => b.set('Ed', ''), /score/);
  assert.throws(() => b.rename('Ava', 'ben'), /already/);
  b.rename('Ava', 'Ava B');
  assert.ok(b.ranking().some((r) => r.name === 'Ava B'));
  const copy = new Scoreboard({ state: JSON.parse(JSON.stringify(b)) });
  assert.deepEqual(copy.publicState(), b.publicState());
});

test('admin updates reach the leaderboard live; game state is untouched', async (t) => {
  const s = createServer({ port: 0, persist: false, hostKey: 'elf' });
  const port = await s.listen();
  const url = `http://localhost:${port}`;
  const socks = [];
  const connect = () => { const c = io(url, { transports: ['websocket'], forceNew: true }); socks.push(c); return c; };
  const call = (c, ev, p = {}) => new Promise((r) => c.emit(ev, p, r));
  const next = (c, ev, pred = () => true) => new Promise((r) => { const h = (v) => { if (pred(v)) { c.off(ev, h); r(v); } }; c.on(ev, h); });
  t.after(async () => { socks.forEach((c) => c.close()); await s.close(); });

  for (const p of ['/scores', '/scores/admin']) assert.equal((await fetch(url + p)).status, 200);

  const tv = connect();
  const empty = next(tv, 'scores');
  tv.emit('scores:watch');
  assert.deepEqual((await empty).rows, []);

  const admin = connect();
  assert.equal((await call(admin, 'scores:set', { name: 'Ava', score: 5 })).ok, false);
  assert.equal((await call(admin, 'scores:auth', { key: 'nope' })).ok, false);
  assert.ok((await call(admin, 'scores:auth', { key: 'elf' })).ok);

  const shown = next(tv, 'scores', (v) => v.rows.length === 2);
  await call(admin, 'scores:set', { name: 'Ava', score: 5 });
  await call(admin, 'scores:set', { name: 'Ben', score: '8' });
  assert.deepEqual((await shown).rows.map((r) => r.name), ['Ben', 'Ava']);

  const bumped = next(tv, 'scores', (v) => v.rows[0].name === 'Ava');
  await call(admin, 'scores:add', { name: 'ava', delta: 4 });
  assert.equal((await bumped).rows[0].score, 9);

  const titled = next(tv, 'scores', (v) => v.title === 'Gingerbread Contest');
  await call(admin, 'scores:title', { title: 'Gingerbread Contest' });
  await titled;

  assert.equal(s.game.players.size, 0);
  const cleared = next(tv, 'scores', (v) => v.rows.length === 0);
  await call(admin, 'scores:reset');
  await cleared;
});

test('scores persist to their own file', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scores-'));
  const s = createServer({ port: 0, dataDir, hostKey: 'elf' });
  s.scoreboard.set('Ava', 3);
  const port = await s.listen();
  const c = io(`http://localhost:${port}`, { transports: ['websocket'], forceNew: true });
  const call = (ev, p = {}) => new Promise((r) => c.emit(ev, p, r));
  await call('scores:auth', { key: 'elf' });
  await call('scores:set', { name: 'Ben', score: 4 });
  c.close();
  await s.close();
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'scores.json'), 'utf8'));
  assert.deepEqual(saved.entries.map((e) => e.name).sort(), ['Ava', 'Ben']);
  const s2 = createServer({ port: 0, dataDir });
  assert.equal(s2.scoreboard.ranking()[0].name, 'Ben');
  await s2.close().catch(() => {});
});
