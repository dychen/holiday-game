'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { Game, GameError } = require('./game');
const { Scoreboard, ScoreError } = require('./scoreboard');

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return 'localhost';
}

function createServer({
  port = Number(process.env.PORT) || 3000,
  dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data'),
  publicUrl = process.env.PUBLIC_URL || '',
  hostKey = process.env.HOST_KEY || '',
  persist = true,
  game: injectedGame,
} = {}) {
  const stateFile = path.join(dataDir, 'state.json');
  const scoresFile = path.join(dataDir, 'scores.json');
  let game = injectedGame;
  let savedHostKey = '';
  if (!game) {
    let state;
    if (persist && fs.existsSync(stateFile)) {
      try {
        state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        savedHostKey = state.hostKey || '';
      } catch (e) { console.error('Could not read saved state, starting fresh:', e.message); }
    }
    game = new Game({ state: state && state.game });
  }
  hostKey = hostKey || savedHostKey || crypto.randomBytes(3).toString('hex');

  // The standalone scoreboard (/scores) has its own file so it never mixes with the game.
  let scoresState;
  if (persist && fs.existsSync(scoresFile)) {
    try { scoresState = JSON.parse(fs.readFileSync(scoresFile, 'utf8')); }
    catch (e) { console.error('Could not read saved scores, starting fresh:', e.message); }
  }
  const scoreboard = new Scoreboard({ state: scoresState });
  let scoresTimer = null;
  function writeScoresNow() {
    clearTimeout(scoresTimer);
    scoresTimer = null;
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = scoresFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(scoreboard));
    fs.renameSync(tmp, scoresFile);
  }
  function saveScores() {
    if (!persist || scoresTimer) return;
    scoresTimer = setTimeout(writeScoresNow, 300);
  }

  // ---------- persistence (debounced, atomic) ----------
  let saveTimer = null;
  function writeNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = stateFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ hostKey, game }));
    fs.renameSync(tmp, stateFile);
  }
  function save() {
    if (!persist || saveTimer) return;
    saveTimer = setTimeout(writeNow, 300);
  }
  if (persist) writeNow(); // remember the host key across restarts

  const app = express();
  app.set('trust proxy', true);
  const server = http.createServer(app);
  const io = new Server(server, { pingInterval: 20_000, pingTimeout: 25_000 });

  function joinUrl(req) {
    if (publicUrl) return publicUrl.replace(/\/$/, '') + '/';
    let host = req.get('host') || `localhost:${port}`;
    // A phone can't reach "localhost" on your laptop: swap in the LAN IP.
    host = host.replace(/^(localhost|127\.0\.0\.1)/, lanAddress());
    return `${req.protocol}://${host}/`;
  }

  const pub = path.join(__dirname, '..', 'public');
  app.get('/', (req, res) => res.sendFile(path.join(pub, 'play.html')));
  app.get('/tv', (req, res) => res.sendFile(path.join(pub, 'tv.html')));
  app.get('/host', (req, res) => res.sendFile(path.join(pub, 'host.html')));
  app.get('/scores', (req, res) => res.sendFile(path.join(pub, 'scores.html')));
  app.get('/scores/admin', (req, res) => res.sendFile(path.join(pub, 'scores-admin.html')));
  app.use('/static', express.static(pub, { maxAge: '1h' }));
  app.get('/healthz', (req, res) => {
    let chain = 'ok';
    try { game.checkInvariants(); } catch (e) { chain = e.message; }
    res.json({ ok: chain === 'ok', chain, players: game.active().length, total: game.players.size });
  });
  app.get('/join-url', (req, res) => res.json({ url: joinUrl(req) }));
  app.get('/qr.svg', async (req, res) => {
    const svg = await QRCode.toString(joinUrl(req), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  });

  // ---------- broadcasting (coalesced) ----------
  const lastSent = new Map(); // playerId -> JSON of last view
  let lastBoard = '';
  let pending = null;
  function changed() {
    save();
    if (pending) return;
    pending = setTimeout(flush, 50);
  }
  function flush() {
    pending = null;
    const board = game.publicState();
    const boardJson = JSON.stringify(board);
    if (boardJson !== lastBoard) { lastBoard = boardJson; io.to('tv').emit('board', board); }
    for (const id of game.players.keys()) {
      const room = `p:${id}`;
      if (!io.sockets.adapter.rooms.get(room)) continue;
      const view = game.playerView(id);
      const json = JSON.stringify(view);
      if (lastSent.get(id) !== json) { lastSent.set(id, json); io.to(room).emit('me', view); }
    }
    if (io.sockets.adapter.rooms.get('host')) io.to('host').emit('host:state', hostState());
  }
  function hostState() {
    return {
      rankMode: game.settings.rankMode,
      players: game.ranking(),
      joinUrl: publicUrl || null,
    };
  }
  // Points-per-hour drifts with time even when nobody acts.
  const tick = setInterval(() => { if (game.settings.rankMode === 'perHour') changed(); }, 30_000);

  function handler(socket, fn) {
    return (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = {}; }
      try {
        const result = fn(payload || {}) || {};
        changed();
        if (typeof ack === 'function') ack({ ok: true, ...result });
      } catch (e) {
        if (!(e instanceof GameError)) console.error(e);
        if (typeof ack === 'function') ack({ ok: false, error: e instanceof GameError ? e.message : 'Something went wrong' });
      }
    };
  }

  function scoresChanged() {
    saveScores();
    io.to('scores').emit('scores', scoreboard.publicState());
  }
  function scoresHandler(socket, needsAuth, fn) {
    return (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = {}; }
      try {
        if (needsAuth && !socket.data.scoresAdmin) throw new ScoreError('Admin only');
        const result = fn(payload || {}) || {};
        if (needsAuth) scoresChanged();
        if (typeof ack === 'function') ack({ ok: true, ...result });
      } catch (e) {
        if (!(e instanceof ScoreError)) console.error(e);
        if (typeof ack === 'function') ack({ ok: false, error: e instanceof ScoreError ? e.message : 'Something went wrong' });
      }
    };
  }

  io.on('connection', (socket) => {
    let me = null; // player id bound to this socket
    let isHost = false;

    // ---------- standalone scoreboard ----------
    socket.on('scores:watch', () => { socket.join('scores'); socket.emit('scores', scoreboard.publicState()); });
    socket.on('scores:auth', scoresHandler(socket, false, ({ key }) => {
      if (String(key || '').trim() !== hostKey) throw new ScoreError('Wrong host key');
      socket.data.scoresAdmin = true;
      socket.join('scores');
      socket.emit('scores', scoreboard.publicState());
    }));
    socket.on('scores:set', scoresHandler(socket, true, ({ name, score }) => ({ entry: scoreboard.set(name, score) })));
    socket.on('scores:add', scoresHandler(socket, true, ({ name, delta }) => ({ entry: scoreboard.add(name, delta) })));
    socket.on('scores:rename', scoresHandler(socket, true, ({ name, newName }) => { scoreboard.rename(name, newName); }));
    socket.on('scores:remove', scoresHandler(socket, true, ({ name }) => { scoreboard.remove(name); }));
    socket.on('scores:title', scoresHandler(socket, true, ({ title }) => { scoreboard.setTitle(title); }));
    socket.on('scores:reset', scoresHandler(socket, true, () => { scoreboard.reset(); }));

    function bind(p) {
      if (me) socket.leave(`p:${me}`);
      me = p.id;
      socket.join(`p:${p.id}`);
      lastSent.delete(p.id); // force a fresh view to this socket
    }
    function requireMe() { if (!me) throw new GameError('Please join first'); return me; }
    function requireHost() { if (!isHost) throw new GameError('Host only'); }

    socket.on('tv', () => { socket.join('tv'); socket.emit('board', game.publicState()); });

    socket.on('hello', handler(socket, ({ secret }) => {
      const p = game.bySecret(secret);
      if (!p) return { known: false };
      bind(p);
      return { known: true, id: p.id };
    }));
    socket.on('join', handler(socket, ({ name }) => {
      const p = game.join(name);
      bind(p);
      return { secret: p.secret, id: p.id };
    }));
    socket.on('rejoin', handler(socket, () => { game.rejoin(requireMe()); }));
    socket.on('leave', handler(socket, () => { game.leave(requireMe()); }));
    socket.on('gotMe', handler(socket, () => {
      const { hunter } = game.gotMe(requireMe());
      return { hunter: hunter.name };
    }));
    socket.on('accuse', handler(socket, ({ suspectId }) => game.accuse(requireMe(), suspectId)));

    socket.on('host:auth', handler(socket, ({ key }) => {
      if (String(key || '').trim() !== hostKey) throw new GameError('Wrong host key');
      isHost = true;
      socket.join('host');
      socket.emit('host:state', hostState());
    }));
    socket.on('host:mode', handler(socket, ({ mode }) => { requireHost(); game.setRankMode(mode); }));
    socket.on('host:remove', handler(socket, ({ id }) => { requireHost(); game.leave(id); }));
    socket.on('host:reset', handler(socket, () => {
      requireHost(); game.reset(); lastSent.clear(); io.emit('reset');
    }));
  });

  return {
    app, io, server, game, scoreboard, hostKey,
    listen() {
      return new Promise((resolve) => server.listen(port, () => resolve(server.address().port)));
    },
    close() {
      clearInterval(tick);
      clearTimeout(pending);
      if (saveTimer) writeNow();
      if (scoresTimer) writeScoresNow();
      io.close();
      return new Promise((r) => server.close(() => r()));
    },
  };
}

module.exports = { createServer };

if (require.main === module) {
  const s = createServer();
  s.listen().then((port) => {
    const base = process.env.PUBLIC_URL || `http://${lanAddress()}:${port}`;
    console.log(`\n🎄 Naughty List is running`);
    console.log(`   Guests (phones): ${base}/`);
    console.log(`   TV leaderboard:  ${base}/tv`);
    console.log(`   Host controls:   ${base}/host   (host key: ${s.hostKey})`);
    console.log(`   Scoreboard:      ${base}/scores   (edit at ${base}/scores/admin with the same key)\n`);
  });
  const shutdown = () => s.close().then(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
