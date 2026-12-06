'use strict';
// A plain leaderboard the host fills in by hand: names and scores, nothing else.
// Kept apart from the Naughty List game so the two never touch each other's data.

class ScoreError extends Error {}

const MAX_NAME = 32;
const MAX_ABS_SCORE = 1e9;

function cleanName(name) {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!n) throw new ScoreError('Enter a name');
  if (n.length > MAX_NAME) throw new ScoreError(`Names can be up to ${MAX_NAME} characters`);
  return n;
}
function cleanScore(score) {
  if (score === '' || score === null || score === undefined) throw new ScoreError('Enter a score');
  const s = Number(score);
  if (!Number.isFinite(s)) throw new ScoreError('Score must be a number');
  if (Math.abs(s) > MAX_ABS_SCORE) throw new ScoreError('That score is too big');
  return Math.round(s * 100) / 100;
}

class Scoreboard {
  constructor({ state } = {}) {
    this.title = 'Leaderboard';
    this.entries = new Map(); // lowercased name -> { name, score, updatedAt }
    if (state) {
      if (typeof state.title === 'string' && state.title.trim()) this.title = state.title;
      for (const e of state.entries || []) {
        try { this.entries.set(cleanName(e.name).toLowerCase(), { name: cleanName(e.name), score: cleanScore(e.score), updatedAt: e.updatedAt || 0 }); } catch { /* skip bad rows */ }
      }
    }
  }

  // Adds the name, or replaces the score of whoever already has it (case-insensitive).
  set(name, score) {
    const n = cleanName(name);
    const entry = { name: n, score: cleanScore(score), updatedAt: Date.now() };
    this.entries.set(n.toLowerCase(), entry);
    return entry;
  }

  add(name, delta) {
    const key = cleanName(name).toLowerCase();
    const e = this.entries.get(key);
    if (!e) throw new ScoreError('No one by that name');
    return this.set(e.name, e.score + cleanScore(delta));
  }

  rename(oldName, newName) {
    const oldKey = cleanName(oldName).toLowerCase();
    const e = this.entries.get(oldKey);
    if (!e) throw new ScoreError('No one by that name');
    const n = cleanName(newName);
    if (n.toLowerCase() !== oldKey && this.entries.has(n.toLowerCase())) throw new ScoreError(`${n} is already on the board`);
    this.entries.delete(oldKey);
    this.entries.set(n.toLowerCase(), { ...e, name: n, updatedAt: Date.now() });
  }

  remove(name) {
    if (!this.entries.delete(cleanName(name).toLowerCase())) throw new ScoreError('No one by that name');
  }

  setTitle(title) {
    const t = String(title ?? '').replace(/\s+/g, ' ').trim();
    if (!t) throw new ScoreError('Enter a title');
    if (t.length > 40) throw new ScoreError('Titles can be up to 40 characters');
    this.title = t;
  }

  reset() { this.entries.clear(); }

  // Highest score first; ties share a rank (1, 2, 2, 4), then alphabetical.
  ranking() {
    const rows = [...this.entries.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    let rank = 0;
    return rows.map((r, i) => {
      if (i === 0 || r.score !== rows[i - 1].score) rank = i + 1;
      return { rank, name: r.name, score: r.score, updatedAt: r.updatedAt };
    });
  }

  publicState() { return { title: this.title, rows: this.ranking() }; }

  toJSON() { return { title: this.title, entries: [...this.entries.values()] }; }
}

module.exports = { Scoreboard, ScoreError };
