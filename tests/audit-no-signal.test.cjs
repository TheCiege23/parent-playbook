// With no signal, with a weak one, and with a server that does not answer.
//
// Found on 2026-12-23 by using the app on a phone-sized page with the connection off:
//   - a tab tapped with no signal did nothing for seven seconds and was blank for seven more;
//   - opening the app the day after using it was 26 seconds of spinner and then a log-in form, with the week saved on
//     the phone never shown. Any outage did the same to everybody;
//   - logging out with no answer from the server did not log out: the next person to open the app was in that account;
//   - Profile, Account and Growth drew reads that had failed as facts ("No sport set", "Your name: Not set");
//   - a household lookup that failed was taken for "no household", which leads into setting up a second one.
//
// These run the real js/core.js, js/offline.js, js/auth.js, js/shell.js and js/init.js together, on a stand-in page, with
// a database that answers what the test tells it to and a clock that moves when the test says so. The times measured in
// a real browser, on the real supabase-js, are in the handoff; what is checked here is what the app does with an answer.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { read, settle, extract, fakePage, press, fakeDb, noAnswer, H, esc } = require('./support/stand-in-page.cjs');

// Much of this file is about answers that never come. A test left waiting for one hangs the whole run, so each has a limit.
const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);

const KEY = 'sb-xqvqjkdxykowwpcmyudz-auth-token';               // where supabase-js keeps this project's sign-in
const PAT = { id: 'parent-1', email: 'pat@example.test' };
const NOW = Date.parse('2026-12-23T12:00:00');                  // a Wednesday; the week began on Monday the 21st
const SAM = { id: 'kid-1', first_name: 'Sam', family_id: 'fam-1', birthdate: '2015-03-01' };
const WEEK = { athlete_id: 'kid-1', first_name: 'Sam', sub: 'Football', done: [0], user_id: PAT.id, at: NOW - 3600e3, week_start: '2026-12-21',
  days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, i) => ({ d, t: 'skill', type: 'Skill', title: 'Session ' + (i + 1), sub: '' })) };
const unreachable = () => Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 });
const held = () => { let open; const gate = new Promise(resolve => { open = resolve; }); return { gate, open }; };
// The page as index.html serves it: the spinner everybody sees first.
const SPINNER = /<div class="wrap" id="root" hidden>\s*([\s\S]*?)\n<\/div>/.exec(read('index.html'))[1];

// A phone with the app open on it. `answer(call)` is the database's reply; return nothing for an ordinary one.
function phone({ online = true, server = true, user = PAT, week = WEEK, athletes = [SAM], getSession, signOut, answer = () => null, hash = '#week' } = {}) {
  const page = fakePage();
  page.body.innerHTML = '<div id="landing" hidden></div><div class="wrap" id="root">' + SPINNER + '</div>';
  const local = new Map(), tab = new Map(), outbox = new Map(), listeners = {};
  if (user) local.set(KEY, JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_at: 1, user }));
  if (week) local.set('pp_week_cache', JSON.stringify(week));
  const p = { page, local, tab, outbox, listeners, online, server, drawn: [], toasts: [], errors: [], asked: [], reloads: 0, released: 0, signOuts: 0, hold: {}, fail: {} };

  let at = NOW, ids = 0, timers = [];
  class Clock extends Date { constructor(...a) { super(...(a.length ? a : [at])); } static now() { return at; } }
  // Lets `ms` go by: whatever falls due runs, in order, and what it starts is allowed to finish.
  p.wait = async ms => {
    const until = at + ms;
    for (await settle(); ;) {
      const due = timers.filter(t => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      timers = timers.filter(t => t !== due); at = Math.max(at, due.at); due.fn(); await settle();
    }
    at = until;
  };

  const tables = {
    athletes: call => ({ data: call.one ? { family_id: 'fam-1' } : athletes, error: null, status: 200 }),
    family_members: () => ({ data: [{ family_id: 'fam-1', role: 'owner' }], error: null, status: 200 }),
  };
  let asks = 0;
  const db = fakeDb(call => {
    if (++asks > 500) return new Promise(() => {});            // an app that asks without end stops here, and the test fails
    return p.online && p.server ? answer(call) || (tables[call.table] ? tables[call.table](call) : null) : noAnswer();
  });
  p.db = db;
  const storage = map => ({ getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, removeItem: k => { map.delete(k); } });
  const go = url => { const i = String(url).indexOf('#'); ctx.location.hash = i < 0 ? '' : String(url).slice(i); };
  const ctx = vm.createContext({
    console: { error(...args) { p.errors.push(args); }, log() {}, warn() {} }, URL, URLSearchParams, TextEncoder, Date: Clock,
    document: Object.assign(page.document, { visibilityState: 'visible', addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } }),
    navigator: { get onLine() { return p.online; } },
    location: { hash, search: '', pathname: '/', origin: 'https://playbookbp.com', hostname: 'playbookbp.com', reload() { p.reloads++; } },
    history: { pushState: (s, t, url) => go(url), replaceState: (s, t, url) => go(url) },
    localStorage: storage(local), sessionStorage: storage(tab), requestAnimationFrame: fn => fn(),
    setTimeout: (fn, ms = 0) => { timers.push({ id: ++ids, at: at + ms, fn }); return ids; }, clearTimeout: id => { timers = timers.filter(t => t.id !== id); },
    fetch: async (url, init) => { p.asked.push({ url: String(url), init }); if (!p.online || !p.server) throw new TypeError('Failed to fetch'); return { ok: true, status: 200 }; },
    supabase: { createClient: (url, key, options) => { p.client = options; return { from: db.sb.from, auth: {
      getSession: getSession || (async () => ({ data: { session: JSON.parse(local.get(KEY) || 'null') }, error: null })),
      signOut: async () => { p.signOuts++; return signOut ? signOut() : (local.delete(KEY), { error: null }); },
      onAuthStateChange: fn => { p.authEvent = fn; }, updateUser: async () => ({ data: { user }, error: null }),
    } }; } },
  });
  ctx.window = ctx; ctx.self = ctx;
  ctx.addEventListener = (type, fn) => { (listeners[type] ||= []).push(fn); };
  for (const file of ['core', 'dates', 'offline', 'auth', 'shell']) vm.runInContext(read(`js/${file}.js`), ctx, { filename: `js/${file}.js` });
  vm.runInContext(extract(read('js/program.js'), 'function isoDay(d){'), ctx);
  p.run = code => vm.runInContext(code, ctx);
  const screen = (name, inside = '') => async () => {
    p.drawn.push(name);
    if (p.hold[name]) await p.hold[name];
    if (p.fail[name] || !p.online || !p.server) throw new Error(name + ' could not be read');
    page.body.querySelector('#screen').innerHTML = `<h3>${name}, for real</h3>${inside}`;
  };
  Object.assign(ctx, {
    toast: message => { p.toasts.push(message); }, reportError() {}, logUsageEvent() {}, setAppBg() {},
    inviteTokenFromUrl: () => null, teamCodeFromUrl: () => null, registerServiceWorker() {},
    releasePushOnThisDevice: async () => { p.released++; },
    loadRef: async () => {}, loadPremium: async () => {}, loadAdultTrainingAccess: async () => {},
    obReadStash: () => null, renderOnboarding: () => { p.drawn.push('set-up'); }, obReset: made => { if (made) p.drawn.push('child set-up:' + made.mode); else p.forgotten = (p.forgotten || 0) + 1; }, obStep() {},
    openLogGame: () => { p.drawn.push('log a game'); },
    owTx: async (mode, fn) => { fn({ put: op => { outbox.set(op.id, { ...op }); }, delete: id => { outbox.delete(id); } }); },
    owAll: async () => [...outbox.values()].map(op => ({ ...op })),
    screenWeek: screen('week', '<div data-day="0"></div>'), screenGrowth: screen('growth'), screenScan: screen('scan'), screenBodyInsights: screen('insights'),
    screenJourney: screen('journey', '<div id="athleteStory"></div>'), screenAccount: screen('account'), screenProfile: screen('profile'), screenActivity: screen('activity'),
  });
  // #landing is on the page, so js/init.js waits to be asked, as it does on the site.
  vm.runInContext(read('js/init.js'), ctx, { filename: 'js/init.js' });
  p.ctx = ctx;
  p.find = selector => page.body.querySelector(selector);
  p.says = () => p.find('#root').textContent.replace(/\s+/g, ' ').trim();
  p.state = p.run('state');
  p.fire = async type => { for (const fn of listeners[type] || []) await fn(); await settle(); };
  // Opened and in use: signed in, the Week drawn.
  p.open = async () => { const booted = ctx.boot(); await p.wait(0); await booted; assert.match(p.says(), /week, for real/); return p; };
  return p;
}

// =====================================================================================================================
//  Asking
// =====================================================================================================================

test('with no connection a request is tried once; on a weak signal supabase-js keeps its own retries', async () => {
  const p = phone(), ask = p.client.global.fetch;
  p.online = false;
  // supabase-js repeats a failed read after one, two and four seconds, unless the error carries this code.
  const words = e => `${e.name}: ${e.message}`;             // how the library passes it on to the page
  await assert.rejects(ask('https://x.test/a'), e => words(e) === 'No connection: Check your signal and try again.' && e.code === 'ABORT_ERR' && e.cause.message === 'Failed to fetch');
  p.online = true; p.server = false;
  await assert.rejects(ask('https://x.test/b'), e => words(e) === "No answer: We can't reach Parent Playbook. Check your connection, or try again in a minute." && e.code === undefined);
  p.server = true;
  assert.equal((await ask('https://x.test/c', { method: 'POST' })).status, 200);
  assert.equal(p.asked.at(-1).init.method, 'POST', 'the request is passed on as it was made');

  // One the app gave up on itself stays what it is.
  const cancelled = Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' });
  p.ctx.fetch = async () => { throw cancelled; }; p.online = false;
  await assert.rejects(ask('https://x.test/d'), e => e === cancelled && e.code === undefined);
});

test('the sign-in kept on the phone is the answer while there is no connection, and only then', async () => {
  let asked = 0;
  const p = phone({ getSession: async () => { asked++; return { data: { session: null }, error: null }; } });
  const session = () => p.run('sb.auth.getSession()').then(r => r.data.session);
  assert.equal(await session(), null);
  assert.equal(asked, 1, 'with a connection supabase-js answers, and renews it if it is due');
  p.online = false;
  assert.equal((await session()).user.id, PAT.id);
  assert.equal(asked, 1, 'with none it is not asked: it tries for 26 seconds and then says nobody is signed in');

  // Nothing kept, or nothing usable, and the question goes to supabase-js as before.
  for (const kept of [null, 'not json', '{"user":{"id":"parent-1"}}', '{"refresh_token":"r"}']) {
    if (kept === null) p.local.delete(KEY); else p.local.set(KEY, kept);
    assert.equal(await session(), null);
  }
  assert.equal(asked, 5);
});

// =====================================================================================================================
//  Opening the app
// =====================================================================================================================

test('opening with no signal shows the week saved on the phone at once, however old the sign-in is', async () => {
  const p = phone({ online: false, getSession: () => new Promise(() => {}) });
  const opened = p.ctx.boot(); await p.wait(0); await opened;
  assert.match(p.says(), /You're offline.*Showing the week we saved · an hour ago.*Sam.*Session 1/);
  assert.ok(!p.find('#authform'), 'not a log-in form');
  assert.equal(p.reloads, 0);

  await press(p.find('#owRetry'));
  assert.equal(p.reloads, 1);
  await p.fire('online');
  assert.equal(p.reloads, 2, 'the signal coming back opens the app without being asked');
});

test('a server that cannot be reached is not "signed out", and the app opens by itself when it is back', async () => {
  // The phone thinks it has a connection. The sign-in is due to be renewed, and after 26 seconds supabase-js gives up.
  const slow = held();
  const p = phone({ server: false, getSession: async () => { await slow.gate; return { data: { session: null }, error: unreachable() }; } });
  const opened = p.ctx.boot();
  await p.wait(4900);
  assert.equal(p.says(), 'Loading…');
  await p.wait(200);
  assert.match(p.says(), /Still connecting.*Showing the week we saved.*Sam/, 'five seconds is long enough to look at a spinner');
  slow.open(); await opened; await p.wait(0);
  assert.match(p.says(), /We can't reach Parent Playbook.*Showing the week we saved.*Sam/);
  assert.ok(!p.find('#authform'), 'not a log-in form, which could not have worked either');
  assert.ok(p.local.has(KEY), 'the sign-in is kept');

  // supabase-js says "nobody" about now as well. That is it not knowing, not the parent logging out.
  p.state.user = PAT;
  p.authEvent('INITIAL_SESSION', null);
  assert.equal(p.state.user, PAT);

  await p.wait(5000);
  assert.deepEqual(p.asked.map(a => a.url), ['https://xqvqjkdxykowwpcmyudz.supabase.co/auth/v1/health']);
  assert.equal(p.asked[0].init.cache, 'no-store');
  assert.equal(p.reloads, 0, 'nothing is reloaded to find out');
  p.server = true;
  await p.wait(15000);
  assert.equal(p.reloads, 1);
});

test('the wait for the server is bounded, and looking at the app again asks again', async () => {
  const p = phone({ server: false, getSession: async () => ({ data: { session: null }, error: unreachable() }) });
  await p.ctx.boot();
  await p.wait(10 * 60e3);
  assert.equal(p.asked.length, 3, 'three quiet questions, not one for ever');
  p.server = true;
  // A project that is switched off can answer with an error. That is not it being back.
  const answers = p.ctx.fetch; p.ctx.fetch = async () => ({ ok: false, status: 540 });
  await p.fire('visibilitychange');
  assert.equal(p.reloads, 0);
  p.ctx.fetch = answers;
  await p.fire('visibilitychange');
  assert.equal(p.reloads, 1);

  // It answers that and then fails the app: three reloads, then it is left to the parent.
  p.tab.set('pp_ow_step', JSON.stringify({ n: 3, at: NOW + 10 * 60e3 }));
  await p.fire('visibilitychange');
  assert.equal(p.reloads, 1);
});

test('on a slow connection the saved week goes up after five seconds and gives way to the real one', async () => {
  const slow = held();
  const p = phone({ answer: call => (call.table === 'athletes' && !call.one ? slow.gate.then(() => ({ data: [SAM], error: null, status: 200 })) : null) });
  const opened = p.ctx.boot();
  await p.wait(5000);
  assert.match(p.says(), /Still connecting.*Sam/);
  assert.ok(!p.find('#owOut'), 'no way out while the app is still on its way: it would open again over the log-in form');
  slow.open(); await p.wait(0); await opened;
  assert.match(p.says(), /week, for real/);
  assert.ok(!p.find('.ow-bar'));
});

test('when the app is up and only the week is slow, the saved one is drawn inside it', async () => {
  const slow = held();
  const p = phone(); p.hold.week = slow.gate;
  const opened = p.ctx.boot();
  await p.wait(4900);
  assert.ok(p.find('#nav'));
  assert.equal(p.find('#screen').textContent, '');
  await p.wait(200);
  assert.match(p.find('#screen').textContent, /Still connecting.*Sam/s);
  assert.ok(p.find('#nav'), 'the tabs stay');
  // Taking the page away instead left nothing for the real week to be drawn into, and "Still connecting" up for good.
  slow.open(); await p.wait(0); await opened;
  assert.match(p.says(), /week, for real/);
  assert.ok(!p.find('.ow-bar'));

  // The same later on, and never over another section or with another child's week.
  const later = held(); p.hold.week = later.gate;
  p.ctx.renderApp('growth'); await p.wait(0);
  p.ctx.renderApp('week'); await p.wait(5000);
  assert.match(p.find('#screen').textContent, /Still connecting.*Sam/s);
  p.ctx.renderApp('growth'); await p.wait(0);
  p.ctx.renderApp('week'); await p.wait(3000);
  p.ctx.renderApp('growth'); await p.wait(5000);
  assert.match(p.find('#screen').textContent, /growth, for real/);
  p.state.active = { ...SAM, id: 'kid-2', first_name: 'Riley' };
  p.ctx.renderApp('week'); await p.wait(6000);
  assert.equal(p.find('#screen').textContent, '');

  // A week that has been drawn and is still fetching something for itself is not covered up again.
  p.state.active = SAM;
  p.ctx.screenWeek = async () => { p.find('#screen').innerHTML = '<h3>week, for real</h3>'; await new Promise(() => {}); };
  p.ctx.renderApp('week'); await p.wait(6000);
  assert.equal(p.find('#screen').textContent, 'week, for real');
});

test('the five seconds are counted from opening the app, and only the Week is given the saved week', async () => {
  // Three seconds to find the child, then the week itself. Counted from the last step it would be eight.
  const child = held(), week = held();
  const p = phone({ answer: call => (call.table === 'athletes' && !call.one ? child.gate.then(() => ({ data: [SAM], error: null, status: 200 })) : null) });
  p.hold.week = week.gate;
  p.ctx.boot();
  await p.wait(3000); child.open(); await p.wait(1900);
  assert.equal(p.find('#screen').textContent, '');
  await p.wait(200);
  assert.match(p.find('#screen').textContent, /Still connecting.*Sam/s);

  const other = phone({ hash: '#growth' }); other.hold.growth = new Promise(() => {});
  other.ctx.boot();
  await other.wait(6000);
  assert.equal(other.find('#screen').textContent, '', 'Growth is still on its way, and the week is not Growth');
});

test('with no week saved, five seconds changes what the spinner says', async () => {
  const p = phone({ week: null, getSession: () => new Promise(() => {}) });
  p.ctx.boot();
  await p.wait(5000);
  assert.equal(p.says(), 'Still connecting…');
  assert.ok(p.find('#root .spinner'), 'the spinner is still there');
});

test('an invitation or an email link is not put aside for the saved week', async () => {
  const p = phone({ getSession: () => new Promise(() => {}) });
  p.ctx.inviteTokenFromUrl = () => 'token-1';
  p.ctx.boot();
  await p.wait(6000);
  assert.equal(p.says(), 'Loading…');
});

// =====================================================================================================================
//  Whose week it is
// =====================================================================================================================

test('a saved week is shown to the account that saved it, and to nobody else', () => {
  const p = phone({ week: null });
  p.state.user = PAT;
  p.ctx.owSaveWeek({ athlete_id: 'kid-1', first_name: 'Sam', days: WEEK.days, done: [] });
  assert.equal(JSON.parse(p.local.get('pp_week_cache')).user_id, PAT.id);
  assert.equal(p.ctx.owReadWeek().first_name, 'Sam');

  p.state.user = { id: 'parent-2' };
  assert.equal(p.ctx.owReadWeek(), null, 'another account on the same phone');
  assert.equal(p.ctx.owWeekCacheState(), 'none', 'and it is not told that one is there');

  p.state.user = null;
  assert.equal(p.ctx.owReadWeek().first_name, 'Sam', 'before the app knows who is signed in, the sign-in kept here says');
  p.local.delete(KEY);
  assert.equal(p.ctx.owReadWeek(), null, 'nobody is signed in on this phone');

  // Saved by the build before this one, which did not say whose it was: whoever is signed in, never nobody.
  const { user_id, ...older } = WEEK;
  p.local.set('pp_week_cache', JSON.stringify(older));
  assert.equal(p.ctx.owReadWeek(), null);
  p.state.user = PAT;
  assert.equal(p.ctx.owReadWeek().first_name, 'Sam');
});

test('what is waiting on the phone belongs to whoever kept their sign-in, before the app has opened', () => {
  const p = phone();
  assert.equal(p.ctx.owMine({ queued_by: PAT.id }), true);
  assert.equal(p.ctx.owMine({ queued_by: 'parent-2' }), false);
  assert.equal(p.ctx.owMine({}), true, 'a change from a build that did not say');
});

// =====================================================================================================================
//  Logging out
// =====================================================================================================================

test('logging out logs out, whatever the server says or does not say', async () => {
  const cases = {
    'it answers': { ms: 0 },
    'no signal': { online: false, signOut: async () => ({ error: unreachable() }), ms: 0 },
    'it cannot be reached': { signOut: async () => ({ error: unreachable() }), ms: 0 },
    'the request throws': { signOut: async () => { throw unreachable(); }, ms: 0 },
    'it never answers': { signOut: () => new Promise(() => {}), ms: 3000 },
  };
  for (const [name, { ms, online = true, signOut }] of Object.entries(cases)) {
    const p = await phone({ signOut }).open();
    p.online = online;
    const left = p.ctx.logOutOfApp();
    if (ms) { await p.wait(ms - 100); assert.ok(!p.find('#authform'), name + ': it is given three seconds'); }
    await p.wait(100); await left;
    assert.equal(p.signOuts, 1, name + ': the server is asked');
    assert.deepEqual([...p.local.keys()].filter(k => k === KEY || k === 'pp_week_cache'), [], name + ': neither the sign-in nor the saved week stays on the phone');
    assert.ok(p.find('#authform'), name);
    assert.deepEqual([p.state.user, p.state.active, p.state.athletes.length], [null, null, 0], name);
    assert.equal(p.released, 1, name + ': its reminders are taken off this phone');
    assert.equal(p.forgotten, 1, name + ': and the answers of its last sign-up are forgotten');

    // The next person to open the app here, with or without a signal.
    const next = phone({ user: null, week: null, online });
    for (const [k, v] of p.local) next.local.set(k, v);
    await next.ctx.boot(); await next.wait(0);
    assert.ok(next.find('#authform'), name);
  }
});

test('a sign-in ended without the server\'s answer is over: nothing more is sent with it, and no late answer counts', async () => {
  const p = await phone({ signOut: () => new Promise(() => {}) }).open();
  const inside = { access_token: 'made-up-access-1', refresh_token: 'made-up-renewal-1', expires_at: 1, user: PAT };
  p.local.set(KEY, JSON.stringify(inside));
  const sent = [], late = held();
  p.ctx.fetch = async (url, init) => { sent.push(init); if (sent.length === 1) await late.gate; return { ok: true, status: 200 }; };
  // A renewal on its way when they log out. Its answer put the account back, on top of whoever had logged in since.
  const renewal = p.ctx.ppFetch('https://x.test/token', { headers: {}, body: JSON.stringify({ refresh_token: inside.refresh_token }) }).then(() => 'answered', err => err.name);
  await settle();
  const left = p.ctx.logOutOfApp(); await p.wait(3000); await left;
  assert.ok(p.find('#authform'));
  late.open();
  assert.equal(await renewal, 'No answer');
  // The sign-out itself, tried again by the library later on, logged out whoever was there by then.
  const again = await p.ctx.ppFetch('https://x.test/logout', { headers: { Authorization: 'Bearer ' + inside.access_token } }).then(() => 'answered', err => err.name);
  assert.equal(again, 'No answer');
  assert.equal(sent.length, 1);
  // The next person's own requests go through.
  assert.equal((await p.ctx.ppFetch('https://x.test/rest', { headers: { Authorization: 'Bearer made-up-access-2' } })).status, 200);
  assert.equal(sent.length, 2);
});

test('taking the reminders off the phone does not hold up logging out', async () => {
  const p = await phone().open();
  p.ctx.releasePushOnThisDevice = () => new Promise(() => {});
  const left = p.ctx.logOutOfApp();
  await p.wait(2900);
  assert.equal(p.signOuts, 0, 'while the sign-in still allows it');
  await p.wait(100); await left;
  assert.ok(p.find('#authform'));
});

test('being signed out from anywhere else takes the saved week with it', () => {
  const p = phone();
  p.authEvent('SIGNED_IN', { user: PAT });
  assert.ok(p.local.has('pp_week_cache'));
  p.authEvent('SIGNED_OUT', null);
  assert.equal(p.state.user, null);
  assert.ok(!p.local.has('pp_week_cache'));

  // With no sign-in kept, "nobody" at start-up means nobody.
  const nobody = phone({ user: null });
  nobody.state.user = PAT;
  nobody.authEvent('INITIAL_SESSION', null);
  assert.equal(nobody.state.user, null);
});

test('there is a way to log out from the saved week and from an Account that will not open', async () => {
  const closed = phone({ online: false });
  await closed.ctx.boot();
  const out = press(closed.find('#owOut')); await closed.wait(0); await out;
  assert.ok(closed.find('#authform'));

  const p = await phone().open();
  p.online = false;
  await p.ctx.renderApp('growth');
  assert.ok(!p.find('#ppLogOut'), 'it lives on Account');
  await p.ctx.renderApp('account');
  await press(p.find('#ppLogOut')); await p.wait(0);
  assert.ok(p.find('#authform'));

  // The page that says the server cannot be reached knows about a sign-in the app never got as far as reading.
  const down = phone({ server: false, week: null, getSession: async () => ({ data: { session: null }, error: unreachable() }) });
  await down.ctx.boot();
  assert.match(down.says(), /We can't reach Parent Playbook/);
  assert.ok(down.find('#owOut'));
});

// =====================================================================================================================
//  A section that cannot be read
// =====================================================================================================================

test('each section says there is no connection, and offers what still works', async () => {
  const p = await phone().open();
  p.online = false;
  for (const tab of ['growth', 'scan', 'insights', 'journey', 'profile', 'account']) {
    await p.ctx.renderApp(tab);
    assert.match(p.find('#screen').textContent, /No connection/, tab);
    assert.ok(p.find('#screen #ppRetry') && p.find('#screen #owBadge'), tab);
    assert.equal(!!p.find('#ppLog'), tab === 'journey', tab + ': a game can be logged from where games are');
  }
  await p.ctx.renderApp('week');
  assert.match(p.find('#screen').textContent, /You're offline.*Session 1/s);

  // Not to somebody who may only look.
  p.run("state.roles={ 'kid-1|parent-1':{ role:'family_view', ownerName:null } }");
  await p.ctx.renderApp('journey');
  assert.match(p.find('#screen').textContent, /This screen opens again when your signal is back/);
  assert.ok(!p.find('#ppLog'));

  // A server that does not answer is said differently, and the saved week still helps.
  p.run('state.roles={}'); p.online = true; p.server = false;
  await p.ctx.renderApp('profile');
  assert.match(p.find('#screen').textContent, /Couldn't load this screen/);
  await p.ctx.renderApp('week');
  assert.match(p.find('#screen').textContent, /We can't reach Parent Playbook.*Session 1/s);
});

test('trying again with still no connection says so, and the section opens by itself when there is one', async () => {
  const p = await phone().open();
  p.online = false;
  await p.ctx.renderApp('growth');
  await press(p.find('#ppRetry'));
  assert.deepEqual(p.toasts, ['Still no connection']);
  assert.ok(!p.find('#ppRetry').disabled, 'and it can be pressed again');
  p.online = true;
  await p.fire('online');
  assert.match(p.find('#screen').textContent, /growth, for real/);
  assert.equal(p.reloads, 0);

  // Also when something was sent on the way. The Week and the Journey were redrawn for that, and Growth was left up.
  p.online = false;
  await p.ctx.renderApp('profile');
  await p.ctx.owQueue({ kind_op: 'session_done', athlete_id: 'kid-1', done_on: '2026-12-22', title: 'Reliable hands', created_by: PAT.id });
  p.online = true; p.drawn.length = 0;
  await p.fire('online');
  assert.ok(p.toasts.includes('Synced 1 change'));
  assert.match(p.find('#screen').textContent, /profile, for real/);
  assert.deepEqual(p.drawn, ['profile'], 'once');
});

// =====================================================================================================================
//  Who the parent is to this child
// =====================================================================================================================

test('the role is asked for once, then used while it is asked again behind the screen', async () => {
  const slow = held(); let role = 'co_parent', wait = null;
  const p = phone({ answer: call => (call.table === 'family_members' && call.filters.length === 2
    ? (wait || Promise.resolve()).then(() => ({ data: [{ role }], error: null, status: 200 })) : null) });
  await p.open();
  assert.equal(p.state.role, 'co_parent');

  // The next tab does not wait for the answer. It used to be two more round trips before anything moved.
  wait = slow.gate; role = 'family_view'; p.drawn.length = 0;
  await p.ctx.renderApp('growth');
  assert.deepEqual(p.drawn, ['growth']);
  assert.equal(p.state.role, 'co_parent');
  // The owner has changed it meanwhile, so the screen is drawn again for the new role.
  slow.open(); await p.wait(0);
  assert.equal(p.state.role, 'family_view');
  assert.equal(p.state.canEdit, false);
  assert.deepEqual(p.drawn, ['growth', 'week'], 'family view has no Growth');

  // The same answer again redraws nothing, and no answer changes nothing.
  p.drawn.length = 0;
  await p.ctx.renderApp('journey'); await p.wait(0);
  assert.deepEqual(p.drawn, ['journey']);
  p.online = false;
  await p.ctx.renderApp('journey'); await p.wait(0);
  assert.equal(p.state.role, 'family_view', 'a failed read does not turn a grandparent into the owner');
});

test('the name in "ask ... to change it" is the open child\'s parent, not the last child\'s', () => {
  const p = phone();
  p.ctx.useRole({ role: 'family_view', ownerName: 'Jo' });
  assert.equal(p.state.ownerName, 'Jo');
  p.ctx.useRole({ role: 'family_view' });
  assert.equal(p.state.ownerName, null);
});

// =====================================================================================================================
//  A failed read is not an empty one
// =====================================================================================================================

test('a household lookup that failed never starts a second household', async () => {
  const failing = call => (call.table === 'family_members' && /role/.test(call.columns) ? noAnswer() : null);
  // Opening the app with no child on the account yet.
  const opening = phone({ athletes: [], week: null, answer: failing });
  await opening.ctx.boot();
  assert.deepEqual(opening.drawn, [], 'set-up is not opened');
  assert.match(opening.says(), /We can't reach Parent Playbook/);

  // "Add a child" from Account, and from the page for somebody whose access was taken away.
  const p = await phone({ answer: call => (p2.fail ? failing(call) : null) }).open();
  p2.fail = true; p.drawn.length = 0;
  await p.ctx.startChildSetup();
  assert.deepEqual(p.toasts, ['That did not load. Check your connection and try again.']);
  assert.deepEqual(p.drawn, [], 'the parent stays where they were');
  p2.fail = false;
  await p.ctx.startChildSetup();
  assert.deepEqual(p.drawn, ['child set-up:addChild'], 'and it goes into the household they have');

  // Finishing a profile that was started before logging in.
  p2.fail = true;
  p.ctx.obReadStash = () => ({ email: PAT.email, athlete: { first: 'Riley', bd: '2016-04-02' } });
  p.ctx.sheet = p.page.sheet; p.drawn.length = 0;
  p.ctx.offerPendingProfile();
  await press(p.page.top().querySelector('#pendingAdd'));
  assert.ok(p.page.top(), 'the question is still there to be answered again');
  assert.deepEqual(p.drawn, []);
});
const p2 = { fail: false };

test('a failure on the way into the app is always said, wherever it was started from', async () => {
  // Out of Your training, with no child on the account.
  const p = phone({ athletes: [], week: null });
  p.state.user = PAT; p.server = false;
  await p.ctx.renderApp('week');
  assert.match(p.says(), /We can't reach Parent Playbook/);

  // After choosing a new password: the form was left there with a spinner on its button.
  const reset = phone({ week: null });
  reset.ctx.renderResetPassword();
  reset.find('#np').value = reset.find('#np2').value = 'a-long-password';
  reset.server = false;
  await reset.find('#resetform').onsubmit({ preventDefault() {} });
  assert.ok(reset.toasts.some(said => /^Password updated/.test(said)));
  assert.match(reset.says(), /We can't reach Parent Playbook/);

  // And from an invitation: tests/audit-invitation.test.cjs.
});

test('someone whose access could not be checked is not taken for a new sign-up', async () => {
  const p = phone({ athletes: [], week: null, answer: call => (call.table === 'family_members' ? { data: [], error: null, status: 200 }
    : call.table === 'athlete_access' && !call.filters.some(([kind]) => kind === 'is') ? noAnswer() : null) });
  await p.ctx.boot();
  assert.deepEqual(p.drawn, []);
  assert.match(p.says(), /We can't reach Parent Playbook/);
});

// One screen from its own file. The background and `$` are only reached once the reads have been accepted, so they stand
// for "drawing began" and stop it there.
async function screenWith(file, name, broken) {
  const db = fakeDb(call => (call.table === broken ? noAnswer() : { data: call.one ? {} : [], error: null, status: 200, count: 0 }));
  const began = () => { throw new Error('drawing began'); };
  const ctx = vm.createContext({
    console: { error() {}, warn() {}, log() {} }, Date, sb: db.sb, H, esc, logUsageEvent() {}, setAppBg: began, $: began, ageFrom: () => 11, ageBand: () => '10-12', isoDay: () => '2026-12-21',
    mondayOfThisWeek: () => new Date(), dateForDayIndex: () => '2026-12-27', todayISO: () => '2026-12-23', bindTop() {},
    state: { user: PAT, active: { ...SAM }, athletes: [SAM], canEdit: true, role: 'owner', ref: { sports: [], positions: [], metrics: [] } },
  });
  ctx.window = ctx; ctx.self = ctx;
  vm.runInContext(read('js/' + file), ctx);
  try { await ctx[name](); return 'drew nothing'; } catch (e) { return /We can't reach Parent Playbook/.test(e.message || '') ? 'could not load' : e.message; }
}

test('Profile, Account and Growth say they could not load instead of drawing a failed read as an empty one', async () => {
  const screens = [
    { file: 'screen-profile.js', name: 'screenProfile', must: ['athlete_sports', 'athlete_access', 'athlete_invites', 'family_members'], may: ['sessions'] },
    { file: 'account.js', name: 'screenAccount', must: ['families', 'notification_prefs', 'family_members', 'guardians'], may: ['app_admins'] },
    { file: 'screen-growth.js', name: 'screenGrowth', must: ['goals', 'measurements', 'sessions', 'athlete_sports', 'athletes'], may: ['coach_updates', 'games', 'milestones'] },
  ];
  for (const { file, name, must, may } of screens) {
    assert.equal(await screenWith(file, name, null), 'drawing began', name + ' with everything answered');
    for (const table of must) assert.equal(await screenWith(file, name, table), 'could not load', `${name}: ${table}`);
    for (const table of may) assert.equal(await screenWith(file, name, table), 'drawing began', `${name} can do without ${table}`);
  }
});

test('Your training tells "nothing answered" from "not on this account yet"', async () => {
  const notThere = () => ({ data: null, error: { code: '42P01', message: 'relation does not exist' }, status: 404 });
  for (const [file, name, notHere] of [
    ['screen-adult.js', 'screenAdult', /Your training record isn't available on this account yet/],
    ['screen-adult-eating.js', 'screenAdultEating', /Meal planning isn't available on this account yet/],
  ]) {
    for (const answer of [noAnswer, notThere]) {
      const page = fakePage(); page.body.innerHTML = '<main id="screen"></main>';
      const renders = [];
      const ctx = vm.createContext({
        console: { error() {} }, Date, sb: fakeDb(answer).sb, H, esc, document: page.document, $: s => page.body.querySelector(s), renderApp: tab => { renders.push(tab); },
        adultTrainingOff: () => false, hasActiveAthlete: () => true, isoDay: () => '2026-12-21', mondayOfThisWeek: () => new Date(), dateForDayIndex: () => '2026-12-27', todayISO: () => '2026-12-23',
        state: { user: PAT, active: SAM, athletes: [SAM] },
      });
      vm.runInContext(read('js/screen-adult.js'), ctx);
      if (file !== 'screen-adult.js') vm.runInContext(read('js/' + file), ctx);
      await ctx[name]();
      const said = page.body.textContent;
      if (answer === notThere) { assert.match(said, notHere); assert.ok(!page.body.querySelector('#ppRetry')); continue; }
      assert.match(said, /This could not load\. Check your connection and try again\./, name);
      assert.doesNotMatch(said, notHere);
      await press(page.body.querySelector('#ppRetry'));
      assert.deepEqual(renders, ['adult']);
    }
  }
});

test('the Story approvals card stays away when there is no connection to approve them with', async () => {
  const source = extract(read('js/story-tools.js'), 'async function refreshStoryReviewAlert(){');
  for (const online of [false, true]) {
    const page = fakePage(); page.body.innerHTML = '<div id="storyReviewAlert" hidden></div>';
    const card = page.body.querySelector('#storyReviewAlert'); card.isConnected = true;
    const ctx = vm.createContext({ document: page.document, navigator: { onLine: online }, openStoryCollaboration() {},
      state: { active: SAM, user: PAT, canEdit: true, role: 'owner' }, sb: { from: () => ({ select: () => ({ eq: () => ({ eq: async () => noAnswer() }) }) }) } });
    vm.runInContext(source, ctx);
    await ctx.refreshStoryReviewAlert();
    assert.equal(card.hidden, !online);
    assert.equal(/Check Story approvals/.test(card.textContent), online, 'a server that failed is still worth a card');
  }
});

// Source, not behaviour: nothing here lays a page out.
test('a section that is slow to open shows it is working, without a flash on every tap (source)', () => {
  const css = read('css/app.css');
  const rule = /#screen:empty::before\{([^}]*)\}/.exec(css.slice(css.indexOf('#screen:empty::before{content')));
  assert.ok(rule, 'an empty section has a spinner');
  assert.match(rule[1], /opacity:0/);
  assert.match(rule[1], /animation:[^;]*\.\ds/, 'which waits before it is seen');
});
