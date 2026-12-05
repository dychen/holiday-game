#!/usr/bin/env node
'use strict';
// Simulate a houseful of guests against a running server.
//
//   node scripts/simulate.js --url http://localhost:3000 --guests 60 --minutes 2
//
// Bots trickle in, randomly "get got" and make accusations, and a few leave and
// come back, and leave at the end (pass --stay to keep them). Open /tv while it runs to watch the leaderboard move. At the end it
// prints round-trip latency, error counts, and the server's chain health check.
const { io } = require('socket.io-client');

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean)
  .map((a) => a.trim().split(/\s+/)).map(([k, v]) => [k, v ?? true]));
const URL = args.url || 'http://localhost:3000';
const GUESTS = Number(args.guests || 40);
const MINUTES = Number(args.minutes || 1);
const ACTION_EVERY_MS = Number(args.every || 4000); // mean time between a bot's actions
const ARRIVAL_SPREAD_MS = Number(args.spread || Math.min(20_000, MINUTES * 60_000 / 3));

const FIRST = ['Holly', 'Nick', 'Ivy', 'Rudy', 'Noel', 'Carol', 'Jack', 'Belle', 'Gabe', 'Joy', 'Eve', 'Kris', 'Star', 'Frost', 'Pip', 'Tiny', 'Clara', 'Fritz', 'Hazel', 'Buddy'];
const stats = { joined: 0, gotMe: 0, accuseRight: 0, accuseWrong: 0, leave: 0, rejoin: 0, errors: {}, lat: [], badViews: 0 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (arr) => arr[Math.floor(Math.random() * arr.length)];

function call(sock, ev, payload) {
  const t0 = performance.now();
  return new Promise((resolve) => sock.timeout(10_000).emit(ev, payload, (err, res) => {
    stats.lat.push(performance.now() - t0);
    if (err) res = { ok: false, error: 'timeout' };
    if (!res.ok) { const k = res.error.replace(/: \d+s$/, ''); stats.errors[k] = (stats.errors[k] || 0) + 1; }
    resolve(res);
  }));
}

async function bot(i, endAt) {
  await sleep(Math.random() * ARRIVAL_SPREAD_MS);
  const sock = io(URL, { transports: ['websocket'], forceNew: true });
  let view = null;
  sock.on('me', (v) => {
    view = v;
    // A target must always be someone actually in the game.
    if (v.active && v.target && !v.suspects.some((s) => s.name === v.target)) stats.badViews++;
  });
  await new Promise((r) => sock.on('connect', r));
  const res = await call(sock, 'join', { name: `${rand(FIRST)} ${i}` });
  if (!res.ok) return sock.close();
  stats.joined++;
  while (Date.now() < endAt) {
    await sleep(ACTION_EVERY_MS * (0.3 + Math.random() * 1.4));
    if (!view) continue;
    const x = Math.random();
    if (!view.active) {
      if (x < 0.5) { await call(sock, 'rejoin'); stats.rejoin++; }
    } else if (x < 0.5) {
      if ((await call(sock, 'gotMe')).ok) stats.gotMe++;
    } else if (x < 0.8 && view.suspects.length) {
      const r = await call(sock, 'accuse', { suspectId: rand(view.suspects).id });
      if (r.ok) r.correct ? stats.accuseRight++ : stats.accuseWrong++;
    } else if (x < 0.83) {
      await call(sock, 'leave'); stats.leave++;
    }
  }
  if (!args.stay) await call(sock, 'leave'); // don't leave ghost players in the chain
  sock.close();
}

(async () => {
  console.log(`Simulating ${GUESTS} guests for ${MINUTES} min against ${URL} …  (watch ${URL}/tv)`);
  const endAt = Date.now() + MINUTES * 60_000;
  const ticker = setInterval(() => process.stdout.write(`  joined ${stats.joined}/${GUESTS}  gotMe ${stats.gotMe}  accusations ${stats.accuseRight + stats.accuseWrong}\r`), 1000);
  await Promise.all(Array.from({ length: GUESTS }, (_, i) => bot(i + 1, endAt)));
  clearInterval(ticker);
  const lat = stats.lat.sort((a, b) => a - b);
  const pct = (p) => (lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] || 0).toFixed(1);
  const health = await fetch(`${URL}/healthz`).then((r) => r.json()).catch((e) => ({ ok: false, chain: e.message }));
  console.log('\n\nResults');
  console.log(`  guests joined:      ${stats.joined}`);
  console.log(`  "you got me":       ${stats.gotMe}`);
  console.log(`  accusations:        ${stats.accuseRight} right, ${stats.accuseWrong} wrong`);
  console.log(`  leaves / rejoins:   ${stats.leave} / ${stats.rejoin}`);
  console.log(`  latency (ms):       p50 ${pct(0.5)}  p95 ${pct(0.95)}  p99 ${pct(0.99)}  over ${lat.length} calls`);
  console.log(`  expected refusals:  ${JSON.stringify(stats.errors)}`);
  console.log(`  bad target views:   ${stats.badViews}`);
  console.log(`  server chain check: ${health.chain} (${health.players} playing, ${health.total} total)`);
  const unexpected = Object.keys(stats.errors).filter((e) => !/Cool down|Hang on|Nobody is hunting|not in the game/.test(e));
  process.exit(health.ok && stats.badViews === 0 && unexpected.length === 0 ? 0 : 1);
})();
