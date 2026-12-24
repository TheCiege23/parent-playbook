// Offline changes, the outbox, and logging a game.
//
// A read-only audit of the parent app found a set of faults in five files: js/offline.js, js/screen-week.js,
// js/program.js, js/sheets.js and js/log-game.js. Most share one cause. supabase-js hands back {data, error} and
// does not throw, and the error was not read, so a dropped connection was drawn as an empty week, counted as
// "Game 0", or reported as "Deleted". The rest are the outbox: one refused change blocked every change behind it
// for good, photos queued with no signal were queued twice, and getting signal back threw away whatever screen
// the parent was on.
//
// Each test is named for the audit's finding number. They run the real source in a vm context against a small
// stand-in for the page, an outbox held in memory in place of IndexedDB, and a database that answers what the test
// tells it to. Nothing here opens a browser or a connection. The tests that read source rather than run it say so.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { base, read, plain, settle, extract, El, fakePage, press, fakeDb, noAnswer, refusal, clock, H, esc } = require('./support/stand-in-page.cjs');

// The app as these files see it: the real js/dates.js, js/offline.js, js/sheets.js and js/log-game.js (and, for the
// week, js/program.js and js/screen-week.js), with the rest of the app replaced by recorders.
// `indexedDB` is what the browser offers in place of the memory one, for the tests about a phone that keeps none.
function app({ now = '2026-09-16T12:00:00', online = true, answer = () => null, hash = '#journey', week = false, indexedDB } = {}) {
  const page = fakePage();
  const ui = { toasts: [], renders: [], asked: [], errors: [], reported: [], failed: [] };
  const db = fakeDb(call => answer(call));
  const kept = new Map();
  const ctx = vm.createContext({
    console: { error(...args) { ui.errors.push(args); }, log() {}, warn() {} },
    Date: clock(now), navigator: { onLine: online }, location: { hash }, document: page.document,
    setTimeout: (fn, ms) => { if (!ms) setImmediate(fn); return 0; }, clearTimeout() {},
    localStorage: { getItem: k => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: k => { kept.delete(k); } },
    H, esc, sb: db.sb, MEDIA_MAX: 100 * 1024 * 1024,
    toast: message => { ui.toasts.push(message); }, reportError: (error, where) => { ui.reported.push(where); },
    renderApp: (tab, fromPop, opts) => { ui.renders.push(tab); ui.asked.push(opts || null); },
    logUsageEvent() {},
    state: { user: { id: 'parent-1' }, active: { id: 'kid-1', first_name: 'Sam', birthdate: '2015-03-01', created_at: '2026-08-03T12:00:00' },
      athletes: [], ref: { sports: [{ key: 'football', name: 'Football' }, { key: 'basketball', name: 'Basketball' }], positions: [], metrics: [{ key: 'height', name: 'Height', unit: 'in' }] },
      canEdit: true, athleteSports: [], activeSportKey: null },
  });
  ctx.window = ctx; ctx.self = ctx;
  let ids = 0; ctx.uuid = () => 'id-' + (++ids);
  const listeners = {}; ctx.addEventListener = (type, fn) => { listeners[type] = fn; };
  vm.runInContext(read('js/dates.js'), ctx);
  if (week) vm.runInContext(read('js/program.js'), ctx);
  else { vm.runInContext(extract(read('js/program.js'), 'function isoDay(d){'), ctx); vm.runInContext("const DAY_LABELS=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];", ctx); }
  vm.runInContext(read('js/offline.js'), ctx);
  vm.runInContext(read('js/sheets.js'), ctx);
  vm.runInContext(read('js/log-game.js'), ctx);
  vm.runInContext(extract(read('js/shell.js'), 'function showSaved(tab, left){'), ctx);
  if (week) vm.runInContext(read('js/screen-week.js'), ctx);
  ctx.sheet = page.sheet;
  // The outbox, held in memory in place of IndexedDB. `full` makes every write fail, as a full or private store does,
  // and `refuse(op)` makes chosen ones fail. What goes in and what comes out are copies, as they are there: a change
  // the app is holding is never the stored one, so altering it alters nothing until it is put back.
  const outbox = new Map();
  const box = { full: false, refuse: null };
  const store = {
    put(op) { if (box.refuse && box.refuse(op)) throw new Error('QuotaExceededError'); outbox.set(op.id, { ...op }); },
    delete(id) { outbox.delete(id); },
  };
  if (indexedDB !== undefined) Object.defineProperty(ctx, 'indexedDB', { get: indexedDB });
  else {
    ctx.owTx = async (mode, fn) => { if (box.full) throw new Error('QuotaExceededError'); fn(store); };
    ctx.owAll = async () => [...outbox.values()].map(op => ({ ...op }));
  }
  return { ctx, page, ui, db, outbox, box, kept, listeners, run: code => vm.runInContext(code, ctx), ops: kind => [...outbox.values()].filter(op => !kind || op.kind_op === kind) };
}

const photo = (name, size = 2000) => ({ name, type: 'image/jpeg', size });
const FOOTBALL = { id: 's1', athlete_id: 'kid-1', sport_key: 'football', is_primary: true, positions: ['RB'], practice_days: [1, 3], game_day: 5, season_start: '2026-09-01', season_end: '2026-11-30' };
const BASKETBALL = { id: 's2', athlete_id: 'kid-1', sport_key: 'basketball', is_primary: false, positions: [], practice_days: [], game_day: 2 };

// =====================================================================================================================
//  2 · the Week: a failed read is not a week, and a tick made with no signal still shows
// =====================================================================================================================

// The Week screen over a database holding one football player. `down` is the dropped connection: every request
// comes back with no answer. renderApp is the one in js/shell.js reduced to its contract: the screen function runs
// inside a catch, and a throw becomes the Retry screen.
function weekApp(options = {}) {
  const link = { down: false, sessions: [] };
  const a = app({ hash: '#week', week: true, ...options, answer: call => {
    if (link.down) return noAnswer();
    if (options.answer) { const given = options.answer(call); if (given) return given; }
    if (call.op !== 'select') return { data: null, error: null, status: 201 };
    if (call.table === 'athlete_sports') return { data: [FOOTBALL], error: null };
    if (call.table === 'sessions') return { data: link.sessions.slice(), error: null };
    return { data: [], error: null };
  } });
  const { ctx, page, ui } = a;
  page.body.innerHTML = '<main id="screen"></main>';
  const screen = page.body.querySelector('#screen');
  Object.assign(ctx, {
    $: selector => page.document.querySelector(selector),
    ageFrom: () => 11, setAppBg() {}, sportEmojiFor: () => '', sportGradient: () => 'none', sportPattern: () => 'none',
    ownerFirstName: () => 'Pat', topBar: () => '', playbookPath: () => '', railSkeleton: () => '', fillWeekRail: async () => {},
    bindTop() {}, bindPlaybookPath() {}, clickableCard(el, fn) { if (el) el.onclick = fn; }, openAddGoal() {}, openActivity() {},
  });
  ctx.renderApp = async tab => {
    ui.renders.push(tab);
    try { await ctx.screenWeek(); }
    catch (error) { ui.failed.push(error); screen.innerHTML = '<button class="btn" id="ppRetry">Retry</button>'; }
  };
  const snapshot = () => (a.kept.has('pp_week_cache') ? JSON.parse(a.kept.get('pp_week_cache')) : null);
  return { ...a, link, screen, snapshot };
}

// The first day of a fixed week on which the Week offers a tick that is not yet ticked. Which day that is belongs
// to the plan, not to these tests, so it is found rather than assumed.
async function weekWithATick(options) {
  for (const day of [14, 15, 16, 17, 18, 19, 20]) {
    const w = weekApp({ ...options, now: `2026-09-${day}T12:00:00` });
    await w.ctx.renderApp('week');
    assert.deepEqual(w.ui.failed, [], 'the week loads when the reads come back');
    const tick = w.screen.querySelectorAll('[data-tick]').find(b => !b.classList.contains('on'));
    if (tick) return { w, tick, day: +tick.getAttribute('data-tick') };
  }
  assert.fail('no day of the week offered a tick');
}

test('2: a tick made with no signal shows as ticked, is queued once, and is what the offline snapshot keeps', async () => {
  const { w, day } = await weekWithATick();
  assert.deepEqual(w.snapshot().done, [], 'nothing is ticked to begin with');
  const planned = w.snapshot().days;

  w.link.down = true; w.ctx.navigator.onLine = false;
  await press(w.screen.querySelector(`[data-tick="${day}"]`)); await settle();

  assert.deepEqual(w.ops().map(op => op.kind_op), ['session_done'], 'the change is in the outbox, once');
  assert.deepEqual(w.ui.failed, [], 'the redraw is not the Retry screen');
  const after = w.screen.querySelector(`[data-tick="${day}"]`);
  assert.ok(after, 'the week is still the week');
  assert.ok(after.classList.contains('on'), 'the day shows as ticked');
  assert.equal(after.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(w.snapshot().done, [day], 'the snapshot the offline screen shows carries the tick');
  assert.deepEqual(w.snapshot().days, planned, 'and the same plan, not a generic one');
  assert.equal(w.ops()[0].done_on, w.run(`dateForDayIndex(${day})`));

  // Undo, still with no signal: queued, shown as not ticked, and the snapshot follows.
  await press(w.screen.querySelector(`[data-tick="${day}"]`)); await settle();
  assert.deepEqual(w.ops().map(op => op.kind_op), ['session_done', 'session_undo']);
  assert.equal(w.screen.querySelector(`[data-tick="${day}"]`).classList.contains('on'), false);
  assert.deepEqual(w.snapshot().done, []);
});

test('2: reads that fail stop the screen and never replace the saved week', async () => {
  const { w } = await weekWithATick();
  const good = w.kept.get('pp_week_cache');
  assert.ok(good, 'a week that loaded saves its snapshot');

  // The connection drops but the phone still says it is online: the reads fail, the kept reads are not used.
  w.link.down = true;
  await w.ctx.renderApp('week');
  assert.equal(w.ui.failed.length, 1, 'the screen says it could not load');
  assert.ok(w.screen.querySelector('#ppRetry'));
  assert.equal(w.screen.querySelector('[data-day]'), null, 'no week is drawn from failed reads');
  assert.equal(w.kept.get('pp_week_cache'), good, 'the saved week is untouched');

  // The same from a cold start with no signal at all: nothing was read, so there is nothing to draw from.
  const cold = weekApp({ now: '2026-09-16T12:00:00', online: false });
  cold.link.down = true;
  cold.kept.set('pp_week_cache', good);
  await cold.ctx.renderApp('week');
  assert.equal(cold.ui.failed.length, 1);
  assert.equal(cold.kept.get('pp_week_cache'), good);
});

test('2: only a read that got no answer fails the screen for week changes, and family view keeps nothing to redraw from', async () => {
  // The week_exceptions table missing (its migration has not reached this database) hides the Change button; it is
  // not a failed week. This is what the existing weekChangesAvailable check has always meant.
  const missing = weekApp({ now: '2026-09-16T12:00:00', answer: call => (call.table === 'week_exceptions' ? refusal('PGRST205', 404, 'Could not find the table') : null) });
  await missing.ctx.renderApp('week');
  assert.deepEqual(missing.ui.failed, []);
  assert.ok(missing.screen.querySelector('[data-day]'));

  // The same read getting no answer is a failed read like any other.
  const dropped = weekApp({ now: '2026-09-16T12:00:00', answer: call => (call.table === 'week_exceptions' ? noAnswer() : null) });
  await dropped.ctx.renderApp('week');
  assert.equal(dropped.ui.failed.length, 1);
  assert.equal(dropped.snapshot(), null, 'and nothing is saved from it');

  // Family view: with no signal the role cannot be checked, so the reads are not kept and no tick buttons can be
  // drawn from memory. The screen says it could not load.
  const viewer = weekApp({ now: '2026-09-16T12:00:00' });
  viewer.ctx.state.canEdit = false;
  await viewer.ctx.renderApp('week');
  assert.deepEqual(viewer.ui.failed, []);
  assert.equal(viewer.screen.querySelector('[data-tick]'), null, 'family view has no tick buttons');
  viewer.link.down = true; viewer.ctx.navigator.onLine = false; viewer.ctx.state.canEdit = true;   // loadRole() fails open offline
  await viewer.ctx.renderApp('week');
  assert.equal(viewer.ui.failed.length, 1);
  assert.equal(viewer.screen.querySelector('[data-tick]'), null);
});

test('2: kept reads are for one account, one child and one week', () => {
  const a = app({ week: true });
  const sessions = { data: [{ done_on: '2026-09-14', title: 'Speed ladder' }] };
  const reads = [{ data: [] }, { data: [] }, sessions, { data: [] }, { data: [] }, { data: [] }];
  a.ctx.weekReadsCheck(reads, 'kid-1', '2026-09-14');
  assert.equal(a.ctx.weekReadsKept('kid-1', '2026-09-14'), null, 'never used while there is signal');
  a.ctx.navigator.onLine = false;
  assert.equal(a.ctx.weekReadsKept('kid-1', '2026-09-14'), reads);
  assert.equal(a.ctx.weekReadsKept('kid-2', '2026-09-14'), null, 'another child');
  assert.equal(a.ctx.weekReadsKept('kid-1', '2026-09-21'), null, 'another week');

  a.ctx.weekNoteTick('kid-1', '2026-09-15', 'Reliable hands', true);
  a.ctx.weekNoteTick('kid-1', '2026-09-15', 'Reliable hands', true);
  a.ctx.weekNoteTick('kid-1', '2026-09-14', 'Speed ladder', false);
  assert.deepEqual(plain(a.ctx.weekReadsKept('kid-1', '2026-09-14')[2].data), [{ done_on: '2026-09-15', title: 'Reliable hands' }], 'a tick is noted once, an undo takes it out');
  assert.deepEqual(sessions.data, [{ done_on: '2026-09-14', title: 'Speed ladder' }], 'the response that was read is not changed in place');

  a.ctx.state.user = { id: 'parent-2' };
  assert.equal(a.ctx.weekReadsKept('kid-1', '2026-09-14'), null, 'another account on the same phone');

  // A failed read throws before anything is kept.
  const b = app({ week: true, online: false });
  assert.throws(() => b.ctx.weekReadsCheck([{ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } }, {}, {}, {}, {}, {}], 'kid-1', '2026-09-14'));
  assert.equal(b.ctx.weekReadsKept('kid-1', '2026-09-14'), null);
});

test('2: the check runs before the snapshot is saved (source)', () => {
  const week = read('js/screen-week.js');
  const body = week.slice(week.indexOf('async function screenWeek(){'));
  assert.ok(body.indexOf('weekReadsCheck(reads, a.id, weekStart)') > 0);
  assert.ok(body.indexOf('weekReadsCheck(reads, a.id, weekStart)') < body.indexOf('owSaveWeek({'), 'a failed read throws before owSaveWeek is reached');
});

// =====================================================================================================================
//  4 · a game belongs to the sport tab it was logged from
// =====================================================================================================================

test('4: "+ Game" on a sport tab saves the game under that sport and offers that sport\'s stats', async () => {
  const a = app({ now: '2026-09-16T12:00:00' });   // a Wednesday: basketball's game day here, not football's
  a.ctx.state.athleteSports = [FOOTBALL, BASKETBALL];
  a.ctx.state.activeSportKey = 'basketball';
  a.ctx.openLogGame();
  assert.equal(a.run('LG.row.sport_key'), 'basketball');
  assert.equal(a.run('LG.prefill.fromPlan'), true, "the game is dated from basketball's game day");
  assert.equal(a.run('LG.row.game_date'), '2026-09-16');

  await press(a.page.top().querySelector('#lgSave'));
  assert.equal(a.db.of('games', 'upsert')[0].args.sport_key, 'basketball');
  const offered = a.page.top().querySelectorAll('.lg-stat').map(el => el.dataset.k);
  assert.deepEqual(offered, plain(a.run("statPresetsFor('basketball', [])")));
  assert.notDeepEqual(offered, plain(a.run("statPresetsFor('football', ['RB'])")));
});

test('4: a time, a throw and a judge\'s score can be typed on a phone', async () => {
  // The digits-only keypad of an iPhone has no point and no colon.
  const keypads = async sport => {
    const a = app(); a.ctx.state.athleteSports = [{ ...FOOTBALL, sport_key: sport, positions: [] }];
    a.ctx.openLogGame(); await press(a.page.top().querySelector('#lgSave'));
    return Object.fromEntries(a.page.top().querySelectorAll('.lg-stat').map(el => [el.dataset.k, el.querySelector('input').getAttribute('inputmode')]));
  };
  assert.deepEqual(await keypads('swimming'), { Time: 'text', Place: 'numeric', Split: 'text' });
  assert.deepEqual(await keypads('track'), { Place: 'numeric', Time: 'text', Distance: 'text' });
  assert.deepEqual(await keypads('gymnastics'), { 'All-around': 'decimal', Vault: 'decimal', Beam: 'decimal', Floor: 'decimal' });
  assert.deepEqual(await keypads('cheer'), { 'Routine score': 'decimal', 'Stunts hit': 'numeric' });
  assert.deepEqual(await keypads('football'), { Tackles: 'numeric', Catches: 'numeric', Carries: 'numeric' });
});

test('4: the primary sport is used when the tab is not one of the athlete\'s sports, and an edit keeps the game\'s own sport', async () => {
  const a = app();
  a.ctx.state.athleteSports = [FOOTBALL, BASKETBALL];
  a.ctx.state.activeSportKey = 'football';
  a.ctx.openLogGame();
  assert.equal(a.run('LG.row.sport_key'), 'football');
  a.page.top().remove();

  a.ctx.state.activeSportKey = 'general';
  a.ctx.openLogGame();
  assert.equal(a.run('LG.row.sport_key'), 'football');
  a.page.top().remove();

  // Editing a basketball game while the football tab is the one showing.
  a.ctx.state.activeSportKey = 'football';
  await a.ctx.openLogGame({ id: 'g1', athlete_id: 'kid-1', sport_key: 'basketball', game_date: '2026-09-09', stats: {} });
  assert.equal(a.run('LG.sport'), 'basketball');
  assert.equal(a.run('LG.row.sport_key'), 'basketball');
  a.page.top().remove();

  // Editing a game from a sport the athlete no longer has: still that sport, with its stats and no
  // positions borrowed from the primary.
  await a.ctx.openLogGame({ id: 'g2', athlete_id: 'kid-1', sport_key: 'lacrosse', game_date: '2026-04-11', stats: {} });
  assert.equal(a.run('LG.sport'), 'lacrosse');
  assert.deepEqual(plain(a.run('LG.positions')), []);
  assert.deepEqual(plain(a.run('statPresetsFor(LG.sport, LG.positions)')), ['Goals', 'Assists', 'Ground balls']);
});

// =====================================================================================================================
//  8 · photos chosen with no signal are queued once, and nothing says "Upload failed"
// =====================================================================================================================

test('8: Add media with no signal queues each file once and does not report a failure', async () => {
  const a = app({ online: false, answer: () => noAnswer() });
  a.ctx.openAddMedia([]);
  const sheet = a.page.top();
  sheet.querySelector('#mf').files = [photo('one.jpg'), photo('two.jpg')];
  await press(sheet.querySelector('#save'));

  assert.equal(a.ops('media_upload').length, 2, 'two files, two queued uploads');
  assert.deepEqual(a.ops('media_upload').map(op => op.blob.name), ['one.jpg', 'two.jpg']);
  assert.equal(a.db.of('storage:athlete-media', 'upload').length, 0, 'no upload is attempted with no signal');
  assert.equal(a.page.top(), null, 'the sheet closes');
  assert.deepEqual(a.ui.toasts, ["Saved. Will upload when you're back online."]);
  assert.deepEqual(a.ui.renders, [], 'Journey cannot be read back with no signal, so it is left alone');
});

test('8: a game\'s photos chosen with no signal are queued once, not twice', async () => {
  const a = app({ online: false, answer: () => noAnswer() });
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  await press(a.page.top().querySelector('#lgSave'));
  const step2 = a.page.top();
  step2.querySelector('#lgFiles').files = [photo('one.jpg'), photo('two.jpg')];
  await press(step2.querySelector('#lgDone'));
  await settle();

  assert.equal(a.ops('media_upload').length, 2);
  assert.ok(a.ops('media_upload').every(op => op.game_id === a.run('LG.id')), 'each is tied to the game');
  assert.deepEqual(plain(a.run('LG.saved')), { offline: true, queued: 2, held: 0, left: [] }, 'finding 17: the offline flag survives the photo count');
});

test('8: when an upload fails part way, only the files not yet dealt with are queued', async () => {
  let uploads = 0;
  const a = app({ answer: call => (call.op === 'upload' && ++uploads === 2 ? noAnswer() : null) });
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  await press(a.page.top().querySelector('#lgSave'));
  const step2 = a.page.top();
  step2.querySelector('#lgFiles').files = [photo('one.jpg'), photo('two.jpg'), photo('three.jpg')];
  await press(step2.querySelector('#lgDone'));
  await settle();

  assert.equal(a.db.of('media', 'insert').length, 1, 'the first file went up and was recorded');
  assert.deepEqual(a.ops('media_upload').map(op => op.blob.name), ['two.jpg', 'three.jpg'], 'the first file is not queued to go up again');
  assert.equal(a.run('LG.saved.queued'), 2);
});

test('8: a large file held for Wi-Fi is queued once and the rest go up now', async () => {
  const a = app();
  a.ctx.navigator.connection = { type: 'cellular' };
  const result = plain(await a.ctx.uploadMedia([photo('clip.mp4', 60 * 1024 * 1024), photo('one.jpg')], { gameId: 'g1' }));
  assert.deepEqual(result, { uploaded: 1, queued: 1, heldForWifi: 1 });
  assert.deepEqual(a.db.of('storage:athlete-media', 'upload').map(c => c.file.name), ['one.jpg']);
  assert.deepEqual(a.ops('media_upload').map(op => [op.blob.name, op.hold_for_wifi]), [['clip.mp4', true]]);
  assert.deepEqual(a.ui.toasts, ['1 large file will upload on Wi-Fi']);
});

test('8: a file the outbox could not take is not counted as queued', async () => {
  const a = app({ online: false, answer: () => noAnswer() });
  a.box.full = true;
  const taken = plain(await a.ctx.owQueueMedia([photo('one.jpg')], {}));
  assert.deepEqual(taken, { queued: 0, heldForWifi: 0, files: [] });
  // So Add media still tries it, fails, and says so, where it used to say nothing and lose the photo.
  a.ctx.openAddMedia([]);
  const sheet = a.page.top();
  sheet.querySelector('#mf').files = [photo('one.jpg')];
  await press(sheet.querySelector('#save'));
  assert.match(sheet.querySelector('#merr').textContent, /^Upload failed\./);
  assert.ok(a.page.top(), 'the sheet stays open');
});

// =====================================================================================================================
//  9 · a shutout keeps its score
// =====================================================================================================================

test('9: a score entered on one side makes the other side nil, so the result is known', async () => {
  const a = app();
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  const sheet = a.page.top();
  const plus = side => sheet.querySelector(`[data-side="${side}"]`).querySelectorAll('button').find(b => b.dataset.d === '1');

  await press(plus('our')); await press(plus('our')); await press(plus('our'));
  assert.deepEqual(plain(a.run('[LG.row.our_score, LG.row.their_score, LG.row.result]')), [3, 0, 'win']);
  assert.equal(sheet.querySelector('#lgTheir').value, '0', 'the untouched side reads 0, not a dash');
  assert.equal(sheet.querySelector('#lgResultLine').textContent, '3 to 0. Win', 'the numbers are for a screen reader, which is on the button');

  await press(sheet.querySelector('#lgSave'));
  const saved = a.db.of('games', 'upsert')[0].args;
  assert.deepEqual([saved.our_score, saved.their_score, saved.result], [3, 0, 'win']);
});

test('9: a score can be typed, because 48 to 45 was 93 taps', async () => {
  const a = app();
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  const sheet = a.page.top(), our = sheet.querySelector('#lgOur'), their = sheet.querySelector('#lgTheir');
  const row = () => plain(a.run('[LG.row.our_score, LG.row.their_score, LG.row.result]'));
  const says = () => [our.value, their.value, sheet.querySelector('#lgResultLine').textContent];
  const step = (side, d) => sheet.querySelector(`[data-side="${side}"]`).querySelectorAll('button').find(b => b.dataset.d === d);
  const pick = r => sheet.querySelectorAll('#lgRes .chip').find(c => c.dataset.r === r);
  assert.deepEqual([...says(), our.getAttribute('placeholder')], ['', '', '', '–'], 'no score yet, and not nil-nil');

  await press(pick('loss'));
  our.write('48');
  assert.deepEqual([row(), says(), pick('loss').classList.contains('on')], [[48, 0, 'win'], ['48', '0', 'Win'], false]);
  their.write('45');
  assert.deepEqual([row(), says()], [[48, 45, 'win'], ['48', '45', 'Win']]);
  // Letters and signs are not part of a score.
  their.write('-5o1');
  assert.deepEqual([row(), says()], [[48, 51, 'loss'], ['48', '51', 'Loss']]);
  // Emptied: nothing is written over what is being typed, and once the box is left it says what it counts as.
  our.write('');
  assert.deepEqual([row(), says()], [[0, 51, 'loss'], ['', '51', 'Loss']]);
  our.onchange();
  assert.equal(our.value, '0');
  // The steps go on from what was typed.
  our.write('50'); await press(step('our', '1')); await press(step('their', '-1'));
  assert.deepEqual([row(), says()], [[51, 50, 'win'], ['51', '50', '51 to 50. Win']]);
  // Never below nothing.
  their.write('1'); await press(step('their', '-1')); await press(step('their', '-1'));
  assert.deepEqual([row(), says()], [[51, 0, 'win'], ['51', '0', '51 to 0. Win']]);
  // And back to a result without a score.
  await press(pick('tie'));
  assert.deepEqual([row(), says()], [[null, null, 'tie'], ['', '', 'Tie']]);
  their.onchange();
  assert.equal(their.value, '', 'leaving an empty box does not make it nil');

  their.write('7');
  await press(sheet.querySelector('#lgSave'));
  const saved = a.db.of('games', 'upsert')[0].args;
  assert.deepEqual([saved.our_score, saved.their_score, saved.result], [0, 7, 'loss']);
});

test('9: a stale Won or Lost pick does not outlive a score entered on one side', async () => {
  const a = app();
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  const sheet = a.page.top();
  await press(sheet.querySelectorAll('#lgRes .chip').find(c => c.dataset.r === 'win'));
  assert.equal(a.run('LG.row.result'), 'win');
  // They lost 0-2 after all, and enter only the other team's score.
  const theirPlus = sheet.querySelector('[data-side="their"]').querySelectorAll('button').find(b => b.dataset.d === '1');
  await press(theirPlus); await press(theirPlus);
  assert.deepEqual(plain(a.run('[LG.row.our_score, LG.row.their_score, LG.row.result]')), [0, 2, 'loss']);
});

// =====================================================================================================================
//  10 · Journey is drawn again once the game is saved, and a game can be deleted
// =====================================================================================================================

test('10: Journey is drawn again as soon as the game is saved, under the sheet the parent is still in', async () => {
  const a = app({ hash: '#journey' });
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  await press(a.page.top().querySelector('#lgSave'));
  assert.deepEqual(a.ui.renders, ['journey']);
  assert.equal(a.page.open().length, 1, 'one sheet is open');
  assert.match(a.page.top().innerHTML, /Anything worth noting\?/, 'and it is the second step');

  // Not when another screen is showing, and not when the game only reached the outbox.
  const elsewhere = app({ hash: '#profile' });
  elsewhere.ctx.openLogGame();
  await press(elsewhere.page.top().querySelector('#lgSave'));
  assert.deepEqual(elsewhere.ui.renders, []);

  const offline = app({ online: false, answer: () => noAnswer() });
  offline.ctx.openLogGame();
  await press(offline.page.top().querySelector('#lgSave'));
  assert.deepEqual(offline.ui.renders, []);
  assert.equal(offline.ops('game_log').length, 1);
});

const GAME = { id: 'g1', athlete_id: 'kid-1', sport_key: 'football', game_date: '2026-09-12', opponent: 'Northside Hawks', home_away: 'home', season: 'Fall 2026',
  our_score: 14, their_score: 7, result: 'win', notes: 'Broke two tackles.', note_improve: 'Ball security.', stats: { TD: '2', 'Rush yds': '61', 'Fumbles lost': '1' }, created_by: 'parent-1' };

test('10: a game can be deleted from its edit sheet, after a confirm, and its photos are left alone', async () => {
  const a = app({ answer: call => (call.table === 'games' && call.op === 'delete' ? { data: [{ id: 'g1' }], error: null, status: 200 } : null) });
  a.ctx.state.athleteSports = [FOOTBALL];

  a.ctx.openLogGame();
  assert.equal(a.page.top().querySelector('#lgDelete'), null, 'a game that is not saved yet has nothing to delete');
  a.page.top().remove();

  await a.ctx.openLogGame({ ...GAME });
  await press(a.page.top().querySelector('#lgDelete'));
  const confirm = a.page.top();
  assert.equal(a.page.open().length, 1, 'the edit sheet gives way to the question');
  assert.match(confirm.textContent, /Delete this game\?/);
  assert.ok(confirm.textContent.includes(a.ctx.fmtDate('2026-09-12') + ' vs Northside Hawks.'));
  assert.match(confirm.textContent, /Photos from this game stay in the gallery\./);
  assert.match(confirm.textContent, /This cannot be undone\./);
  assert.equal(a.db.of('games', 'delete').length, 0, 'nothing is deleted until the parent says so');

  await press(confirm.querySelector('#lgDelYes'));
  const del = a.db.of('games', 'delete')[0];
  assert.deepEqual(del.filters, [['eq', 'id', 'g1'], ['eq', 'athlete_id', 'kid-1']]);
  assert.equal(del.returning, 'id');
  assert.equal(a.db.of('media').length + a.db.of('storage:athlete-media').length, 0, 'no photo row or file is touched');
  assert.deepEqual(a.ui.toasts, ['Game deleted']);
  assert.deepEqual(a.ui.renders, ['journey']);
  assert.equal(a.page.top(), null);
});

test('10: "Keep it" deletes nothing, and a delete the database refuses says so', async () => {
  // Row-level security refuses a delete as zero rows with no error.
  const a = app({ answer: call => (call.table === 'games' && call.op === 'delete' ? { data: [], error: null, status: 200 } : null) });
  await a.ctx.openLogGame({ ...GAME });
  await press(a.page.top().querySelector('#lgDelete'));
  await press(a.page.top().querySelector('#lgDelNo'));
  assert.equal(a.page.top(), null);
  assert.equal(a.db.of('games', 'delete').length, 0);

  await a.ctx.openLogGame({ ...GAME });
  await press(a.page.top().querySelector('#lgDelete'));
  const yes = a.page.top().querySelector('#lgDelYes');
  await press(yes);
  assert.deepEqual(a.ui.toasts, ['Could not delete that game']);
  assert.deepEqual(a.ui.renders, []);
  assert.ok(a.page.top(), 'the question stays');
  assert.equal(yes.disabled, false, 'and can be answered again');
});

test('10: deleting a game clears what was waiting in the outbox for it', async () => {
  const a = app({ answer: call => (call.table === 'games' && call.op === 'delete' ? { data: [{ id: 'g1' }], error: null } : null) });
  await a.ctx.owQueue({ kind_op: 'game_log', row: { ...GAME, opponent: 'An edit made with no signal' } });
  await a.ctx.owQueue({ kind_op: 'game_log', row: { ...GAME, id: 'g2' } });
  await a.ctx.owQueue({ kind_op: 'media_upload', game_id: 'g1', path: 'kid-1/x.jpg', blob: photo('x.jpg') });
  await a.ctx.owQueue({ kind_op: 'media_upload', game_id: 'g2', path: 'kid-1/y.jpg', blob: photo('y.jpg') });

  await a.ctx.openLogGame({ ...GAME });
  await press(a.page.top().querySelector('#lgDelete'));
  await press(a.page.top().querySelector('#lgDelYes'));

  assert.deepEqual(a.ops('game_log').map(op => op.row.id), ['g2'], 'a queued edit cannot bring the deleted game back');
  assert.deepEqual(a.ops('media_upload').map(op => [op.blob.name, op.game_id]), [['x.jpg', null], ['y.jpg', 'g2']], 'its queued photo is kept, without the link');
});

test('10: the database lets a family editor delete a game, and unlinks its photos (source)', () => {
  const dir = path.join(base, 'supabase', 'migrations');
  const sql = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n').replace(/\r\n/g, '\n');
  assert.match(sql, /create policy games_delete on public\.games for delete using \(private\.can_edit_athlete\(athlete_id\)\);/);
  assert.doesNotMatch(sql, /drop policy (if exists )?"?games_delete"?/);
  assert.match(sql, /game_id uuid references public\.games\(id\) on delete set null/);
});

// =====================================================================================================================
//  11 · one refused change does not block the outbox
// =====================================================================================================================

const tickOp = (title, extra = {}) => ({ kind_op: 'session_done', athlete_id: 'kid-1', done_on: '2026-09-15', title, created_by: 'parent-1', ...extra });

test('11: a change the server refuses is set aside and the ones behind it still sync', async () => {
  const a = app({ answer: call => (call.op === 'upsert' && call.args.title === 'Refused' ? refusal('42501', 403) : null) });
  a.page.body.innerHTML = '<div id="owBadge" hidden></div>';
  await a.ctx.owQueue(tickOp('Refused'));
  await a.ctx.owQueue(tickOp('Reliable hands'));
  await a.ctx.owQueue({ kind_op: 'game_log', row: { ...GAME } });

  const result = plain(await a.ctx.owFlush());
  assert.deepEqual(result, { sent: 2, left: 1, refused: 1 });
  assert.deepEqual(a.db.calls.map(c => c.table), ['sessions', 'sessions', 'games'], 'every change was tried, in order');
  assert.deepEqual(a.ops().map(op => [op.title, op.refused, op.refused_by]), [['Refused', 1, 'parent-1']], 'the refused change is kept, with a count');
  assert.deepEqual(a.ui.reported, ['outbox:refused:session_done'], 'and reported, not lost quietly');

  // Tried again on later flushes, then left alone: still in the outbox, no longer asked of the server.
  await a.ctx.owFlush(); await a.ctx.owFlush();
  assert.equal(a.ops()[0].refused, 3);
  const asked = a.db.calls.length;
  assert.deepEqual(plain(await a.ctx.owFlush()), { sent: 0, left: 1, refused: 0 });
  assert.equal(a.db.calls.length, asked, 'no fourth request');
  assert.equal(a.ops().length, 1, 'never deleted');
  await settle();
  assert.equal(a.page.body.querySelector('#owBadge').textContent, '1 change could not be saved', 'the count the offline screen shows says so');

  // Another account on the same phone is not asked to send it, and is not told about it: it is parent-1's.
  a.ctx.state.user = { id: 'parent-2' };
  assert.deepEqual(plain(await a.ctx.owFlush()), { sent: 0, left: 1, refused: 0 });
  assert.equal(a.db.calls.length, asked, 'nothing of parent-1 is sent under parent-2');
  assert.deepEqual([a.ops()[0].refused, a.ops()[0].refused_by], [3, 'parent-1']);
  await settle();
  assert.equal(a.page.body.querySelector('#owBadge').hidden, true, 'and parent-2 sees no count for changes that are not theirs');
});

test('11: a change waits for the account that made it', async () => {
  const a = app();
  a.page.body.innerHTML = '<div id="owBadge" hidden></div>';
  await a.ctx.owQueue(tickOp('Reliable hands'));
  assert.equal(a.ops()[0].queued_by, 'parent-1', 'the outbox records whose change it is');

  // A second parent signs in on the same phone. The tick used to be written under their sign-in.
  a.ctx.state.user = { id: 'parent-2' };
  assert.deepEqual(plain(await a.ctx.owFlush()), { sent: 0, left: 1, refused: 0 });
  assert.deepEqual(plain(await a.ctx.owSendHeldNow()), { sent: 0, left: 1, refused: 0 }, '"Send now" does not send it either');
  assert.equal(a.db.calls.length, 0);
  await settle();
  assert.equal(a.page.body.querySelector('#owBadge').hidden, true);

  // The first parent comes back, and it goes.
  a.ctx.state.user = { id: 'parent-1' };
  assert.deepEqual(plain(await a.ctx.owFlush()), { sent: 1, left: 0, refused: 0 });
  assert.equal(a.db.of('sessions', 'upsert').length, 1);
});

test('11: a change queued before the outbox recorded whose it was is still sent, and a refusal counts for one account', async () => {
  const a = app({ answer: call => (call.op === 'upsert' ? refusal('42501', 403) : null) });
  // As an older build left it: no queued_by.
  a.outbox.set('old-1', { id: 'old-1', queued_at: 1, ...tickOp('Refused') });
  await a.ctx.owFlush(); await a.ctx.owFlush(); await a.ctx.owFlush();
  assert.deepEqual([a.ops()[0].refused, a.ops()[0].refused_by], [3, 'parent-1']);
  const asked = a.db.calls.length;
  await a.ctx.owFlush();
  assert.equal(a.db.calls.length, asked, 'set aside for parent-1');

  a.ctx.state.user = { id: 'parent-2' };
  await a.ctx.owFlush();
  assert.equal(a.db.calls.length, asked + 1, 'another account gets its own tries');
  assert.deepEqual([a.ops()[0].refused, a.ops()[0].refused_by], [1, 'parent-2']);
});

test('11: no answer still stops the flush, and counts against nothing', async () => {
  const a = app({ answer: call => (call.op === 'upsert' ? noAnswer() : null) });
  await a.ctx.owQueue(tickOp('First'));
  await a.ctx.owQueue(tickOp('Second'));
  assert.deepEqual(plain(await a.ctx.owFlush()), { sent: 0, left: 2, refused: 0 });
  assert.equal(a.db.calls.length, 1, 'the rest are not hammered at a dead connection');
  assert.ok(a.ops().every(op => op.refused === undefined));
  assert.deepEqual(a.ui.reported, []);
});

test('11: what counts as the server saying no', () => {
  const a = app();
  const refused = (error, status) => a.ctx.owRefused(error, status);
  // The server answered and said no to this change.
  assert.equal(refused({ message: 'new row violates row-level security policy', code: '42501' }, 403), true, 'access removed');
  assert.equal(refused({ message: 'violates foreign key constraint', code: '23503' }, 409), true, 'the child or the game is gone');
  assert.equal(refused({ message: 'invalid input syntax for type date', code: '22007' }, 400), true);
  assert.equal(refused({ message: 'new row violates row-level security policy', statusCode: '403', status: 400 }), true, 'storage says no');
  assert.equal(refused({ message: 'violates check constraint', code: '23514' }), true, 'a database code with no status still proves an answer');
  // No answer, a server in trouble, or a sign-in that has lapsed: nothing is known about the change itself.
  assert.equal(refused({ message: 'TypeError: Failed to fetch', code: '' }, 0), false);
  assert.equal(refused(new TypeError('Failed to fetch')), false);
  assert.equal(refused({ message: 'upstream timeout', code: '' }, 503), false);
  assert.equal(refused({ message: 'Could not query the database for the schema cache', code: 'PGRST002' }, 503), false);
  assert.equal(refused({ message: 'canceling statement due to statement timeout', code: '57014' }, 500), false);
  assert.equal(refused({ message: 'JWT expired', code: 'PGRST301' }, 401), false);
  assert.equal(refused({ message: 'new row violates row-level security policy', code: '42501' }, 401), false, 'signed out, not refused');
  assert.equal(refused({ message: 'jwt expired', statusCode: '403', status: 400 }), false, 'storage with a lapsed sign-in');
  assert.equal(refused({ message: 'Invalid Compact JWS', statusCode: '403', status: 400 }), false, 'storage with a broken sign-in');
  assert.equal(refused({ message: 'Too Many Requests' }, 429), false);
  // Something between the phone and the server answering for it: a status, but not the database's own code.
  assert.equal(refused({ message: '<html><title>Sign in to this network</title></html>' }, 403), false);
  assert.equal(refused({ message: 'no Route matched with those values' }, 404), false);
  a.ctx.navigator.onLine = false;
  assert.equal(refused({ message: 'new row violates row-level security policy', code: '42501' }, 403), false, 'never while there is no signal');
});

// =====================================================================================================================
//  12 · getting signal back redraws the Week only when the Week is showing
// =====================================================================================================================

async function reconnect({ body, hash, answer }) {
  const a = app({ hash, answer });
  a.ctx.state.shownTab = hash.slice(1);
  a.page.body.innerHTML = body;
  a.ctx.owInit();
  await settle();
  await a.ctx.owQueue(tickOp('Reliable hands'));
  await a.listeners.online();
  return a;
}

test('12: a synced change does not pull the parent off the screen they are on', async () => {
  const profile = await reconnect({ hash: '#profile', body: '<main id="screen"><input id="firstName" value="Sa"/></main>' });
  assert.deepEqual(profile.ui.toasts, ['Synced 1 change'], 'the change still syncs, and says so');
  assert.deepEqual(profile.ui.renders, [], 'Profile is left as it is');
  assert.equal(profile.ops().length, 0);

  // A form that takes over the whole page leaves the address where it was: the Week is not what is showing.
  const form = await reconnect({ hash: '#week', body: '<div class="pad"><h2>Add a child</h2><input id="fn" value="Jo"/></div>' });
  assert.deepEqual(form.ui.renders, []);

  // The activity screen is reached from the Week and is not the Week.
  const activity = await reconnect({ hash: '#activity', body: '<main id="screen"><div class="act-hero">Reliable hands</div></main>' });
  assert.deepEqual(activity.ui.renders, []);
});

test('12: the Week is redrawn when it is what is showing, its Retry screen included', async () => {
  const week = await reconnect({ hash: '#week', body: '<main id="screen"><div class="day" data-day="0"></div></main>' });
  assert.deepEqual(week.ui.renders, ['week']);

  const retry = await reconnect({ hash: '#week', body: '<main id="screen"><button class="btn" id="ppRetry">Retry</button></main>' });
  assert.deepEqual(retry.ui.renders, ['week']);

  // Another tab's Retry screen is that tab's: the Journey's (see 26), and Growth's. Growth's used to be left up.
  const other = await reconnect({ hash: '#journey', body: '<main id="screen"><button class="btn" id="ppRetry">Retry</button></main>' });
  assert.deepEqual(other.ui.renders, ['journey']);
  const third = await reconnect({ hash: '#growth', body: '<main id="screen"><button class="btn" id="ppRetry">Retry</button></main>' });
  assert.deepEqual(third.ui.renders, ['growth']);

  // A refused change is said out loud, and the Week is redrawn so it shows what the server really has.
  const refused = await reconnect({ hash: '#week', body: '<main id="screen"><div class="day" data-day="0"></div></main>', answer: call => (call.op === 'upsert' ? refusal('42501', 403) : null) });
  assert.deepEqual(refused.ui.toasts, ['1 change could not be saved']);
  assert.deepEqual(refused.ui.renders, ['week']);
});

// =====================================================================================================================
//  13 · a game cannot be dated tomorrow
// =====================================================================================================================

test('a game logged before this child\'s sports are known is not filed under the last child\'s', () => {
  // Switched to Riley with no signal: the list in hand is still Sam's. Riley's game was saved as Sam's sport, on Sam's
  // usual game day, with Sam's stats to fill in.
  const a = app({ now: '2026-09-19T12:00:00' });                 // a Saturday, the day Sam plays football
  a.ctx.state.active = { id: 'kid-2', first_name: 'Riley' };
  a.ctx.state.athleteSports = [FOOTBALL]; a.ctx.state.activeSportKey = 'football';
  a.ctx.openLogGame();
  assert.equal(a.run('LG.row.sport_key'), null, 'the Journey files a game with no sport under the child\'s main one');
  assert.equal(a.run('LG.prefill.fromPlan'), false);

  // Not read at all yet: the app was opened on another tab.
  const early = app({ now: '2026-09-19T12:00:00' });
  delete early.ctx.state.athleteSports;
  early.ctx.openLogGame();
  assert.equal(early.run('LG.row.sport_key'), null);

  // Known, and there are none: still "general", as before.
  const none = app({ now: '2026-09-19T12:00:00' });
  none.ctx.state.athleteSports = [];
  none.ctx.openLogGame();
  assert.equal(none.run('LG.row.sport_key'), 'general');
});

test('the Week asks for a goal and a practice schedule only from somebody who can set them', async () => {
  // Under "you can look, not change", a grandparent was shown "Choose", given the whole goal form, and refused on Save.
  const nothingSet = call => (call.table === 'athlete_sports' ? { data: [{ ...FOOTBALL, practice_days: [], game_day: null }], error: null } : null);
  for (const canEdit of [true, false]) {
    const w = weekApp({ answer: nothingSet });
    w.ctx.state.canEdit = canEdit;
    await w.ctx.renderApp('week');
    assert.deepEqual(w.ui.failed, []);
    assert.match(w.screen.textContent, /This week/);
    assert.deepEqual(['#goalBanner', '#schedBanner'].map(id => !!w.screen.querySelector(id)), [canEdit, canEdit]);
  }
});

test('13: the day before the usual game day is not taken for game day', () => {
  const on = now => { const a = app({ now }); a.ctx.state.athleteSports = [FOOTBALL]; a.ctx.openLogGame(); return [a.run('LG.prefill.fromPlan'), a.run('LG.row.game_date')]; };
  // Football plays on Saturday here (game_day 5, Monday is 0).
  assert.deepEqual(on('2026-09-18T12:00:00'), [false, '2026-09-18'], 'Friday: today, and not "from this week\'s plan"');
  assert.deepEqual(on('2026-09-19T12:00:00'), [true, '2026-09-19'], 'Saturday is game day');
  assert.deepEqual(on('2026-09-20T09:00:00'), [true, '2026-09-19'], 'Sunday morning is logging yesterday\'s game');
  assert.deepEqual(on('2026-09-21T09:00:00'), [false, '2026-09-21']);
});

test('13: a date after today is refused with a plain message and nothing is saved', async () => {
  const a = app({ now: '2026-09-18T12:00:00' });
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  const sheet = a.page.top();
  sheet.querySelector('#lgDate').value = '2026-09-19';
  await press(sheet.querySelector('#lgSave'));
  assert.equal(sheet.querySelector('#lgErr').textContent, 'That date is in the future. Pick today or earlier.');
  assert.equal(a.db.of('games').length, 0);
  assert.equal(a.page.top(), sheet, 'the sheet stays on the first step');

  sheet.querySelector('#lgDate').value = '2026-09-18';
  await press(sheet.querySelector('#lgSave'));
  assert.equal(a.db.of('games', 'upsert')[0].args.game_date, '2026-09-18');
});

// =====================================================================================================================
//  16 · a photo is not called deleted while its file is still stored
// =====================================================================================================================

// The photo is open, and Delete has been pressed in it. `del` is the Delete of the question that follows.
async function viewer(answer, { kind = 'photo', urls = { 'kid-1/a.jpg': 'https://signed.invalid/a.jpg' } } = {}) {
  const a = app({ answer });
  a.ctx.state.jrnMedia = { byId: { m1: { id: 'm1', path: 'kid-1/a.jpg', kind, caption: null, taken_on: '2026-09-12' } }, urls, byGame: {} };
  a.ctx.openMediaViewer('m1');
  await press(a.page.body.querySelector('#mvDel'));
  return { a, question: a.page.top(), del: a.page.top().querySelector('#mvDelYes') };
}

test('16: a photo or a clip is asked about before it is deleted, and "Keep it" keeps it', async () => {
  const { a, question } = await viewer(() => null);
  assert.equal(question.querySelector('h3').textContent, 'Delete this photo?');
  assert.match(question.textContent, /It is removed from Journey for everyone who can see it\. This cannot be undone\. To keep a copy, save it to your phone first\./);
  assert.deepEqual(a.db.calls, [], 'nothing is deleted by the first tap');
  await press(question.querySelector('#mvKeep'));
  assert.equal(a.page.body.querySelectorAll('.modal-bg').length, 0);
  assert.ok(a.page.body.querySelector('.mv'), 'the photo is still open');
  assert.deepEqual([a.db.calls, a.ui.toasts], [[], []]);

  // Without its picture there is no Save to phone to send them to.
  const clip = await viewer(() => null, { kind: 'video', urls: {} });
  assert.equal(clip.question.querySelector('h3').textContent, 'Delete this video?');
  assert.doesNotMatch(clip.question.textContent, /save it to your phone/);
});

test('16: when the file cannot be removed the row is kept and the parent is told', async () => {
  const { a, del } = await viewer(call => (call.op === 'remove' ? { data: null, error: { message: 'Failed to fetch' } } : null));
  await press(del);
  assert.equal(a.db.of('media', 'delete').length, 0, 'the row that lists the photo is not deleted');
  assert.deepEqual(a.ui.toasts, ['Could not delete']);
  assert.deepEqual(a.ui.renders, []);
  assert.equal(del.textContent, 'Delete');
  assert.equal(del.disabled, false, 'so it can be tried again');
  assert.ok(a.page.body.querySelector('.mv'), 'the photo is still open');
});

test('16: file first, then the row, then "Deleted"', async () => {
  const { a, del } = await viewer(() => null);
  await press(del);
  assert.equal(a.page.body.querySelectorAll('.modal-bg, .mv').length, 0, 'the question and the photo are closed');
  assert.deepEqual(a.db.calls.map(c => [c.table, c.op]), [['storage:athlete-media', 'remove'], ['media', 'delete']]);
  assert.deepEqual(plain(a.db.calls[0].paths), ['kid-1/a.jpg']);
  assert.deepEqual(a.ui.toasts, ['Deleted']);
  assert.deepEqual(a.ui.renders, ['journey']);
});

// =====================================================================================================================
//  17 · the saved screen does not count what it could not count
// =====================================================================================================================

async function logAGame(a, { season = 'Fall 2026' } = {}) {
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  a.page.top().querySelector('#lgSeason').value = season;
  await press(a.page.top().querySelector('#lgSave'));
  await press(a.page.top().querySelector('#lgSkip'));
  await settle();
  return a.page.top().textContent;
}

test('17: a count that could not be read is left out, not shown as "Game 0"', async () => {
  const failed = await logAGame(app({ answer: call => (call.table === 'games' && call.op === 'select' ? noAnswer() : null) }));
  assert.match(failed, /In the book\./);
  assert.match(failed, /Sam's game is saved\./);
  assert.doesNotMatch(failed, /Game 0|0th|Game null/);

  const offline = await logAGame(app({ online: false, answer: () => noAnswer() }));
  assert.match(offline, /In the book\./);
  assert.match(offline, /Sam's game is saved\. It will sync when you're back online\./);
  assert.doesNotMatch(offline, /Game 0|0th/);
});

test('17: a read that answers with no games is not counted as "Game 0" either', async () => {
  // The read can come back empty though a game was just saved: the reply was built before the save was visible, or
  // the reader may not see the row. Zero is not a count worth printing.
  const text = await logAGame(app({ answer: call => (call.table === 'games' && call.op === 'select' ? { data: [], error: null } : null) }));
  assert.match(text, /In the book\./);
  assert.match(text, /Sam's game is saved\./);
  assert.doesNotMatch(text, /Game 0|0th|Game null/);
});

test('17: a count that was read is still said', async () => {
  const games = [{ id: 'a', season: 'Fall 2026' }, { id: 'b', season: 'Fall 2026' }, { id: 'c', season: 'Fall 2026' }, { id: 'd', season: 'Spring 2026' }];
  const text = await logAGame(app({ answer: call => (call.table === 'games' && call.op === 'select' ? { data: games, error: null } : null) }));
  assert.match(text, /Game 3, in the book\./);
  assert.match(text, /That's Sam's 3rd game logged in Fall 2026\./);
});

// =====================================================================================================================
//  19 · choosing a primary sport: one or none on the way, never two, and the old one comes back
// =====================================================================================================================

// athlete_sports held in memory. `dropAt` makes the nth request get no answer (it never arrived); `downFrom` does
// that to the nth and every one after it; `lostAt` makes the nth change happen and only its reply go missing;
// `refuseAll` makes every update match no rows, as row-level security does. `seen` is who was primary after each.
function sportsTable({ dropAt = 0, downFrom = 0, lostAt = 0, refuseAll = false, primaries = ['s1'] } = {}) {
  const rows = ['s1', 's2', 's3'].map(id => ({ id, athlete_id: 'kid-1', is_primary: primaries.includes(id) }));
  const now = () => rows.filter(r => r.is_primary).map(r => r.id);
  const seen = [];
  let n = 0;
  const answer = call => {
    if (call.table !== 'athlete_sports' || call.op !== 'update') return null;
    n++;
    if (n === dropAt || (downFrom && n >= downFrom)) { seen.push(now()); return noAnswer(); }
    const hit = refuseAll ? [] : rows.filter(r => call.filters.every(([kind, column, value]) => (kind === 'eq' ? r[column] === value : r[column] !== value)));
    hit.forEach(r => Object.assign(r, call.args));
    seen.push(now());
    return n === lostAt ? noAnswer() : { data: hit.map(r => ({ id: r.id })), error: null };
  };
  return { rows, seen, answer, now };
}
const neverTwo = table => assert.ok(table.seen.every(ids => ids.length <= 1), 'never two primaries, at any point: ' + JSON.stringify(table.seen));

test('19: making a sport primary clears the old one and sets the new one', async () => {
  const table = sportsTable();
  const a = app({ answer: table.answer });
  await a.ctx.setPrimarySport('s2');
  assert.deepEqual(table.now(), ['s2']);
  neverTwo(table);
  assert.equal(a.db.of('athlete_sports', 'update').length, 2);
  assert.deepEqual(a.ui.toasts, ['Primary sport updated']);
  assert.deepEqual(a.ui.renders, ['profile']);

  // Two primaries left behind by the old code are put right by the next choice.
  const two = sportsTable({ primaries: ['s1', 's2'] });
  const b = app({ answer: two.answer });
  await b.ctx.setPrimarySport('s3');
  assert.deepEqual(two.now(), ['s3']);
});

test('19: a first step that fails changes nothing', async () => {
  const table = sportsTable({ dropAt: 1 });
  const a = app({ answer: table.answer });
  await a.ctx.setPrimarySport('s2');
  assert.deepEqual(table.now(), ['s1']);
  assert.equal(a.db.of('athlete_sports', 'update').length, 1, 'it stops there');
  assert.deepEqual(a.ui.toasts, ['Could not update']);
  assert.deepEqual(a.ui.renders, []);
});

test('19: a second step that fails puts the old primary back', async () => {
  // The audit's case: the old primary is cleared, then setting the new one fails.
  const table = sportsTable({ dropAt: 2 });
  const a = app({ answer: table.answer });
  await a.ctx.setPrimarySport('s2');
  assert.deepEqual(table.now(), ['s1'], 'the child is not left with no primary sport');
  neverTwo(table);
  assert.deepEqual(a.ui.toasts, ['Could not update']);
  assert.deepEqual(a.ui.renders, []);

  // The sport is no longer there (removed on another phone): the update matches no rows and reports no error.
  const gone = sportsTable();
  const b = app({ answer: gone.answer });
  await b.ctx.setPrimarySport('s9');
  assert.deepEqual(gone.now(), ['s1']);
  assert.deepEqual(b.ui.toasts, ['Could not update']);

  // The change was made and only its reply was lost. Putting the old one back must not leave both.
  const lost = sportsTable({ lostAt: 2 });
  const c = app({ answer: lost.answer });
  await c.ctx.setPrimarySport('s2');
  assert.deepEqual(lost.now(), ['s1']);
  neverTwo(lost);
  assert.equal(c.db.of('athlete_sports', 'update').length, 4, 'the new one is cleared before the old one is set again');
  assert.deepEqual(c.ui.toasts, ['Could not update']);
});

test('19: a connection that drops part way can leave none, which one more tap puts right, and never two', async () => {
  const table = sportsTable({ downFrom: 2 });
  const a = app({ answer: table.answer });
  await a.ctx.setPrimarySport('s2');
  assert.deepEqual(table.now(), [], 'nothing could put it back with no connection');
  neverTwo(table);
  assert.deepEqual(a.ui.toasts, ['Could not update']);
  assert.equal(a.db.of('athlete_sports', 'update').length, 3, 'the old one is not set again once clearing the new one has failed');

  // The same tap again, with the connection back.
  const again = sportsTable({ primaries: [] });
  const b = app({ answer: again.answer });
  await b.ctx.setPrimarySport('s2');
  assert.deepEqual(again.now(), ['s2']);
  assert.deepEqual(b.ui.toasts, ['Primary sport updated']);
});

test('19: an account that may not change the child changes nothing and is told so', async () => {
  const table = sportsTable({ refuseAll: true });
  const a = app({ answer: table.answer });
  await a.ctx.setPrimarySport('s2');
  assert.deepEqual(table.now(), ['s1']);
  assert.deepEqual(a.ui.toasts, ['Could not update']);
  assert.deepEqual(a.ui.renders, []);
});

// =====================================================================================================================
//  20 · a cleared date is asked for, not sent
// =====================================================================================================================

test('20: recording a measurement with the date cleared asks for a date', async () => {
  const a = app();
  a.ctx.openAddMeasure('height');
  const sheet = a.page.top();
  sheet.querySelector('#mv').value = '58.5';
  sheet.querySelector('#md').value = '';
  await press(sheet.querySelector('#save'));
  assert.equal(sheet.querySelector('#xerr').textContent, 'Pick a date.');
  assert.equal(a.db.of('measurements').length, 0, 'nothing is sent to the database');

  sheet.querySelector('#md').value = '2026-09-16';
  await press(sheet.querySelector('#save'));
  assert.equal(a.db.of('measurements', 'insert')[0].args.measured_on, '2026-09-16');
  assert.deepEqual(a.ui.toasts, ['Recorded']);
});

// =====================================================================================================================
//  23 · editing a game reaches its stats and notes, and loses none of them
// =====================================================================================================================

test('23: an edit goes on to the second step, filled in with what the game has', async () => {
  const a = app();
  a.ctx.state.athleteSports = [FOOTBALL];
  await a.ctx.openLogGame({ ...GAME });
  await press(a.page.top().querySelector('#lgSave'));

  const step2 = a.page.top();
  assert.ok(step2, 'the edit does not end at the score');
  assert.match(step2.innerHTML, /Anything worth noting\?/);
  assert.equal(step2.querySelector('.lg-step').textContent, 'Edit');
  const preset = Object.fromEntries(step2.querySelectorAll('.lg-stat').map(el => [el.dataset.k, el.querySelector('input').value]));
  assert.deepEqual(preset, { 'Rush yds': '61', TD: '2', Carries: '' });
  assert.deepEqual(step2.querySelectorAll('#lgOtherRows .row2').map(row => [row.querySelector('.ok').value, row.querySelector('.ov').value]), [['Fumbles lost', '1']],
    'a stat that is not one of the presets comes back as its own row');
  assert.equal(step2.querySelector('#lgNote').value, 'Broke two tackles.');
  assert.equal(step2.querySelector('#lgImprove').value, 'Ball security.');

  // Add the one stat that was skipped when the game was logged, and press Done.
  step2.querySelectorAll('.lg-stat').find(el => el.dataset.k === 'Carries').querySelector('input').value = '11';
  await press(step2.querySelector('#lgDone'));
  await settle();
  const saved = a.db.of('games', 'upsert').pop().args;
  assert.deepEqual(plain(saved.stats), { 'Rush yds': '61', TD: '2', Carries: '11', 'Fumbles lost': '1' });
  assert.equal(saved.notes, 'Broke two tackles.');
  assert.equal(saved.note_improve, 'Ball security.');
  assert.deepEqual(a.ui.toasts, ['Game updated']);
  assert.equal(a.page.top(), null, 'an edit ends here, without the "Game N, in the book" screen');
  assert.equal(a.ui.renders.pop(), 'journey');
});

test('23: skipping the second step of an edit changes nothing more', async () => {
  const a = app();
  a.ctx.state.athleteSports = [FOOTBALL];
  await a.ctx.openLogGame({ ...GAME });
  await press(a.page.top().querySelector('#lgSave'));
  await press(a.page.top().querySelector('#lgSkip'));
  await settle();
  const writes = a.db.of('games', 'upsert');
  assert.equal(writes.length, 1, 'only the first step wrote');
  assert.deepEqual(plain(writes[0].args.stats), GAME.stats);
  assert.equal(writes[0].args.notes, GAME.notes);
  assert.deepEqual(a.ui.toasts, ['Game updated']);
});

test('23: an edit made with no signal says it will sync', async () => {
  const a = app({ online: false, answer: () => noAnswer() });
  a.ctx.state.athleteSports = [FOOTBALL];
  await a.ctx.openLogGame({ ...GAME });
  await press(a.page.top().querySelector('#lgSave'));
  await press(a.page.top().querySelector('#lgDone'));
  await settle();
  assert.deepEqual(a.ui.toasts, ["Game updated. It will sync when you're back online"]);
  assert.deepEqual(a.ui.renders, [], 'Journey cannot be read back with no signal');
  assert.deepEqual(plain(a.ops('game_log').pop().row.stats), GAME.stats, 'and the queued row still has every stat');
});

// =====================================================================================================================
//  24 · found while checking the fixes above: the outbox is sent when the app opens, and "saved" is only said of
//       what was kept
// =====================================================================================================================

test('24: what was saved with no signal is sent when the app opens, not only when the connection returns', async () => {
  const a = app({ hash: '#profile' });
  a.page.body.innerHTML = '<main id="screen"></main>';
  await a.ctx.owQueue(tickOp('Reliable hands'));

  // The page loads before anyone is signed in. Nothing can be sent yet, and nothing is: the flush that used to sit
  // in owInit() ran here, did nothing, and was the only one there was.
  const parent = a.ctx.state.user; a.ctx.state.user = null;
  a.ctx.owInit(); await settle();
  assert.equal(a.db.calls.length, 0);
  assert.equal(a.ops().length, 1);

  // Signed in. afterLogin() (js/auth.js) calls owSync() once the first screen is drawn.
  a.ctx.state.user = parent;
  assert.deepEqual(plain(await a.ctx.owSync()), { sent: 1, left: 0, refused: 0 });
  assert.deepEqual(a.ui.toasts, ['Synced 1 change']);
  assert.equal(a.ops().length, 0);
  assert.deepEqual(a.ui.renders, [], 'and Profile is left alone');

  await a.ctx.owQueue(tickOp('Reliable hands'));
  await a.listeners.online();
  assert.deepEqual(a.ui.toasts, ['Synced 1 change', 'Synced 1 change'], 'and so is what is saved after that, when the connection comes back');
  assert.equal(a.ops().length, 0);
});

test('24: a tick the phone could not keep is not called saved', async () => {
  const { w, day } = await weekWithATick();
  w.link.down = true; w.ctx.navigator.onLine = false; w.box.full = true;
  const drawn = w.ui.renders.length;
  await press(w.screen.querySelector(`[data-tick="${day}"]`)); await settle();

  assert.deepEqual(w.ops(), [], 'nothing reached the outbox');
  assert.deepEqual(w.ui.toasts, ["Could not save that with no signal. Try again when you're back online."]);
  assert.equal(w.ui.renders.length, drawn, 'the week is not redrawn as if it had worked');
  const tick = w.screen.querySelector(`[data-tick="${day}"]`);
  assert.equal(tick.classList.contains('on'), false, 'the day is not shown as ticked');
  assert.equal(tick.disabled, false, 'and the tick can be pressed again');
  assert.doesNotMatch(tick.innerHTML, /spinner/);
  assert.deepEqual(w.snapshot().done, [], 'the snapshot the offline screen shows has no tick that was never kept');

  // Room again: the same press now keeps it.
  w.box.full = false;
  await press(tick); await settle();
  assert.deepEqual(w.ops().map(op => op.kind_op), ['session_done']);
  assert.equal(w.ui.toasts.pop(), "Saved — will sync when you're back online");
});

test('24: marking a day done closes the activity that was open, so Back does not return to it unfinished', async () => {
  const { w, day } = await weekWithATick();
  w.ctx.state.activity = { act: { title: 'Reliable hands' }, ctx: null };
  await press(w.screen.querySelector(`[data-tick="${day}"]`)); await settle();
  assert.equal(w.ui.toasts.pop(), 'Nice work 💪');
  assert.equal(w.ctx.state.activity, null);
});

test('24: a game the phone could not keep stays on the form and says so', async () => {
  const a = app({ online: false, answer: () => noAnswer() });
  a.ctx.state.athleteSports = [FOOTBALL];
  a.box.full = true;
  a.ctx.openLogGame();
  await press(a.page.top().querySelector('#lgSave'));
  await settle();

  const sheet = a.page.top();
  assert.ok(sheet.querySelector('#lgSave'), 'still the first step, not "In the book"');
  assert.equal(sheet.querySelector('#lgErr').textContent, "Could not save that with no signal. Try again when you're back online.");
  assert.equal(sheet.querySelector('#lgSave').disabled, false);
  assert.equal(sheet.querySelector('#lgSave').textContent, 'Save the game');
  assert.deepEqual(a.ops(), []);
  assert.ok(!a.run('LG.saved&&LG.saved.offline'), 'and it is not recorded as waiting to sync');
});

test('24: a game first saved with no signal and finished with signal keeps what was added, and stops "waiting to sync"', async () => {
  let down = true;
  const a = app({ online: false, answer: call => (down ? noAnswer() : null) });
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  await press(a.page.top().querySelector('#lgSave'));
  assert.equal(a.ops('game_log').length, 1, 'step one went to the outbox');
  assert.equal(a.ops('game_log')[0].row.notes ?? null, null);

  // The signal comes back while the parent is on step two.
  down = false; a.ctx.navigator.onLine = true;
  const step2 = a.page.top();
  step2.querySelector('#lgNote').value = 'Two assists';
  await press(step2.querySelector('#lgDone'));
  await settle();

  const writes = a.db.of('games', 'upsert');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].args.notes, 'Two assists', 'the server has the game with its note');
  // The copy from step one is older than what the server now has. Left in the outbox it was sent later, over the
  // top of this one, and the note was gone.
  assert.deepEqual(a.ops('game_log'), []);
  assert.equal(a.run('LG.saved.offline'), false);
  assert.doesNotMatch(a.page.top().textContent, /It will sync when you're back online/);
});

test('24: a file over the limit is left out and named, and the others are still added', async () => {
  const a = app();
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  await press(a.page.top().querySelector('#lgSave'));
  const step2 = a.page.top();
  step2.querySelector('#lgFiles').files = [photo('one.jpg'), photo('whole-game.mp4', 200 * 1024 * 1024), photo('two.jpg')];
  await press(step2.querySelector('#lgDone'));
  await settle();

  // One file over the limit used to stop all three, and the line that said so was written into a sheet that
  // closed in the same breath.
  assert.deepEqual(a.db.of('storage:athlete-media', 'upload').map(c => c.file.name), ['one.jpg', 'two.jpg']);
  assert.equal(a.db.of('media', 'insert').length, 2);
  const saved = a.page.top().textContent;
  assert.match(saved, /In the book\./);
  assert.match(saved, /“whole-game\.mp4” is over 100 MB and was not added\. The game is saved\./);
});

test('24: a photo that was neither uploaded nor kept for later is said, not dropped quietly', async () => {
  const a = app({ answer: call => (call.table === 'storage:athlete-media' && call.op === 'upload' ? { data: null, error: { message: 'boom' } } : null) });
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  await press(a.page.top().querySelector('#lgSave'));
  a.box.full = true;                       // the upload fails, and the phone cannot hold the file either
  const step2 = a.page.top();
  step2.querySelector('#lgFiles').files = [photo('one.jpg')];
  await press(step2.querySelector('#lgDone'));
  await settle();

  assert.deepEqual(a.ops('media_upload'), []);
  assert.match(a.page.top().textContent, /1 file could not be added\. The game is saved\./);
  assert.doesNotMatch(a.page.top().textContent, /still uploading/);
});

test('24: a milestone saved with no signal is queued and Journey is left as it is', async () => {
  const a = app({ online: false, answer: () => noAnswer() });
  a.ctx.openAddMilestone();
  a.page.top().querySelector('#mt').value = 'First goal of the season';
  await press(a.page.top().querySelector('#save'));
  await settle();

  assert.deepEqual(a.ops('milestone_add').map(op => op.row.title), ['First goal of the season']);
  assert.deepEqual(a.ui.toasts, ["Saved — will sync when you're back online"]);
  assert.equal(a.page.top(), null, 'the sheet closes');
  // Journey cannot be read back with no signal. Redrawing it here put "Could not load" over the page straight
  // after saying "Saved".
  assert.deepEqual(a.ui.renders, []);
});

test('24: a milestone the phone could not keep stays in its sheet and says so', async () => {
  const a = app({ online: false, answer: () => noAnswer() });
  a.box.full = true;
  a.ctx.openAddMilestone();
  const sheet = a.page.top();
  sheet.querySelector('#mt').value = 'First goal of the season';
  await press(sheet.querySelector('#save'));
  await settle();

  assert.equal(a.page.top(), sheet, 'still open, with what was typed');
  assert.equal(sheet.querySelector('#merr').textContent, "Could not save that with no signal. Try again when you're back online.");
  assert.equal(sheet.querySelector('#save').disabled, false);
  assert.equal(sheet.querySelector('#save').textContent, 'Save milestone');
  assert.deepEqual(a.ui.toasts, []);
});

test('24: an invite is not made for a mobile number the texts cannot reach', async () => {
  const a = app();
  a.ctx.state.active.family_id = 'fam-1';
  a.ctx.state.athletes = [a.ctx.state.active];
  a.ctx.openInvite();
  const sheet = a.page.top();
  assert.match(sheet.textContent, /US and Canada numbers only for now/);
  assert.doesNotMatch(sheet.textContent, /country code/, 'the hint no longer says to type another country with a +');

  // The sender (send-invite-sms) refuses anything outside the US and Canada. This used to make the invite first.
  sheet.querySelector('#invPhone').value = '+44 7911 123456';
  await press(sheet.querySelector('#gen'));
  assert.equal(sheet.querySelector('#inverr').textContent, 'We can only text US and Canada numbers. Switch to Email or Just a link.');
  assert.equal(sheet.querySelector('#gen').disabled, false);
  assert.equal(a.db.of('athlete_invites').length, 0, 'no invite row for a text that cannot be sent');

  // A number that can be texted still goes on to make the invite.
  sheet.querySelector('#invPhone').value = '(201) 555-0134';
  await press(sheet.querySelector('#gen')).catch(() => {});
  const made = a.db.of('athlete_invites', 'insert');
  assert.equal(made.length, 1);
  assert.equal(made[0].args.invited_phone, '+12015550134');
});

// =====================================================================================================================
//  25 · keyboard and screen reader: the photo viewer is a dialog, and a reference card is a button
// =====================================================================================================================

// Journey with two photos from one game, a thumbnail on the page that has focus, and the page's key listeners kept
// so a key press can be played back.
function gallery() {
  const a = app();
  const m1 = { id: 'm1', game_id: 'g1', path: 'kid-1/a.jpg', kind: 'photo', caption: 'First touchdown', taken_on: '2026-09-12' };
  const m2 = { id: 'm2', game_id: 'g1', path: 'kid-1/b.jpg', kind: 'photo', caption: null, taken_on: '2026-09-12' };
  a.ctx.state.jrnMedia = { byId: { m1, m2 }, urls: { 'kid-1/a.jpg': 'https://signed.invalid/a.jpg', 'kid-1/b.jpg': 'https://signed.invalid/b.jpg' }, byGame: { g1: [m1, m2] } };
  a.ctx.mediaThumbInner = m => `<img class="gth" alt="${m.caption || 'Journey photo'}"/>`;
  a.page.body.innerHTML = '<main id="screen"><button id="thumb">photo</button></main>';
  const thumb = a.page.body.querySelector('#thumb');
  a.page.document.activeElement = thumb;
  const keys = new Set();
  a.page.document.addEventListener = (type, fn) => { if (type === 'keydown') keys.add(fn); };
  a.page.document.removeEventListener = (type, fn) => { keys.delete(fn); };
  const viewers = () => a.page.body.querySelectorAll('.mv');
  return { a, thumb, keys, viewers, key: name => [...keys].forEach(fn => fn({ key: name, preventDefault() {} })) };
}

test('25: the photo viewer is a named modal dialog that takes focus when it opens', () => {
  const { a, viewers } = gallery();
  El.focused = null;
  a.ctx.openMediaViewer('m1');
  const [mv] = viewers();
  assert.equal(mv.getAttribute('role'), 'dialog');
  assert.equal(mv.getAttribute('aria-modal'), 'true');
  assert.equal(mv.getAttribute('aria-label'), 'Photo: First touchdown');
  assert.equal(El.focused, mv, 'focus comes into the viewer, off the page behind it');
  assert.equal(mv.querySelector('#mvClose').getAttribute('aria-label'), 'Close');

  // The strip says which picture is showing, not only by a coloured border.
  const strip = mv.querySelectorAll('.mv-strip button');
  assert.deepEqual(strip.map(b => b.getAttribute('aria-current')), ['true', null]);
});

test('25: an uncaptioned photo is named by its date', () => {
  const { a, viewers } = gallery();
  a.ctx.openMediaViewer('m2');
  assert.equal(viewers()[0].getAttribute('aria-label'), 'Photo from ' + a.ctx.fmtDate('2026-09-12'));
});

test('25: closing the viewer, by its button or by Esc, hands focus back to the photo that was opened', async () => {
  const byButton = gallery();
  byButton.a.ctx.openMediaViewer('m1');
  await press(byButton.viewers()[0].querySelector('#mvClose'));
  assert.equal(byButton.viewers().length, 0);
  assert.equal(El.focused, byButton.thumb);
  assert.equal(byButton.keys.size, 0, 'and its key listener is taken off the page');

  const byEsc = gallery();
  byEsc.a.ctx.openMediaViewer('m1');
  assert.equal(byEsc.keys.size, 1);
  byEsc.key('Escape');
  assert.equal(byEsc.viewers().length, 0);
  assert.equal(El.focused, byEsc.thumb);
});

test('25: moving along the strip keeps focus on the strip, and still hands back to the first photo', async () => {
  const { a, thumb, viewers } = gallery();
  a.ctx.openMediaViewer('m1');
  // What a browser does on focus(): the fake page only records it, so the test moves activeElement itself.
  a.page.document.activeElement = thumb;
  await press(viewers()[0].querySelector('[data-jump="m2"]'));
  assert.equal(viewers().length, 1, 'one viewer, not one on top of another');
  const on = viewers()[0].querySelector('.mv-strip button.on');
  assert.equal(on.getAttribute('data-jump'), 'm2');
  assert.equal(El.focused, on, 'focus is on the picture just chosen');
  await press(viewers()[0].querySelector('#mvClose'));
  assert.equal(El.focused, thumb);
});

test('25: a reference card on the Week is a button the keyboard can reach and press', async () => {
  const w = weekApp({ now: '2026-09-16T12:00:00' });
  const opened = [];
  vm.runInContext(extract(read('js/core.js'), 'function clickableCard(el,fn){'), w.ctx);
  w.ctx.openActivity = act => { opened.push(act.title); };
  await w.ctx.renderApp('week');
  assert.deepEqual(w.ui.failed, []);

  const cards = w.screen.querySelectorAll('[data-act]');
  assert.ok(cards.length > 0, 'the week has reference cards');
  for (const card of cards) {
    assert.equal(card.getAttribute('role'), 'button', card.getAttribute('data-act'));
    assert.equal(card.getAttribute('tabindex'), '0');
    assert.equal(typeof card.onkeydown, 'function');
  }
  // It took a tap and nothing else. Enter and Space now open it, and other keys are left alone.
  let stopped = 0;
  const key = name => cards[0].onkeydown({ key: name, preventDefault() { stopped++; } });
  key('Enter'); key(' '); key('Tab');
  assert.deepEqual(opened, [cards[0].getAttribute('data-act'), cards[0].getAttribute('data-act')]);
  assert.equal(stopped, 2);
  await press(cards[0]);
  assert.equal(opened.length, 3, 'and a tap still does');
});

test('25: the Story section links do not glide when the device asks for less motion (source)', () => {
  const source = read('js/athlete-story.js');
  assert.doesNotMatch(source, /scrollIntoView\(\{behavior:'smooth'/, 'no unconditional smooth scroll');
  assert.match(source, /prefers-reduced-motion: reduce\)'\)\.matches\)\?'auto':'smooth'/);
});

test('25: with no signal the Week does not try to publish its nudge days on every redraw', async () => {
  const { w, day } = await weekWithATick();
  assert.equal(w.db.of('week_plan_days', 'upsert').length, 1, 'with signal it is published once per draw');
  w.link.down = true; w.ctx.navigator.onLine = false;
  await press(w.screen.querySelector(`[data-tick="${day}"]`)); await settle();
  assert.deepEqual(w.ui.failed, [], 'the week was redrawn from its kept reads');
  assert.equal(w.db.of('week_plan_days', 'upsert').length, 1, 'and nothing was sent that could not arrive');
  assert.deepEqual(w.ui.errors.filter(args => args[0] === 'week_plan_days'), []);
});

// =====================================================================================================================
//  26 · found by an independent read of the fixes above: the outbox against a save or a delete made at the same
//       moment, the Journey after a sync, and what is said about files that have not gone up
// =====================================================================================================================

// A request that stays unanswered until the test lets it through.
const held = () => { let open; const gate = new Promise(resolve => { open = resolve; }); return { gate, open }; };
const VIDEO = { id: 'm1', kind_op: 'media_upload', athlete_id: 'kid-1', game_id: null, kind: 'video', path: 'kid-1/m1.mp4', blob: photo('clip.mp4'), created_by: 'parent-1' };
const AFTER_STEP_ONE = { ...GAME, notes: null, note_improve: null, stats: {} };

test('26: a pass does not send the copy of a game it listed before the game was saved directly', async () => {
  const upload = held();
  const a = app({ answer: call => (call.op === 'upload' ? upload.gate.then(() => ({ data: { path: call.path }, error: null })) : null) });
  a.ctx.state.athleteSports = [FOOTBALL];
  // Logged with no signal: a video, then the game as it stood after the first step.
  await a.ctx.owQueue({ ...VIDEO });
  await a.ctx.owQueue({ kind_op: 'game_log', row: { ...AFTER_STEP_ONE } });

  // Signal back. The pass starts on the video, which takes its time.
  const pass = a.ctx.owFlush();
  await settle();
  assert.equal(a.db.of('storage:athlete-media', 'upload').length, 1, 'the video is on its way');

  // Meanwhile the parent opens the game and finishes it.
  await a.ctx.openLogGame({ ...AFTER_STEP_ONE });
  await press(a.page.top().querySelector('#lgSave'));
  const step2 = a.page.top();
  step2.querySelector('#lgNote').value = 'Broke two tackles.';
  await press(step2.querySelector('#lgDone'));
  await settle();
  const direct = a.db.of('games', 'upsert').length;
  assert.equal(direct, 2, 'both steps were saved straight to the server');
  assert.equal(a.ops('game_log').length, 0, 'the older copy is dropped once the server has the newer one');

  upload.open();
  const result = plain(await pass);
  assert.equal(a.db.of('games', 'upsert').length, direct, 'and the pass does not send it from the list it began with');
  assert.equal(a.db.of('games', 'upsert').pop().args.notes, 'Broke two tackles.', 'the last word on the game is the parent\'s');
  assert.deepEqual(result, { sent: 1, left: 0, refused: 0 });
});

test('26: a direct save waits for a copy of that game already on its way, so it always lands second', async () => {
  const stale = held();
  let upserts = 0;
  const a = app({ answer: call => (call.table === 'games' && call.op === 'upsert' && ++upserts === 1
    ? stale.gate.then(() => ({ data: null, error: null, status: 201 })) : null) });
  a.ctx.state.athleteSports = [FOOTBALL];
  await a.ctx.owQueue({ kind_op: 'game_log', row: { ...AFTER_STEP_ONE } });

  const pass = a.ctx.owFlush();
  await settle();
  assert.equal(a.db.of('games', 'upsert').length, 1, 'the pass is sending the older copy');

  await a.ctx.openLogGame({ ...GAME });
  a.page.top().querySelector('#lgOpp').value = 'Eastside Owls';
  const saving = press(a.page.top().querySelector('#lgSave'));
  await settle(); await settle();
  assert.equal(a.db.of('games', 'upsert').length, 1, 'the save holds back while that copy is in the air');

  stale.open();
  await pass; await saving;
  const sent = a.db.of('games', 'upsert').map(c => c.args.opponent);
  assert.deepEqual(sent, ['Northside Hawks', 'Eastside Owls'], 'older first, the parent\'s second');
  assert.equal(a.ops('game_log').length, 0);
});

test('26: while a game is being saved directly, a pass that reaches its waiting copy leaves it alone', async () => {
  const upload = held(), save = held();
  const a = app({ answer: call => {
    if (call.op === 'upload') return upload.gate.then(() => ({ data: { path: call.path }, error: null }));
    if (call.table === 'games' && call.op === 'upsert') return save.gate.then(() => ({ data: null, error: null, status: 201 }));
    return null;
  } });
  a.ctx.state.athleteSports = [FOOTBALL];
  await a.ctx.owQueue({ ...VIDEO });
  await a.ctx.owQueue({ kind_op: 'game_log', row: { ...AFTER_STEP_ONE } });

  const pass = a.ctx.owFlush();
  await settle();
  await a.ctx.openLogGame({ ...GAME });
  const saving = press(a.page.top().querySelector('#lgSave'));
  await settle();
  assert.equal(a.db.of('games', 'upsert').length, 1, 'the direct save is in the air');

  // The video finishes and the pass moves on to the game's waiting copy.
  upload.open();
  assert.deepEqual(plain(await pass), { sent: 1, left: 1, refused: 0 });
  assert.equal(a.db.of('games', 'upsert').length, 1, 'which it does not send over the save in progress');

  save.open();
  await saving;
  assert.equal(a.ops('game_log').length, 0, 'the save then drops it');
});

test('26: a game deleted while a pass is under way does not come back from the outbox', async () => {
  const upload = held(), gone = held();
  const a = app({ answer: call => {
    if (call.op === 'upload') return upload.gate.then(() => ({ data: { path: call.path }, error: null }));
    if (call.table === 'games' && call.op === 'delete') return gone.gate.then(() => ({ data: [{ id: 'g1' }], error: null, status: 200 }));
    return null;
  } });
  a.ctx.state.athleteSports = [FOOTBALL];
  await a.ctx.owQueue({ ...VIDEO });
  await a.ctx.owQueue({ kind_op: 'game_log', row: { ...GAME, opponent: 'An edit made with no signal' } });

  const pass = a.ctx.owFlush();
  await settle();
  await a.ctx.openLogGame({ ...GAME });
  await press(a.page.top().querySelector('#lgDelete'));
  const deleting = press(a.page.top().querySelector('#lgDelYes'));
  await settle();
  assert.equal(a.db.of('games', 'delete').length, 1, 'the delete is in the air');

  upload.open();
  await pass;
  assert.equal(a.db.of('games', 'upsert').length, 0, 'the pass does not put the game back while it is being deleted');

  gone.open();
  await deleting;
  assert.equal(a.ops('game_log').length, 0, 'and its waiting copy is forgotten');
  assert.deepEqual(a.ui.toasts.slice(-1), ['Game deleted']);
});

test('26: counting a refusal does not undo what happened to the change while it was being sent', async () => {
  const upload = held();
  const a = app({ answer: call => {
    if (call.op === 'upload') return upload.gate.then(() => ({ data: { path: call.path }, error: null }));
    if (call.table === 'media') return refusal('42501', 403);
    return null;
  } });
  await a.ctx.owQueue({ ...VIDEO, game_id: 'g1' });

  const pass = a.ctx.owFlush();
  await settle();
  // The game is deleted while the file is going up, and its waiting photo loses the link (owForgetGame).
  await a.ctx.owForgetGame('g1');
  assert.equal(a.outbox.get('m1').game_id, null);

  upload.open();
  assert.deepEqual(plain(await pass), { sent: 0, left: 1, refused: 1 });
  assert.equal(a.outbox.get('m1').refused, 1, 'the refusal is counted');
  assert.equal(a.outbox.get('m1').game_id, null, 'and the link to the deleted game is not written back');
});

test('26: a photo whose game was deleted while it was going up is kept without the link', async () => {
  const a = app({ answer: call => (call.table === 'media' && call.op === 'upsert' && call.args.game_id === 'g1'
    ? refusal('23503', 409, 'insert or update on table "media" violates foreign key constraint "media_game_id_fkey"') : null) });
  await a.ctx.owQueue({ ...VIDEO, game_id: 'g1' });

  assert.deepEqual(plain(await a.ctx.owFlush()), { sent: 1, left: 0, refused: 0 });
  assert.deepEqual(a.db.of('media', 'upsert').map(c => c.args.game_id), ['g1', null], 'tried with the game, then saved without it');
  assert.deepEqual(a.ui.reported, [], 'nothing was refused');

  // A photo that names no game has nothing to retry without: a refusal is a refusal.
  const b = app({ answer: call => (call.table === 'media' ? refusal('23503', 409, 'violates foreign key constraint') : null) });
  await b.ctx.owQueue({ ...VIDEO });
  assert.deepEqual(plain(await b.ctx.owFlush()), { sent: 0, left: 1, refused: 1 });
  assert.equal(b.db.of('media', 'upsert').length, 1);
});

test('26: after a sync the Journey is drawn again when it is what is showing, and the parent keeps their place', async () => {
  const journey = await reconnect({ hash: '#journey', body: '<main id="screen"><button class="btn ghost" id="athleteStory">Hall of Fame</button></main>' });
  assert.deepEqual(journey.ui.toasts, ['Synced 1 change']);
  assert.deepEqual(journey.ui.renders, ['journey'], 'a game logged with no signal is not left missing from the page');
  assert.deepEqual(plain(journey.ui.asked), [{ stay: true }], 'a redraw nobody asked for does not throw them to the top');

  const week = await reconnect({ hash: '#week', body: '<main id="screen"><div class="day" data-day="0"></div></main>' });
  assert.deepEqual(plain(week.ui.asked), [{ stay: true }]);

  // The story screen is reached from the Journey and is not the Journey.
  const story = await reconnect({ hash: '#journey', body: '<main id="screen"><div class="story-hero">Hall of Fame</div></main>' });
  assert.deepEqual(story.ui.renders, []);
});

test('26: a game that syncs while its second step is open is not still said to be waiting', async () => {
  const link = { up: false };
  const a = app({ online: false, answer: call => {
    if (!link.up) return noAnswer();
    if (call.table === 'games' && call.op === 'select') return { data: [{ id: 'new', season: 'Fall 2026' }], error: null };
    return null;
  } });
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  a.page.top().querySelector('#lgSeason').value = 'Fall 2026';
  await press(a.page.top().querySelector('#lgSave'));
  assert.equal(a.ops('game_log').length, 1, 'saved to the phone');

  // The signal comes back while the parent is still on the second step, and the outbox sends the game.
  link.up = true; a.ctx.navigator.onLine = true;
  await a.ctx.owSync();
  assert.deepEqual(a.ui.toasts, ['Synced 1 change']);

  await press(a.page.top().querySelector('#lgSkip'));
  await settle();
  const saved = a.page.top();
  assert.doesNotMatch(saved.textContent, /It will sync when you're back online/, 'it already has');
  assert.match(saved.textContent, /Game 1, in the book\./, 'and its place in the season is known');
  assert.equal(a.run('LG.saved.offline'), false);

  // Still with no signal, it is still waiting, and says so.
  const b = app({ online: false, answer: () => noAnswer() });
  b.ctx.state.athleteSports = [FOOTBALL];
  b.ctx.openLogGame();
  await press(b.page.top().querySelector('#lgSave'));
  await press(b.page.top().querySelector('#lgSkip'));
  await settle();
  assert.match(b.page.top().textContent, /It will sync when you're back online\./);
});

test('26: editing a game opens on the change still waiting on the phone, not on the older copy from the server', async () => {
  const a = app();
  a.ctx.state.athleteSports = [FOOTBALL];
  await a.ctx.owQueue({ kind_op: 'game_log', row: { ...GAME, opponent: 'Eastside Owls', our_score: 21 } });
  await a.ctx.openLogGame({ ...GAME });
  assert.equal(a.page.top().querySelector('#lgOpp').value, 'Eastside Owls');
  assert.equal(a.run('LG.row.our_score'), 21);
  assert.equal(a.run('LG.id'), 'g1');
  a.page.top().remove();

  // The newest of several, by when each was saved and not by where it sits in the store.
  await a.ctx.owQueue({ kind_op: 'game_log', row: { ...GAME, opponent: 'Westside Bears' } });
  const [first, second] = [...a.outbox.values()];
  first.queued_at = 2000; second.queued_at = 1000;
  await a.ctx.openLogGame({ ...GAME });
  assert.equal(a.page.top().querySelector('#lgOpp').value, 'Eastside Owls');
  a.page.top().remove();

  const b = app();
  b.ctx.state.athleteSports = [FOOTBALL];
  await b.ctx.owQueue({ kind_op: 'game_log', row: { ...GAME, opponent: 'Someone else typed this' }, queued_by: 'parent-2' });
  await b.ctx.openLogGame({ ...GAME });
  assert.equal(b.page.top().querySelector('#lgOpp').value, 'Northside Hawks');

  // Two taps while the outbox is being read open one editor.
  const c = app();
  c.ctx.state.athleteSports = [FOOTBALL];
  const tapOne = c.ctx.openLogGame({ ...GAME }), tapTwo = c.ctx.openLogGame({ ...GAME });
  await tapOne; await tapTwo;
  assert.equal(c.page.open().length, 1);
});

test('26: an edit that leaves a large file for Wi-Fi says so in the one message that stays on screen', async () => {
  const a = app();
  a.ctx.navigator.connection = { type: 'cellular' };
  a.ctx.state.athleteSports = [FOOTBALL];
  await a.ctx.openLogGame({ ...GAME });
  await press(a.page.top().querySelector('#lgSave'));
  const step2 = a.page.top();
  step2.querySelector('#lgFiles').files = [photo('clip.mp4', 60 * 1024 * 1024), photo('one.jpg')];
  await press(step2.querySelector('#lgDone'));
  await settle();
  assert.deepEqual(a.ui.toasts, ['Game updated. 1 large file will upload on Wi-Fi'], 'one toast, not one replaced by the next');
  assert.deepEqual(a.ops('media_upload').map(op => [op.blob.name, op.hold_for_wifi]), [['clip.mp4', true]]);
});

test('26: a new game\'s saved screen says which files are waiting for Wi-Fi', async () => {
  const a = app();
  a.ctx.navigator.connection = { type: 'cellular' };
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  await press(a.page.top().querySelector('#lgSave'));
  const step2 = a.page.top();
  step2.querySelector('#lgFiles').files = [photo('clip.mp4', 60 * 1024 * 1024), photo('half.mp4', 70 * 1024 * 1024), photo('one.jpg')];
  await press(step2.querySelector('#lgDone'));
  await settle();
  const saved = a.page.top();
  assert.match(saved.textContent, /2 large files are waiting for Wi-Fi/);
  assert.match(saved.textContent, /Kept back so they don't use your mobile data\. Nothing is lost: we'll send them next time you open the app on Wi-Fi\./);
  assert.match(saved.textContent, /To send them sooner, tap Send now on the Journey\./);
  assert.doesNotMatch(saved.textContent, /still uploading/, 'a file held for Wi-Fi is not "still uploading"');
  assert.deepEqual(a.ui.toasts, [], 'said on the screen, not in a toast the screen would cover');
  assert.deepEqual(plain(a.run('LG.saved')), { queued: 0, held: 2, left: [] });
});

test('26: files the phone kept are counted as waiting even when another one could not be kept', async () => {
  const a = app({ online: false, answer: () => noAnswer() });
  a.ctx.state.athleteSports = [FOOTBALL];
  a.ctx.openLogGame();
  await press(a.page.top().querySelector('#lgSave'));
  // The phone takes two photos and has no room for the third.
  a.box.refuse = op => op.kind_op === 'media_upload' && op.blob.name === 'three.jpg';
  const step2 = a.page.top();
  step2.querySelector('#lgFiles').files = [photo('one.jpg'), photo('two.jpg'), photo('three.jpg')];
  await press(step2.querySelector('#lgDone'));
  await settle();

  assert.deepEqual(a.ops('media_upload').map(op => op.blob.name), ['one.jpg', 'two.jpg']);
  assert.deepEqual(plain(a.run('LG.saved')), { offline: true, queued: 2, held: 0, left: ['1 file could not be added'] });
  const saved = a.page.top();
  assert.match(saved.textContent, /2 files still uploading/, 'the two that are safe are said to be');
  assert.match(saved.textContent, /1 file could not be added\./);
});

test('26: Add media says what went up and what is waiting for Wi-Fi in one message', async () => {
  const a = app();
  a.ctx.navigator.connection = { type: 'cellular' };
  a.ctx.todayISO = () => '2026-09-16';
  a.ctx.openAddMedia([]);
  const sheet = a.page.top();
  sheet.querySelector('#mf').files = [photo('clip.mp4', 60 * 1024 * 1024), photo('one.jpg')];
  await press(sheet.querySelector('#save'));
  await settle();
  assert.deepEqual(a.ui.toasts, ['Added to the gallery 📸. 1 large file will upload on Wi-Fi']);
  assert.deepEqual(a.ui.renders, ['journey']);

  // Nothing but a held file: it is not in the gallery, and the page is left as it is.
  const b = app();
  b.ctx.navigator.connection = { type: 'cellular' };
  b.ctx.todayISO = () => '2026-09-16';
  b.ctx.openAddMedia([]);
  b.page.top().querySelector('#mf').files = [photo('clip.mp4', 60 * 1024 * 1024)];
  await press(b.page.top().querySelector('#save'));
  await settle();
  assert.deepEqual(b.ui.toasts, ['1 large file will upload on Wi-Fi']);
  assert.deepEqual(b.ui.renders, []);
});

test('26: the invite sheet stops the +1 numbers the sender refuses, and tells a mistyped number from a foreign one', async () => {
  const a = app();
  a.ctx.state.active.family_id = 'fam-1';
  a.ctx.state.athletes = [a.ctx.state.active];
  a.ctx.openInvite();
  const sheet = a.page.top();
  const tried = async typed => { sheet.querySelector('#invPhone').value = typed; await press(sheet.querySelector('#gen')); return sheet.querySelector('#inverr').textContent; };

  const elsewhere = 'We can only text US and Canada numbers. Switch to Email or Just a link.';
  const mistyped = "That number doesn't look right — ten digits for a US mobile.";
  // Jamaica and a premium-rate line share +1 with the US. The sender refuses both, so no invite is made for them.
  assert.equal(await tried('876-555-0134'), elsewhere);
  assert.equal(await tried('+1 (900) 555-0134'), elsewhere);
  // Nobody's number: an area code or an exchange cannot start with 0 or 1.
  assert.equal(await tried('123-456-7890'), mistyped);
  assert.equal(await tried('201-155-0134'), mistyped);
  assert.equal(await tried('+1 201 555 01'), mistyped);
  assert.equal(a.db.of('athlete_invites').length, 0, 'none of them made an invite');
  assert.equal(sheet.querySelector('#gen').disabled, false);

  // Puerto Rico is a US number and still goes through.
  sheet.querySelector('#invPhone').value = '787-555-0134';
  await press(sheet.querySelector('#gen')).catch(() => {});
  assert.equal(a.db.of('athlete_invites', 'insert')[0].args.invited_phone, '+17875550134');
});

test('26: the sheet and the sender refuse the same +1 area codes', () => {
  const codes = (source, name) => {
    const list = new RegExp(name + ' = new Set\\(\\[([^\\]]+)\\]\\)').exec(source);
    assert.ok(list, name + ' is declared as a list');
    return list[1].match(/\d{3}/g).sort();
  };
  const sheet = codes(read('js/sheets.js'), 'INVITE_NOT_US_OR_CANADA');
  const sender = codes(read('supabase/functions/_shared/invite-guard.mjs'), 'NOT_US_OR_CANADA');
  assert.deepEqual(sheet, sender);
  assert.equal(sheet.length, 22);
});

test('26: a file held for Wi-Fi can be sent from the Journey over mobile data, and then shows there', async () => {
  const link = { up: true };
  const a = app({ answer: () => (link.up ? null : noAnswer()) });
  a.ctx.navigator.connection = { type: 'cellular' };
  a.page.body.innerHTML = '<main id="screen"><p id="owBadge" class="ow-queued" role="status" hidden></p><button id="athleteStory"></button></main>';
  const line = a.page.body.querySelector('#owBadge');
  await a.ctx.owQueueMedia([photo('clip.mp4', 60 * 1024 * 1024)]);
  await a.ctx.owSync(); await settle();
  assert.equal(a.db.calls.length, 0, 'held: nothing is sent over mobile data unasked');
  assert.equal(line.hidden, false);
  assert.match(line.textContent, /^1 large file waiting for Wi-Fi\s*Send now$/);

  // The connection fails under it. Nothing is lost, and the button is not left saying "Sending…".
  link.up = false;
  await press(line.querySelector('#owSendNow')); await settle();
  assert.deepEqual(a.ui.toasts, ['Could not send. It will go the next time you have a connection.']);
  assert.equal(a.ops('media_upload').length, 1);
  assert.equal(line.textContent, '1 change waiting to sync');
  assert.deepEqual(a.ui.renders, []);

  // With no connection at all nothing is even tried, and the button does not stay on "Sending…" there either.
  const none = app({ online: false });
  none.ctx.navigator.connection = { type: 'cellular' };
  none.page.body.innerHTML = '<p id="owBadge" class="ow-queued" hidden></p>';
  await none.ctx.owQueueMedia([photo('clip.mp4', 60 * 1024 * 1024)]); await settle();
  await press(none.page.body.querySelector('#owSendNow')); await settle();
  assert.equal(none.page.body.querySelector('#owBadge').textContent, '1 change waiting to sync');
  assert.equal(none.db.calls.length, 0);

  // And with a connection, from the start.
  const b = app();
  b.ctx.navigator.connection = { type: 'cellular' };
  b.page.body.innerHTML = '<main id="screen" tabindex="-1"><p id="owBadge" class="ow-queued" role="status" hidden></p><button id="athleteStory"></button></main>';
  await b.ctx.owQueueMedia([photo('clip.mp4', 60 * 1024 * 1024)]); await settle();
  const send = b.page.body.querySelector('#owSendNow');
  Object.defineProperty(b.page.document, 'activeElement', { get: () => El.focused });
  send.focus();
  await press(send); await settle();
  assert.equal(El.focused.id, 'screen', 'the section has the focus, and not a button that is gone');
  assert.deepEqual(b.db.calls.map(c => c.table), ['storage:athlete-media', 'media']);
  assert.deepEqual(b.ui.toasts, ['Synced 1 change']);
  assert.deepEqual([b.ui.renders, plain(b.ui.asked)], [['journey'], [{ stay: true }]], 'the Journey is drawn again, so the clip is on it');
  assert.equal(b.ops().length, 0);
});

// =====================================================================================================================
//  27 · a phone that keeps nothing for the site
// =====================================================================================================================
// Some private windows and in-app browsers have no IndexedDB, or refuse to open it. The list of what is waiting was read
// inside a promise that never answered when that happened. Sending waited on it, and so did opening, saving and deleting
// a game: the button turned into a spinner and stayed one.
const withoutStore = indexedDB => async () => {
  const saved = [];
  const a = app({ indexedDB, answer: call => {
    if (call.table === 'games' && call.op === 'upsert') { saved.push(call.args); return { data: null, error: null, status: 201 }; }
    if (call.table === 'games' && call.op === 'delete') return { data: [{ id: 'g1' }], error: null, status: 200 };
    return null;
  } });
  const { ctx, page, ui } = a;
  assert.deepEqual(plain(await ctx.owAll()), []);
  assert.deepEqual(plain(await ctx.owFlush()), { sent: 0, left: 0, refused: 0 });
  assert.deepEqual(plain(await ctx.owFlush()), { sent: 0, left: 0, refused: 0 }, 'and the next time too: the first is not still under way');

  await ctx.openLogGame({ id: 'g1', athlete_id: 'kid-1', sport_key: 'football', game_date: '2026-09-12', opponent: 'Tigers', our_score: 14, their_score: 7, result: 'win', stats: {} });
  assert.match(page.top().textContent, /How'd it go\?/, 'the editor opens');
  assert.equal(await a.run('lgCommit(null)'), true);
  assert.deepEqual(saved.map(row => [row.id, row.opponent]), [['g1', 'Tigers']]);

  a.run("lgConfirmDelete({ id: 'g1', game_date: '2026-09-12', opponent: 'Tigers' })");
  await press(page.top().querySelector('#lgDelYes'));
  assert.equal(ui.toasts.at(-1), 'Game deleted');

  // With no signal either, there is nowhere to keep it, and that is said.
  ctx.navigator.onLine = false;
  const err = new El('div');
  ctx.err = err;
  assert.equal(await a.run('lgCommit(err)'), false);
  assert.match(err.textContent, /Could not save that with no signal/);
};
test('27: with no store on the phone nothing waits for it, and a game is opened, saved and deleted', { timeout: 300000 },
  withoutStore(() => null));
test('27: the same when the phone refuses to name its store', { timeout: 300000 },
  withoutStore(() => { throw new Error('SecurityError'); }));
test('27: the same when the store does not open', { timeout: 300000 },
  withoutStore(() => ({ open() { const r = {}; setImmediate(() => { r.error = new Error('InvalidStateError'); r.onerror(); }); return r; } })));
test('27: the same when the store opens and cannot be read', { timeout: 300000 },
  withoutStore(() => ({ open() { const r = {}; setImmediate(() => { r.result = { transaction() { throw new Error('NotFoundError'); } }; r.onsuccess(); }); return r; } })));
