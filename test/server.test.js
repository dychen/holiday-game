'use strict';
// End-to-end over real sockets: two phones and a TV.
const test = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
const { createServer } = require('../src/server');

test('phones and TV stay in sync in real time', async (t) => {
  const s = createServer({ port: 0, persist: false, hostKey: 'elf' });
  const port = await s.listen();
  const url = `http://localhost:${port}`;
  const socks = [];
  const connect = () => { const c = io(url, { transports: ['websocket'], forceNew: true }); socks.push(c); return c; };
  const call = (c, ev, p = {}) => new Promise((r) => c.emit(ev, p, r));
  const next = (c, ev, pred = () => true) => new Promise((r) => { const h = (v) => { if (pred(v)) { c.off(ev, h); r(v); } }; c.on(ev, h); });
  t.after(async () => { socks.forEach((c) => c.close()); await s.close(); });

  const tv = connect();
  const firstBoard = next(tv, 'board');
  tv.emit('tv');
  assert.equal((await firstBoard).playerCount, 0);

  const ava = connect(); const ben = connect();
  const avaJoined = await call(ava, 'join', { name: 'Ava' });
  assert.ok(avaJoined.ok && avaJoined.secret);
  const avaPaired = next(ava, 'me', (v) => v.target === 'Ben');
  await call(ben, 'join', { name: 'Ben' });
  const av = await avaPaired;
  assert.ok(av.word);

  // Ben says Ava's word -> Ben taps "You got me" -> Ava scores, TV updates.
  const boardAfter = next(tv, 'board', (b) => b.top[0]?.name === 'Ava' && b.top[0].points === 1);
  const res = await call(ben, 'gotMe');
  assert.equal(res.hunter, 'Ava');
  await boardAfter;

  // Reconnect with the saved secret on a "new" phone tab.
  const ava2 = connect();
  const view = next(ava2, 'me');
  assert.equal((await call(ava2, 'hello', { secret: avaJoined.secret })).known, true);
  assert.equal((await view).points, 1);

  // Host toggle flips the TV into points-per-hour.
  const host = connect();
  assert.equal((await call(host, 'host:auth', { key: 'nope' })).ok, false);
  assert.equal((await call(host, 'host:mode', { mode: 'perHour' })).ok, false);
  assert.ok((await call(host, 'host:auth', { key: 'elf' })).ok);
  const perHour = next(tv, 'board', (b) => b.rankMode === 'perHour');
  await call(host, 'host:mode', { mode: 'perHour' });
  await perHour;
});

test('QR endpoint returns an SVG pointing at PUBLIC_URL', async (t) => {
  const s = createServer({ port: 0, persist: false, publicUrl: 'https://party.example.com' });
  const port = await s.listen();
  t.after(() => s.close());
  const r = await fetch(`http://localhost:${port}/join-url`).then((x) => x.json());
  assert.equal(r.url, 'https://party.example.com/');
  const svg = await fetch(`http://localhost:${port}/qr.svg`).then((x) => x.text());
  assert.match(svg, /^<svg/);
});
