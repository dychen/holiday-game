'use strict';
// Pure game engine for Naughty List. No I/O: the server wraps it.
//
// The assignments form a single cycle: every active player hunts exactly one
// other active player, and is hunted by exactly one. `p.target` points forward;
// the hunter of X is whoever has target === X.

const crypto = require('crypto');
const WORDS = require('./words');

const MIN_HOURS_FOR_RATE = 0.5; // late arrivals: rate is points / max(hours, 0.5)
const ACCUSE_COOLDOWN_MS = 15_000;
const GOTME_COOLDOWN_MS = 5_000;
const MAX_EVENTS = 40;

class GameError extends Error {}

class Game {
  constructor({ random = Math.random, now = Date.now, words = WORDS, state } = {}) {
    this.random = random;
    this.now = now;
    this.words = words;
    this.players = new Map();
    this.settings = { rankMode: 'total' }; // 'total' | 'perHour'
    this.events = [];
    this.startedAt = now();
    if (state) this.load(state);
  }

  // ---------- helpers ----------
  pick(arr) { return arr[Math.floor(this.random() * arr.length)]; }
  newId() { return crypto.randomBytes(6).toString('hex'); }
  active() { return [...this.players.values()].filter((p) => p.active); }
  get(id) {
    const p = this.players.get(id);
    if (!p) throw new GameError('Unknown player');
    return p;
  }
  bySecret(secret) {
    if (!secret) return null;
    for (const p of this.players.values()) if (p.secret === secret) return p;
    return null;
  }
  hunterOf(id) { return this.active().find((p) => p.target === id) || null; }

  freshWord(exclude = []) {
    const inUse = new Set(this.active().map((p) => p.word).concat(exclude));
    const free = this.words.filter((w) => !inUse.has(w));
    return this.pick(free.length ? free : this.words);
  }

  assign(p, targetId, why) {
    p.target = targetId;
    p.word = targetId ? this.freshWord([p.word]) : null;
    p.assignedAt = this.now();
    p.notice = targetId ? why : 'waiting';
    p.version = (p.version || 0) + 1;
  }

  log(type, text) {
    this.events.unshift({ type, text, at: this.now() });
    this.events.length = Math.min(this.events.length, MAX_EVENTS);
  }

  uniqueName(raw) {
    let base = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    if (!base) throw new GameError('Please enter a name');
    const taken = new Set([...this.players.values()].filter((p) => p.active).map((p) => p.name.toLowerCase()));
    let name = base, n = 2;
    while (taken.has(name.toLowerCase())) name = `${base} ${n++}`;
    return name;
  }

  // ---------- chain surgery ----------
  // Put player `p` into the cycle right after a random eligible player.
  insert(p, { notAfter = [] } = {}) {
    const others = this.active().filter((o) => o.id !== p.id);
    p.active = true;
    p.activeSince = this.now();
    if (others.length === 0) { this.assign(p, null); return; }
    if (others.length === 1) {
      const [o] = others;
      this.assign(p, o.id, 'new');
      this.assign(o, p.id, 'new');
      return;
    }
    const eligible = others.filter((o) => !notAfter.includes(o.id));
    const a = this.pick(eligible.length ? eligible : others);
    this.assign(p, a.target, 'new');
    this.assign(a, p.id, 'reshuffle');
  }

  // Take `p` out of the cycle, stitching its hunter to its target.
  detach(p) {
    const h = this.hunterOf(p.id);
    const x = p.target;
    p.target = null;
    p.word = null;
    if (h) {
      if (h.id === x || !x) this.assign(h, null);
      else this.assign(h, x, 'reshuffle');
    }
  }

  // ---------- actions ----------
  join(name, id = this.newId()) {
    const p = {
      id, name: this.uniqueName(name), points: 0, tags: 0, caught: 0,
      active: false, joinedAt: this.now(), activeMs: 0, activeSince: null,
      target: null, word: null, assignedAt: null, notice: null, version: 0,
      lastAccuseAt: 0, lastGotMeAt: 0,
      secret: crypto.randomBytes(16).toString('hex'), // never sent to other clients
    };
    this.players.set(p.id, p);
    this.insert(p);
    this.log('join', `${p.name} joined the party`);
    return p;
  }

  rejoin(id) {
    const p = this.get(id);
    if (p.active) return p;
    this.insert(p);
    this.log('join', `${p.name} is back`);
    return p;
  }

  leave(id) {
    const p = this.get(id);
    if (!p.active) return p;
    this.detach(p);
    p.activeMs += this.now() - p.activeSince;
    p.activeSince = null;
    p.active = false;
    p.notice = 'left';
    p.version++;
    this.log('leave', `${p.name} headed home`);
    return p;
  }

  // The *victim* taps "You got me". Their hunter scores and takes over the
  // victim's target (with a fresh word); the victim gets a fresh spot.
  gotMe(victimId) {
    const t = this.get(victimId);
    if (!t.active) throw new GameError('You are not in the game');
    if (this.now() - t.lastGotMeAt < GOTME_COOLDOWN_MS) throw new GameError('Hang on a sec');
    const h = this.hunterOf(t.id);
    if (!h) throw new GameError('Nobody is hunting you yet');
    t.lastGotMeAt = this.now();
    h.points++; h.tags++; t.caught++;
    const n = this.active().length;
    if (n === 2) {
      // Only two of us: same pairing, new words.
      this.assign(h, t.id, 'scored');
      this.assign(t, h.id, 'caught');
    } else {
      const x = t.target;
      this.assign(h, x, 'scored');
      t.target = null; // t is out of the chain for a moment
      // Re-insert t anywhere except right after h (h just moved past t).
      const others = this.active().filter((o) => o.id !== t.id);
      const eligible = others.filter((o) => o.id !== h.id);
      const a = this.pick(eligible);
      this.assign(t, a.target, 'caught');
      this.assign(a, t.id, 'reshuffle');
    }
    this.log('tag', `${h.name} got someone to say the secret word! +1`);
    return { hunter: h, victim: t };
  }

  // Accuser names who they think is hunting them.
  accuse(accuserId, suspectId) {
    const a = this.get(accuserId);
    const s = this.get(suspectId);
    if (!a.active) throw new GameError('You are not in the game');
    if (a.id === s.id) throw new GameError("You can't accuse yourself");
    const wait = ACCUSE_COOLDOWN_MS - (this.now() - a.lastAccuseAt);
    if (wait > 0) throw new GameError(`Cool down: ${Math.ceil(wait / 1000)}s`);
    a.lastAccuseAt = this.now();
    const h = this.hunterOf(a.id);
    if (h && h.id === s.id) {
      a.points++; s.points--;
      this.assign(s, a.id, 'busted'); // still hunting a, new word
      a.version++;
      this.log('busted', `${a.name} caught ${s.name} being naughty! Point stolen`);
      return { correct: true };
    }
    a.points--;
    a.version++;
    this.log('wrong', `${a.name} made a false accusation. -1`);
    return { correct: false };
  }

  setRankMode(mode) {
    if (!['total', 'perHour'].includes(mode)) throw new GameError('Bad mode');
    this.settings.rankMode = mode;
  }

  // Wipe everything (new party).
  reset() {
    this.players.clear();
    this.events = [];
    this.startedAt = this.now();
  }

  // ---------- views ----------
  hoursPlayed(p) {
    const ms = p.activeMs + (p.active ? this.now() - p.activeSince : 0);
    return ms / 3_600_000;
  }
  rate(p) { return p.points / Math.max(this.hoursPlayed(p), MIN_HOURS_FOR_RATE); }

  ranking(mode = this.settings.rankMode) {
    const score = mode === 'perHour' ? (p) => this.rate(p) : (p) => p.points;
    return [...this.players.values()]
      .sort((x, y) => score(y) - score(x) || y.points - x.points || x.joinedAt - y.joinedAt)
      .map((p, i) => ({
        rank: i + 1, id: p.id, name: p.name, points: p.points, active: p.active,
        perHour: Math.round(this.rate(p) * 10) / 10,
      }));
  }

  publicState(top = 5) {
    return {
      rankMode: this.settings.rankMode,
      top: this.ranking().slice(0, top),
      playerCount: this.active().length,
      totalPlayers: this.players.size,
      events: this.events.slice(0, 8),
      startedAt: this.startedAt,
    };
  }

  playerView(id) {
    const p = this.get(id);
    const target = p.target ? this.players.get(p.target) : null;
    const rank = this.ranking().findIndex((r) => r.id === p.id) + 1;
    return {
      id: p.id, name: p.name, points: p.points, tags: p.tags, rank,
      active: p.active,
      target: target ? target.name : null,
      word: p.word,
      notice: p.notice,
      version: p.version,
      accuseReadyAt: p.lastAccuseAt + ACCUSE_COOLDOWN_MS,
      suspects: this.active().filter((o) => o.id !== p.id).map((o) => ({ id: o.id, name: o.name }))
        .sort((x, y) => x.name.localeCompare(y.name)),
      rankMode: this.settings.rankMode,
    };
  }

  // ---------- persistence ----------
  toJSON() {
    return { players: [...this.players.values()], settings: this.settings, events: this.events, startedAt: this.startedAt };
  }
  load(s) {
    this.players = new Map(s.players.map((p) => [p.id, p]));
    this.settings = s.settings || this.settings;
    this.events = s.events || [];
    this.startedAt = s.startedAt || this.startedAt;
  }

  // Sanity check used by tests and the simulator.
  checkInvariants() {
    const act = this.active();
    if (act.length < 2) {
      for (const p of act) if (p.target) throw new Error('solo player has a target');
      return;
    }
    const ids = new Set(act.map((p) => p.id));
    const seenTargets = new Set();
    for (const p of act) {
      if (!ids.has(p.target)) throw new Error(`${p.name} targets non-active ${p.target}`);
      if (p.target === p.id) throw new Error(`${p.name} targets self`);
      if (seenTargets.has(p.target)) throw new Error('two hunters on one target');
      if (!p.word) throw new Error(`${p.name} has no word`);
      seenTargets.add(p.target);
    }
    // single cycle covering everyone
    let cur = act[0].id, steps = 0;
    do { cur = this.players.get(cur).target; steps++; } while (cur !== act[0].id && steps <= act.length);
    if (steps !== act.length) throw new Error(`chain is split (cycle of ${steps} / ${act.length})`);
  }
}

module.exports = { Game, GameError, ACCUSE_COOLDOWN_MS, GOTME_COOLDOWN_MS };
