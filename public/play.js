(() => {
  const $ = (id) => document.getElementById(id);
  const KEY = 'naughty-list-secret';
  const socket = io({ transports: ['websocket', 'polling'] });
  let me = null;
  let lastVersion = null;
  let wordShown = false;

  const NOTICES = {
    scored: ['🎉 Nice work! +1. Here is your next job.', false],
    caught: ['😅 You got got! Fresh target and word for you.', true],
    reshuffle: ['🔀 New assignment: the chain changed.', false],
    busted: ['🚨 Busted! Your target caught you. −1 and a new word.', true],
    new: ['🎁 You have a target!', false],
  };

  function show(view) {
    for (const v of ['joinView', 'waitView', 'leftView', 'playView']) $(v).classList.toggle('hidden', v !== view);
    $('leaveBtn').classList.toggle('hidden', !(view === 'playView' || view === 'waitView'));
    $('score').classList.toggle('hidden', view === 'joinView');
  }

  let toastTimer;
  function toast(msg, bad) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('bad', !!bad);
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
    if (navigator.vibrate) navigator.vibrate(bad ? [80, 60, 80] : 60);
  }

  function setWordShown(v) {
    wordShown = v;
    $('word').classList.toggle('blur', !v);
    $('revealBtn').textContent = v ? 'Hide word' : 'Tap to reveal (keep it hidden!)';
  }

  function render(view) {
    const prev = me;
    me = view;
    $('score').textContent = `${view.points} pt${Math.abs(view.points) === 1 ? '' : 's'} · #${view.rank}`;
    if (!view.active) return show('leftView');
    if (!view.target) return show('waitView');
    show('playView');
    $('target').textContent = view.target;
    $('word').textContent = view.word;
    if (lastVersion !== null && view.version !== lastVersion && NOTICES[view.notice]) {
      const [msg, bad] = NOTICES[view.notice];
      toast(msg, bad);
      setWordShown(false);
      $('jobCard').classList.remove('pulse'); void $('jobCard').offsetWidth; $('jobCard').classList.add('pulse');
    }
    lastVersion = view.version;
    if (prev && sheetOpen('naughtySheet')) renderSuspects();
  }

  function emit(event, payload = {}) {
    return new Promise((resolve) => socket.timeout(8000).emit(event, payload, (err, res) => {
      if (err) return resolve({ ok: false, error: 'No connection. Try again.' });
      resolve(res);
    }));
  }

  // ---------- connection ----------
  socket.on('connect', async () => {
    $('offline').classList.add('hidden');
    const secret = localStorage.getItem(KEY);
    if (!secret) return show('joinView');
    const res = await emit('hello', { secret });
    if (!res.ok || !res.known) { localStorage.removeItem(KEY); show('joinView'); }
  });
  socket.on('disconnect', () => $('offline').classList.remove('hidden'));
  socket.on('me', render);
  socket.on('reset', () => { localStorage.removeItem(KEY); me = null; lastVersion = null; show('joinView'); toast('🎄 New game started. Join again!'); });

  // ---------- actions ----------
  $('joinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await emit('join', { name: $('nameInput').value });
    if (!res.ok) return toast(res.error, true);
    localStorage.setItem(KEY, res.secret);
  });

  $('revealBtn').addEventListener('click', () => setWordShown(!wordShown));
  $('word').addEventListener('click', () => setWordShown(!wordShown));

  function openSheet(id) { $(id).classList.remove('hidden'); }
  function closeSheets() { document.querySelectorAll('.sheet-bg').forEach((s) => s.classList.add('hidden')); }
  function sheetOpen(id) { return !$(id).classList.contains('hidden'); }
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeSheets));
  document.querySelectorAll('.sheet-bg').forEach((bg) => bg.addEventListener('click', (e) => { if (e.target === bg) closeSheets(); }));

  $('gotMeBtn').addEventListener('click', () => openSheet('gotMeSheet'));
  $('gotMeConfirm').addEventListener('click', async () => {
    closeSheets();
    const res = await emit('gotMe');
    if (!res.ok) return toast(res.error, true);
    toast(`Good sport! ${res.hunter} gets the point.`);
  });

  function renderSuspects() {
    const box = $('suspects');
    box.innerHTML = '';
    for (const s of me.suspects) {
      const b = document.createElement('button');
      b.textContent = s.name;
      b.addEventListener('click', () => accuse(s));
      box.appendChild(b);
    }
  }
  $('naughtyBtn').addEventListener('click', () => {
    const wait = Math.ceil((me.accuseReadyAt - Date.now()) / 1000);
    if (wait > 0) return toast(`Catch your breath: try again in ${wait}s`, true);
    renderSuspects();
    openSheet('naughtySheet');
  });
  async function accuse(s) {
    closeSheets();
    const res = await emit('accuse', { suspectId: s.id });
    if (!res.ok) return toast(res.error, true);
    if (res.correct) toast(`🎯 Gotcha! ${s.name} was hunting you. Point stolen!`);
    else toast(`❌ Not ${s.name}. −1 point. Stay paranoid…`, true);
  }

  $('leaveBtn').addEventListener('click', () => openSheet('leaveSheet'));
  $('leaveConfirm').addEventListener('click', async () => {
    closeSheets();
    const res = await emit('leave');
    if (!res.ok) toast(res.error, true);
  });
  $('rejoinBtn').addEventListener('click', async () => {
    const res = await emit('rejoin');
    if (!res.ok) toast(res.error, true);
  });
})();
