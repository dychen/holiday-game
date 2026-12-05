'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Game, ACCUSE_COOLDOWN_MS } = require('../src/game');

// Seeded RNG so failures are reproducible.
function rng(seed = 1) { return () => ((seed = (seed * 16807) % 2147483647) / 2147483647); }
function clock(start = 1_700_000_000_000) {
  const c = () => c.t; c.t = start; c.add = (ms) => { c.t += ms; }; return c;
}
const make = (seed) => { const now = clock(); return { g: new Game({ random: rng(seed), now }), now }; };

test('first guest waits, second guest pairs up', () => {
  const { g } = make();
  const a = g.join('Ava');
  assert.equal(a.target, null);
  const b = g.join('Ben');
  assert.equal(a.target, b.id);
  assert.equal(b.target, a.id);
  assert.ok(a.word && b.word && a.word !== b.word);
  g.checkInvariants();
});

test('duplicate names get a suffix', () => {
  const { g } = make();
  g.join('Sam');
  assert.equal(g.join('sam').name, 'sam 2');
});

test('drop-ins keep one unbroken chain', () => {
  const { g } = make(7);
  for (let i = 0; i < 30; i++) { g.join(`P${i}`); g.checkInvariants(); }
});

test('"You got me" scores the hunter, who takes over the target', () => {
  const { g, now } = make(3);
  const ps = ['A', 'B', 'C', 'D', 'E'].map((n) => g.join(n));
  const victim = ps[2];
  const hunter = g.hunterOf(victim.id);
  const victimsTarget = victim.target;
  g.gotMe(victim.id);
  assert.equal(hunter.points, 1);
  assert.equal(hunter.target, victimsTarget);
  assert.equal(victim.points, 0, 'victim is not punished');
  assert.ok(victim.active && victim.target, 'victim keeps playing with a fresh job');
  assert.notEqual(g.hunterOf(victim.id).id, hunter.id);
  g.checkInvariants();
  now.add(10_000);
});

test('"You got me" with exactly two or three players', () => {
  const { g, now } = make(5);
  const a = g.join('A'); const b = g.join('B');
  const w = a.word;
  g.gotMe(b.id);
  assert.equal(a.points, 1);
  assert.equal(a.target, b.id);
  assert.notEqual(a.word, w);
  g.checkInvariants();
  g.join('C');
  now.add(10_000);
  for (const p of g.active()) { g.gotMe(p.id); g.checkInvariants(); now.add(10_000); }
});

test('correct accusation steals a point and re-words the hunter', () => {
  const { g } = make(9);
  ['A', 'B', 'C', 'D'].forEach((n) => g.join(n));
  const me = g.active()[0];
  const h = g.hunterOf(me.id);
  const oldWord = h.word;
  const r = g.accuse(me.id, h.id);
  assert.equal(r.correct, true);
  assert.equal(me.points, 1);
  assert.equal(h.points, -1);
  assert.equal(h.target, me.id, 'hunter keeps hunting you');
  assert.notEqual(h.word, oldWord);
  g.checkInvariants();
});

test('wrong accusation costs a point, and there is a cooldown', () => {
  const { g, now } = make(11);
  ['A', 'B', 'C', 'D'].forEach((n) => g.join(n));
  const me = g.active()[0];
  const h = g.hunterOf(me.id);
  const innocent = g.active().find((p) => p.id !== me.id && p.id !== h.id);
  assert.equal(g.accuse(me.id, innocent.id).correct, false);
  assert.equal(me.points, -1);
  assert.throws(() => g.accuse(me.id, h.id), /Cool down/);
  now.add(ACCUSE_COOLDOWN_MS);
  assert.equal(g.accuse(me.id, h.id).correct, true);
});

test('leaving re-targets the hunter; rejoin puts you back in the chain', () => {
  const { g } = make(13);
  ['A', 'B', 'C', 'D'].forEach((n) => g.join(n));
  const leaver = g.active()[1];
  const h = g.hunterOf(leaver.id);
  const next = leaver.target;
  g.leave(leaver.id);
  assert.equal(h.target, next);
  assert.equal(leaver.active, false);
  g.checkInvariants();
  g.rejoin(leaver.id);
  assert.ok(leaver.active && leaver.target);
  g.checkInvariants();
});

test('down to one player: they wait, then get re-paired', () => {
  const { g } = make();
  const a = g.join('A'); const b = g.join('B');
  g.leave(b.id);
  assert.equal(a.target, null);
  g.checkInvariants();
  const c = g.join('C');
  assert.equal(a.target, c.id);
  g.checkInvariants();
});

test('points per hour helps late arrivals but floors at 30 minutes', () => {
  const { g, now } = make(17);
  const early = g.join('Early'); g.join('Filler');
  early.points = 6;
  now.add(3 * 3600_000); // 3 hours in
  const late = g.join('Late');
  late.points = 3;
  now.add(1 * 3600_000); // late has played 1h, early 4h
  assert.equal(g.ranking('total')[0].name, 'Early');
  assert.equal(g.ranking('perHour')[0].name, 'Late'); // 3/h vs 1.5/h
  const flash = g.join('Flash'); flash.points = 1;   // 0 minutes played
  assert.equal(g.ranking('perHour').find((r) => r.name === 'Flash').perHour, 2); // 1 / 0.5h
});

test('state survives a save/load round trip', () => {
  const { g } = make(19);
  ['A', 'B', 'C'].forEach((n) => g.join(n));
  const copy = new Game({ state: JSON.parse(JSON.stringify(g)) });
  copy.checkInvariants();
  assert.deepEqual(copy.ranking(), g.ranking());
});

test('fuzz: 5,000 random actions never break the chain', () => {
  const { g, now } = make(23);
  const r = rng(99);
  let names = 0;
  for (let i = 0; i < 5000; i++) {
    now.add(Math.floor(r() * 20_000));
    const act = g.active();
    const all = [...g.players.values()];
    const x = r();
    try {
      if (x < 0.15 || act.length < 3) g.join(`G${names++}`);
      else if (x < 0.55) g.gotMe(act[Math.floor(r() * act.length)].id);
      else if (x < 0.85) {
        const a = act[Math.floor(r() * act.length)];
        const s = act[Math.floor(r() * act.length)];
        if (a !== s) g.accuse(a.id, s.id);
      } else if (x < 0.93) g.leave(act[Math.floor(r() * act.length)].id);
      else { const off = all.filter((p) => !p.active); if (off.length) g.rejoin(off[0].id); }
    } catch (e) {
      if (!/Cool down|Hang on/.test(e.message)) throw e;
    }
    g.checkInvariants();
  }
});
