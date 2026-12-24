// Regressions from the 2026-12-23 audit, in the files that decide where a signed-in parent lands and what
// their record shows: the pending-profile stash (auth.js), the edit-athlete form (screen-edit.js), the
// Journey's milestones and its failed reads (journey.js), and the app shell (shell.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { site } = require('./support/stand-in-site.cjs');
const { fakeSupabase } = require('./support/fake-supabase.cjs');
const { extract } = require('./support/stand-in-page.cjs');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const H = (s, ...v) => s.reduce((out, x, i) => out + x + (v[i] ?? ''), '');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- auth.js: the stash belongs to one account
function authContext({ email = 'pat@example.test', athletes = [], stash = null } = {}) {
  const calls = [];
  const sheets = [];
  const store = { stash };
  const ctx = {
    console, calls, sheets, store,
    root: { innerHTML: '' },
    state: { user: { id: 'u1', email }, athletes, active: null },
    location: { hash: '', search: '', origin: 'https://playbookbp.com', pathname: '/' }, history: { replaceState() {} },
    document: { body: { classList: { remove() {}, add() {} } } },
    H, esc, setAppBg() {}, $: () => ({}),
    APP_TABS: ['week', 'growth', 'scan', 'insights', 'journey', 'profile', 'account', 'activity', 'adult'],
    loadRef: async () => {}, loadPremium: async () => {}, loadAdultTrainingAccess: async () => {},
    adultTrainingOn: () => false,
    renderApp: async tab => calls.push('render:' + tab),
    renderOnboarding: () => calls.push('onboarding'),
    inviteTokenFromUrl: () => null, teamCodeFromUrl: () => null,
    obReadStash: () => store.stash,
    obClearStash: () => { store.stash = null; calls.push('clearStash'); },
    obReset: patch => calls.push('obReset:' + patch.mode + ':' + patch.athlete.first),
    finishOnboarding: async () => calls.push('finish'),
    sheet: html => {
      const buttons = {};
      const bg = { html, removed: false, remove() { this.removed = true; }, querySelector: sel => (buttons[sel] ||= {}) };
      bg.buttons = buttons; sheets.push(bg); return bg;
    },
    sb: fakeSupabase({ family_members: [{ family_id: 'fam1', guardian_id: 'u1', role: 'owner', created_at: '2026-01-01' }], teams: [], athlete_access: [] }),
  };
  vm.createContext(ctx);
  vm.runInContext(read('js/auth.js'), ctx);
  ctx.loadAthletes = async () => {};
  return ctx;
}
const stashFor = (email, first = 'Riley', bd = '2016-04-02') => ({ email, athlete: { first, bd }, consents: { child_data: true, account: true } });

test('a profile stashed by one person is not created under the next account to sign in on that device', async () => {
  const ctx = authContext({ email: 'someone-else@example.test', stash: stashFor('pat@example.test') });
  ctx.sb = fakeSupabase({ family_members: [], teams: [], athlete_access: [] });
  await ctx.afterLogin();
  assert.ok(!ctx.calls.includes('finish'), 'the other person\'s child must not be saved to this account');
  assert.deepEqual(ctx.calls, ['onboarding']);
  assert.equal(ctx.store.stash.athlete.first, 'Riley', 'and it is kept for the person it was promised to');

  // The same for an account that already has a child: it is not told about somebody else's.
  const settled = authContext({ email: 'someone-else@example.test', athletes: [{ id: 'a1', first_name: 'Sam', birthdate: '2014-01-05' }], stash: stashFor('pat@example.test') });
  await settled.afterLogin();
  assert.equal(settled.sheets.length, 0);
  assert.equal(settled.store.stash.athlete.first, 'Riley');
});

// The real stash of js/onboarding.js over a stand-in for the browser's storage, with the clock in the test's hands.
function stashOn(device, { email, now = '2026-12-23T12:00:00Z' } = {}) {
  const src = read('js/onboarding.js');
  const from = src.indexOf("const OB_STASH_KEY="), to = src.indexOf('async function obCreateAccount(){');
  assert.ok(from !== -1 && to > from, 'the stash section of js/onboarding.js is where it was');
  const ctx = vm.createContext({
    console, JSON, String, Date: { now: () => Date.parse(now) },
    localStorage: { getItem: k => (k in device ? device[k] : null), setItem: (k, v) => { device[k] = String(v); }, removeItem: k => { delete device[k]; } },
    state: { user: email ? { id: 'u', email } : null }, ob: null,
  });
  vm.runInContext(src.slice(from, to), ctx);
  return ctx;
}

test('someone waiting for their confirmation email keeps the profile while another account signs in and adds a child', () => {
  const phone = {};
  const pat = stashOn(phone);
  pat.ob = stashFor('Pat@Example.test');
  pat.obStash();

  // Their partner signs in on the same phone and saves a child of their own.
  stashOn(phone, { email: 'someone-else@example.test' }).obClearMyStash();
  assert.equal(stashOn(phone).obReadStash()?.athlete.first, 'Riley', '"held on this device until you confirm" stays true');

  // Pat confirms, signs in, and the profile is saved to Pat's account. Then it goes.
  const back = stashOn(phone, { email: 'pat@example.test' });
  assert.equal(back.obReadStash().athlete.first, 'Riley');
  back.obClearMyStash();
  assert.deepEqual(phone, {});
});

test('a held profile is gone after seven days, the next time anyone opens the page', () => {
  const phone = {};
  const pat = stashOn(phone, { now: '2026-12-01T12:00:00Z' });
  pat.ob = stashFor('pat@example.test');
  pat.obStash();
  stashOn(phone, { now: '2026-12-08T11:59:00Z' });
  assert.ok(phone.pp_pending_profile, 'still held on the seventh day');
  stashOn(phone, { now: '2026-12-08T12:01:00Z' });          // the page is opened; nobody signs in
  assert.deepEqual(phone, {}, 'an abandoned sign-up leaves no child\'s name on a shared computer');
});

test('the account that stashed the profile still has it finished, whatever the capitalisation of the email', async () => {
  const ctx = authContext({ email: 'Pat@Example.test', stash: stashFor('pat@example.test ') });
  await ctx.afterLogin();
  assert.deepEqual(ctx.calls, ['obReset:addChild:Riley', 'finish']);
});

test('a stash with no email on it is treated as nobody\'s', async () => {
  const ctx = authContext({ stash: { athlete: { first: 'Riley', bd: '2016-04-02' } } });
  assert.equal(ctx.pendingProfileForThisAccount(), null);
  assert.equal(ctx.store.stash, null);
});

test('an account that already has a child is asked about its stashed profile, and adding it is their choice', async () => {
  const ctx = authContext({ athletes: [{ id: 'a1', first_name: 'Sam', birthdate: '2014-01-05' }], stash: stashFor('pat@example.test') });
  await ctx.afterLogin();
  assert.deepEqual(ctx.calls, ['render:week'], 'nothing is created without a tap');
  assert.equal(ctx.sheets.length, 1);
  assert.match(ctx.sheets[0].html, /Finish Riley&#39;s profile\?|Finish Riley's profile\?/);
  await ctx.sheets[0].buttons['#pendingAdd'].onclick();
  assert.deepEqual(ctx.calls, ['render:week', 'obReset:addChild:Riley', 'finish']);
});

test('discarding the stashed profile clears it, and a profile that is already on the account is not offered twice', async () => {
  const ctx = authContext({ athletes: [{ id: 'a1', first_name: 'Sam', birthdate: '2014-01-05' }], stash: stashFor('pat@example.test') });
  await ctx.afterLogin();
  ctx.sheets[0].buttons['#pendingDiscard'].onclick();
  assert.equal(ctx.store.stash, null);
  assert.equal(ctx.sheets[0].removed, true);

  const dup = authContext({ athletes: [{ id: 'a2', first_name: ' riley', birthdate: '2016-04-02' }], stash: stashFor('pat@example.test') });
  await dup.afterLogin();
  assert.equal(dup.sheets.length, 0, 'the same child entered again elsewhere would otherwise be added twice');
  assert.equal(dup.store.stash, null);
});

// ------------------------------------------- auth.js: what was saved with no signal is sent once someone is signed in
const turn = () => new Promise(resolve => setImmediate(resolve));

test('changes saved with no signal are sent after sign-in, once the first screen is drawn', async () => {
  const ctx = authContext({ athletes: [{ id: 'a1', first_name: 'Sam', birthdate: '2014-01-05' }] });
  let drawn = false;
  ctx.renderApp = async tab => { await turn(); drawn = true; ctx.calls.push('render:' + tab); };
  ctx.owSync = async () => { ctx.calls.push('sync:' + (drawn ? 'after the screen' : 'before the screen')); };
  await ctx.afterLogin();
  await turn(); await turn();
  // The outbox's own send at page load runs before anyone is signed in and sends nothing, so this is the only one.
  assert.deepEqual(ctx.calls, ['render:week', 'sync:after the screen']);
});

test('a first screen that fails to draw does not stop the send, and start-up is told it failed', async () => {
  const ctx = authContext({ athletes: [{ id: 'a1', first_name: 'Sam', birthdate: '2014-01-05' }] });
  ctx.renderApp = async () => { throw new Error('week could not be read'); };
  ctx.owSync = async () => { ctx.calls.push('sync'); };
  await assert.rejects(ctx.afterLogin(), /week could not be read/);
  await turn(); await turn();
  assert.deepEqual(ctx.calls, ['sync']);
});

test('an account with no child yet is sent to set-up, and nothing is sent for it', async () => {
  const ctx = authContext();
  ctx.sb = fakeSupabase({ family_members: [], teams: [], athlete_access: [] });
  ctx.owSync = async () => { ctx.calls.push('sync'); };
  await ctx.afterLogin();
  await turn();
  assert.deepEqual(ctx.calls, ['onboarding']);
});

// ------------------------------------------------------- screen-edit.js: the form reads and keeps its own fields
function editContext(tables) {
  const el = {};
  const ctx = {
    console, H, esc,
    state: { active: { id: 'athlete-1', first_name: 'Sam' }, athletes: [], ref: { sports: [{ key: 'football', name: 'Football', level_vocab: ['rec'] }] } },
    root: { innerHTML: '', querySelectorAll: () => [] },
    document: { body: { classList: { remove() {} } } },
    setAppBg() {}, loadRef: async () => {}, bootError: () => { ctx.bootErrors = (ctx.bootErrors || 0) + 1; },
    adminError: (retry, title, from) => { (ctx.failures ||= []).push([title, from, retry === ctx.openEditAthlete]); },
    ageFrom: () => 11, ageBand: () => 'preteen', todayISO: () => '2026-12-23', posChips: () => '',
    $: sel => (el[sel] ||= { textContent: '', innerHTML: '', disabled: false, querySelectorAll: () => [] }),
    loadAthletes: async () => {}, toast: () => {}, renderApp: () => {},
    sb: fakeSupabase(tables),
  };
  ctx.el = el;
  vm.createContext(ctx);
  vm.runInContext(read('js/screen-edit.js'), ctx, { filename: 'screen-edit.js' });
  return ctx;
}

test('opening the edit form loads sex at birth from the row, so saving a name fix does not erase it', async () => {
  const tables = {
    athletes: [{ id: 'athlete-1', first_name: 'Sam', nickname: null, birthdate: '2015-05-12', dominant_hand: 'left', sex_at_birth: 'female' }],
    athlete_sports: [{ id: 'sport-1', athlete_id: 'athlete-1', sport_key: 'football', is_primary: true, positions: [], level: null, created_at: '2026-01-01' }],
  };
  const ctx = editContext(tables);
  // state.active is the athlete-list row, which never carried sex at birth.
  assert.equal(ctx.state.active.sex_at_birth, undefined);
  await ctx.openEditAthlete();
  assert.equal(vm.runInContext('ed.sex', ctx), 'female');
  vm.runInContext("ed.first='Samantha'", ctx);
  await ctx.edSave();
  const saved = ctx.sb.log.find(entry => entry[0] === 'update' && entry[1] === 'athletes');
  assert.ok(saved, 'the athlete row is updated');
  assert.equal(JSON.stringify(saved).includes('"sex_at_birth":"female"'), true, 'the stored value is written back, not null');
});

test('a profile with no position or level can still be saved', async () => {
  const tables = {
    athletes: [{ id: 'athlete-1', first_name: 'Sam', birthdate: '2015-05-12' }],
    athlete_sports: [{ id: 'sport-1', athlete_id: 'athlete-1', sport_key: 'football', is_primary: true, positions: [], level: null, created_at: '2026-01-01' }],
  };
  const ctx = editContext(tables);
  await ctx.openEditAthlete();
  await ctx.edSave();
  assert.equal(ctx.el['#edErr'].textContent, '');
  assert.ok(ctx.sb.log.some(entry => entry[0] === 'update' && entry[1] === 'athlete_sports'));
});

test('the edit form refuses to open when the athlete row cannot be read, so it cannot save blanks over it', async () => {
  const ctx = editContext({ athletes: [], athlete_sports: [] });
  await ctx.openEditAthlete();
  assert.deepEqual(ctx.failures, [['Edit Sam', 'profile', true]], 'it says so in place, with Retry and a way back to the Profile');
  assert.equal(ctx.bootErrors, undefined, 'one read that failed does not replace the whole app');
  assert.equal(ctx.el['#edSave'], undefined, 'and there is no form');
});

// ------------------------------------------------------------------- journey.js: every milestone has a home
function journeyHelpers() {
  const ctx = { console, state: {}, SPORT_EMOJI: {} };
  vm.createContext(ctx);
  const src = read('js/journey.js');
  const start = src.indexOf('function jrnMilestoneSeasons(');
  const end = src.indexOf('async function screenJourney(){');
  assert.ok(start > 0 && end > start, 'jrnMilestoneSeasons not found');
  vm.runInContext(src.slice(start, end), ctx);
  return ctx;
}

test('a milestone dated after the last game is shown in the nearest season instead of nowhere', () => {
  const { jrnMilestoneSeasons } = journeyHelpers();
  const seasons = ['Fall 2026', 'Spring 2026'];
  const span = { 'Fall 2026': { lo: '2026-09-05', hi: '2026-10-24' }, 'Spring 2026': { lo: '2026-03-07', hi: '2026-05-16' } };
  const miles = [
    { id: 'today', milestone_date: '2026-12-23' },      // after every game: this is the default date
    { id: 'inside', milestone_date: '2026-04-11' },     // bracketed by spring
    { id: 'summer', milestone_date: '2026-06-01' },     // between seasons, nearer spring
    { id: 'before', milestone_date: '2025-11-30' },     // before the first game ever
    { id: 'undated', milestone_date: null },
  ];
  const out = JSON.parse(JSON.stringify(jrnMilestoneSeasons(seasons, span, miles)));
  assert.deepEqual(out['Fall 2026'].map(m => m.id), ['today']);
  assert.deepEqual(out['Spring 2026'].map(m => m.id), ['inside', 'summer', 'before', 'undated']);
  const placed = Object.values(out).flat().length;
  assert.equal(placed, miles.length, 'every milestone is drawn exactly once');
});

test('with only undated games every milestone still lands in the last group, and no seasons means no groups', () => {
  const { jrnMilestoneSeasons } = journeyHelpers();
  const out = JSON.parse(JSON.stringify(jrnMilestoneSeasons(['Season not set'], {}, [{ id: 'm1', milestone_date: '2026-12-23' }])));
  assert.deepEqual(out, { 'Season not set': [{ id: 'm1', milestone_date: '2026-12-23' }] });
  assert.deepEqual(JSON.parse(JSON.stringify(jrnMilestoneSeasons([], {}, [{ id: 'm1' }]))), {});
});

test('the Journey reports a failed read instead of drawing an empty record', () => {
  const src = read('js/journey.js');
  assert.match(src, /for\(const r of loaded\.slice\(0,4\)\) if\(r && r\.error\) throw r\.error;/,
    'sports, games, milestones and media must load or the screen says it could not');
  assert.match(src, /const rows=jrnTimeline\(inSeason, milesBySeason\[sn\]\|\|\[\]\);/);
});

// ----------------------------------------------------------------------------- shell.js: the app shell
test('the shell has one main region and a heading for the section', () => {
  const src = read('js/shell.js');
  assert.match(src, /<main id="screen" tabindex="-1" aria-labelledby="screenTitle"><\/main>/);
  assert.match(src, /<h1 class="sr-only" id="screenTitle">\$\{title\}<\/h1>/);
  assert.match(read('css/app.css'), /\.sr-only\{/, 'the heading is hidden visually, not from a screen reader');
});

function shellRenderApp(stubs) {
  const source = ['function showAddress(tab, instead){', 'function wholePage(tab, fromPop, draw){', 'async function renderApp(tab, fromPop, opts){']
    .map(header => extract(read('js/shell.js'), header)).join('\n');
  return new Function(...Object.keys(stubs), source + '\nreturn renderApp;')(...Object.values(stubs));
}

test('a slow older render that finishes last does not leave its screen under the newer tab', async () => {
  const state = { active: { id: 'a1', first_name: 'Sam' }, canEdit: true, role: 'owner' };
  const screenEl = { firstElementChild: null, focus() {} };
  const painted = [];
  let releaseWeek;
  const weekGate = new Promise(resolve => { releaseWeek = resolve; });
  const paint = name => { screenEl.firstElementChild = { name }; painted.push(name); };
  const stubs = {
    state, root: { innerHTML: '' }, H, console,
    adultTrainingOff: () => true, afterLogin: async () => {}, screenOrganizationAccount: async () => {},
    document: { body: { classList: { remove() {} } }, querySelector: () => null },
    setAppBg() {}, loadRole: async () => {}, renderCoachView: async () => {},
    location: { hash: '', pathname: '/', search: '' }, history: { pushState() {}, replaceState() {} },
    navBtn: () => '', bindNav() {}, screenError() { painted.push('error'); },
    $: sel => (sel === '#screen' ? screenEl : null),
    screenWeek: async () => { await weekGate; paint('week'); },
    screenJourney: async () => { paint('journey'); },
    screenGrowth: async () => {}, screenScan: async () => {}, screenBodyInsights: async () => {}, screenAccount: async () => {},
    screenAdult: async () => {}, screenActivity: async () => {}, screenProfile: async () => {},
  };
  const renderApp = shellRenderApp(stubs);
  const slow = renderApp('week');
  await renderApp('journey');
  assert.deepEqual(painted, ['journey']);
  releaseWeek();
  await slow;
  assert.deepEqual(painted, ['journey', 'week', 'journey'], 'the overtaken week is drawn over, by the section that is current');
  assert.equal(screenEl.firstElementChild.name, 'journey');
});

test('an overtaken render that fails does not put an error over the screen that loaded', async () => {
  const state = { active: { id: 'a1', first_name: 'Sam' }, canEdit: true, role: 'owner' };
  const screenEl = { firstElementChild: null, focus() {} };
  const events = [];
  let failWeek;
  const weekGate = new Promise((resolve, reject) => { failWeek = reject; });
  const stubs = {
    state, root: { innerHTML: '' }, H, console: { error() {} },
    adultTrainingOff: () => true, afterLogin: async () => {}, screenOrganizationAccount: async () => {},
    document: { body: { classList: { remove() {} } }, querySelector: () => null },
    setAppBg() {}, loadRole: async () => {}, renderCoachView: async () => {},
    location: { hash: '', pathname: '/', search: '' }, history: { pushState() {}, replaceState() {} },
    navBtn: () => '', bindNav() {}, screenError: tab => events.push('error:' + tab),
    $: sel => (sel === '#screen' ? screenEl : null),
    screenWeek: async () => { await weekGate; },
    screenJourney: async () => { screenEl.firstElementChild = { name: 'journey' }; events.push('journey'); },
    screenGrowth: async () => {}, screenScan: async () => {}, screenBodyInsights: async () => {}, screenAccount: async () => {},
    screenAdult: async () => {}, screenActivity: async () => {}, screenProfile: async () => {},
  };
  const renderApp = shellRenderApp(stubs);
  const slow = renderApp('week');
  await renderApp('journey');
  failWeek(new Error('network'));
  await slow;
  assert.deepEqual(events, ['journey']);
});

// --------------------------------------------------------------- init.js: a one-time link says whose account opened
function linkContext({ before = null, result }) {
  const src = read('js/init.js');
  const from = src.indexOf('async function ppVerifyEmailLink(link){');
  const to = src.indexOf('// Everything that runs on load lives here');
  assert.ok(from !== -1 && to > from, 'missing: ppVerifyEmailLink');
  const ctx = {
    console: { error() {} }, URLSearchParams, JSON, Date,
    toasts: [], verified: [],
    location: { search: '?token_hash=abc&type=signup', pathname: '/', hash: '' },
    history: { replaceState: (a, b, url) => { ctx.address = url; } },
    localStorage: { getItem: () => null, removeItem: () => {} },
    toast: m => ctx.toasts.push(m),
    sb: { auth: {
      getSession: async () => ({ data: { session: before ? { user: before } : null } }),
      verifyOtp: async link => { ctx.verified.push(link); return result; },
    } },
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(from, to), ctx);
  return ctx;
}

test('a one-time email link names the account it signed in, and says when it switched accounts', async () => {
  const me = { id: 'u1', email: 'pat@example.test' }, other = { id: 'u2', email: 'someone-else@example.test' };

  const fresh = linkContext({ result: { data: { user: me }, error: null } });
  assert.equal(await fresh.ppVerifyEmailLink({ token_hash: 'abc', type: 'signup' }), true);
  assert.deepEqual(fresh.toasts, ['Signed in as pat@example.test']);
  assert.equal(fresh.address, '/', 'the one-time token is taken out of the address');

  // Already signed in as one account, and the link belongs to another: the change is said outright.
  const switched = linkContext({ before: me, result: { data: { user: other }, error: null } });
  await switched.ppVerifyEmailLink({ token_hash: 'abc', type: 'magiclink' });
  assert.deepEqual(switched.toasts, ['Signed in as someone-else@example.test. This link switched you from pat@example.test.']);

  // The same account again is not a switch.
  const same = linkContext({ before: me, result: { data: { user: me }, error: null } });
  await same.ppVerifyEmailLink({ token_hash: 'abc', type: 'email' });
  assert.deepEqual(same.toasts, ['Signed in as pat@example.test']);

  // A reset link goes to the new-password screen and says nothing here; a dead link keeps its own message.
  const reset = linkContext({ result: { data: { user: me }, error: null } });
  await reset.ppVerifyEmailLink({ token_hash: 'abc', type: 'recovery' });
  assert.deepEqual(reset.toasts, []);
  const dead = linkContext({ result: { data: { user: null }, error: { message: 'expired' } } });
  assert.equal(await dead.ppVerifyEmailLink({ token_hash: 'abc', type: 'signup' }), false);
  assert.equal(dead.toasts.length, 1);
  assert.match(dead.toasts[0], /expired or was already used/);
});

// ------------------------------------------------- init.js / onboarding.js: what happens while the server is down
// One browser tab's sessionStorage. It outlives a reload, which is the whole point of these tests.
function tabStorage() {
  const kept = {};
  return { kept, getItem: k => (k in kept ? kept[k] : null), setItem: (k, v) => { kept[k] = String(v); }, removeItem: k => { delete kept[k]; } };
}

// The "can't reach us" screen as one page load sees it. A reload is a new call with the same storage.
function failScreenLoad(storage, clock, { online = true } = {}) {
  const src = read('js/init.js');
  const from = src.indexOf('const OW_STEPS=');
  const to = src.indexOf('sb.auth.onAuthStateChange(');
  assert.ok(from !== -1 && to > from, 'missing: owBackoff');
  const bar = { style: {} }, next = { textContent: '' };
  const ctx = {
    JSON, sessionStorage: storage, Date: { now: () => clock.now },
    navigator: { onLine: online },
    document: { querySelector: sel => (sel === '.ow-count i' ? bar : null) },
    $: sel => (sel === '#owNext' ? next : null),
    requestAnimationFrame: fn => fn(),
    timers: [], reloads: 0,
    setTimeout: (fn, ms) => { ctx.timers.push({ fn, ms }); },
    location: { reload: () => { ctx.reloads++; } },
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(from, to), ctx);
  ctx.owBackoff();
  return { ctx, next, wait: ctx.timers[0] ? ctx.timers[0].ms : null, fire: () => ctx.timers.shift().fn() };
}

test('a server that stays down is retried after 2, 5 and 15 seconds and then left alone, across the reloads', () => {
  const storage = tabStorage(), clock = { now: 1_000_000 };
  const waits = [];
  for (let load = 0; load < 6; load++) {
    const page = failScreenLoad(storage, clock);
    waits.push(page.wait);
    if (page.wait == null) { assert.match(page.next.textContent, /Still not back/); continue; }
    clock.now += page.wait + 800;          // the wait, then the time the reload takes
    page.fire();
    assert.equal(page.ctx.reloads, 1, 'each retry is one reload');
  }
  // It used to be 2000 on every load, forever: the count lived in a variable that the reload reset.
  assert.deepEqual(waits, [2000, 5000, 15000, null, null, null]);
});

test('the retry count starts over after a load that worked, and after the screen has been left for two minutes', () => {
  const storage = tabStorage(), clock = { now: 1_000_000 };
  failScreenLoad(storage, clock); failScreenLoad(storage, clock);
  assert.equal(failScreenLoad(storage, clock).wait, 15000);
  assert.equal(failScreenLoad(storage, clock).wait, null, 'stopped');

  clock.now += 121_000;
  assert.equal(failScreenLoad(storage, clock).wait, 2000, 'a much later try is a new outage');

  const page = failScreenLoad(storage, clock);
  assert.equal(page.wait, 5000);
  page.ctx.owBackoffReset();
  assert.equal(failScreenLoad(storage, clock).wait, 2000, 'a load that worked clears the count');

  // With no connection it does not reload at all; it waits for the next step instead.
  const offline = failScreenLoad(tabStorage(), clock, { online: false });
  offline.fire();
  assert.equal(offline.ctx.reloads, 0);
  assert.equal(offline.ctx.timers[0].ms, 5000);
});

// boot() with a signed-out visitor, at the address the app opens on.
function bootLoad(storage, { hash = '#app', search = '' } = {}) {
  const src = read('js/init.js');
  const from = src.indexOf('async function boot(mode){');
  const to = src.indexOf('// Safety net: if the landing markup is ever absent');
  assert.ok(from !== -1 && to > from, 'missing: boot');
  const ctx = {
    console: { error() {} }, sessionStorage: storage, shown: [], location: { hash, search },
    PP_RECOVERY: false, PP_EMAIL_LINK: null, state: {},
    sb: { auth: { getSession: async () => ({ data: { session: null } }) } },
    inviteTokenFromUrl: () => null,
    renderOnboarding: () => { ctx.shown.push('signup'); },
    renderAuth: mode => { ctx.shown.push(mode); },
    renderResetPassword() {}, renderRedeem() {}, afterLogin: async () => {}, owBackoffReset() {}, bootError() {},
    setTimeout: () => 0, clearTimeout() {},
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(from, to), ctx);
  return ctx;
}

test('someone who tapped Start free is still signing up after the retry reload, until they choose Log in', async () => {
  const storage = tabStorage();
  const first = bootLoad(storage);
  await first.boot('signup');
  assert.deepEqual(first.shown, ['signup']);

  // The reload: the address says only #app, so boot() is called with no mode. It used to show the log-in form.
  const reloaded = bootLoad(storage);
  await reloaded.boot();
  assert.deepEqual(reloaded.shown, ['signup']);

  const chose = bootLoad(storage);
  await chose.boot('login');
  assert.deepEqual(chose.shown, ['login']);
  const after = bootLoad(storage);
  await after.boot();
  assert.deepEqual(after.shown, ['login'], 'the kept ask is dropped once they ask to log in');

  // The ask is for the address the questions run at. A link to log in, or to an organization's account, is not
  // answered with them.
  for (const address of [{ search: '?login=1' }, { search: '?team=BEARS26&login=1' }, { hash: '#account' }, { hash: '#journey' }]) {
    const kept = tabStorage(); kept.setItem('pp_entry', 'signup');
    const linked = bootLoad(kept, address);
    await linked.boot();
    assert.deepEqual(linked.shown, ['login'], JSON.stringify(address));
  }

  // A visitor who never asked for sign-up gets the log-in form, as before.
  const plain = bootLoad(tabStorage());
  await plain.boot();
  assert.deepEqual(plain.shown, ['login']);
});

test('the sign-up screen reports the real error when it cannot load, and keeps the ask until there is an account', async () => {
  const src = read('js/onboarding.js');
  const from = src.indexOf('async function renderOnboarding(){');
  const to = src.indexOf('\n}\n', from) + 3;
  assert.ok(from !== -1 && to > from, 'missing: renderOnboarding');
  function load({ fail, user = null, asked = true }) {
    const storage = tabStorage();
    if (asked) storage.setItem('pp_entry', 'signup');
    const down = Object.assign(new Error('TypeError: Failed to fetch'), {});
    const ctx = {
      console: { error() {} }, sessionStorage: storage, calls: [], state: { user },
      document: { body: { classList: { remove() {} } } }, setAppBg() {},
      loadRef: async () => { if (fail) throw down; },
      bootError: err => { ctx.calls.push(['bootError', err]); },
      owBackoffReset: () => { ctx.calls.push(['reset']); },
      obReset: () => { ctx.calls.push(['obReset']); }, teamCodeFromUrl: () => null, obStep: () => { ctx.calls.push(['obStep']); },
    };
    vm.createContext(ctx);
    vm.runInContext(src.slice(from, to), ctx);
    return { ctx, storage, down };
  }
  const bad = load({ fail: true });
  await bad.ctx.renderOnboarding();
  assert.deepEqual(bad.ctx.calls, [['bootError', bad.down]], 'the error itself is passed on, so the right screen is chosen');
  assert.equal(bad.storage.getItem('pp_entry'), 'signup', 'the ask is kept for the retry');

  const good = load({ fail: false });
  await good.ctx.renderOnboarding();
  assert.deepEqual(good.ctx.calls.map(c => c[0]), ['reset', 'obReset', 'obStep']);
  // A phone reloads a page that was left for a while. Half way through the questions that opened a log-in form.
  assert.equal(good.storage.getItem('pp_entry'), 'signup', 'a reload comes back to the questions');

  // "New here? Start your athlete's playbook", on the log-in form, asks for the same thing.
  const swapped = load({ fail: false, asked: false });
  await swapped.ctx.renderOnboarding();
  assert.equal(swapped.storage.getItem('pp_entry'), 'signup');

  // Somebody signed in, adding the first child, has an account already.
  const signedIn = load({ fail: false, user: { id: 'parent' } });
  await signedIn.ctx.renderOnboarding();
  assert.equal(signedIn.storage.getItem('pp_entry'), null);
});

test('a link to a section of the public page takes the keyboard and a screen reader there', async () => {
  const s = await site();
  const links = s.$('#landing').querySelectorAll('[data-scroll]');
  assert.ok(links.length > 5);
  for (const link of links) {
    link.focus(); await s.tap(link);
    const section = s.$(link.getAttribute('data-scroll')), on = s.page.document.activeElement;
    assert.ok(section, 'the section exists: ' + link.getAttribute('data-scroll'));
    assert.ok(section.contains(on) && /^h[1-3]$/.test(on.tagName), link.getAttribute('data-scroll') + ' has the focus on its heading, not on ' + on.tagName);
  }
  assert.equal(s.isPublic(), true);
});

// ------------------------------------------------------------------------------- landing.js: the menu on a phone
// js/landing.js over a page holding only the header and the text under it.
function landingPage() {
  const listeners = {};
  const node = (inside = []) => {
    const classes = new Set(), on = {}, attrs = {};
    return { classes, on, attrs, inside,
      classList: { add: c => classes.add(c), contains: c => classes.has(c), toggle: (c, yes) => (yes ? classes.add(c) : classes.delete(c)) },
      addEventListener: (type, fn) => { on[type] = fn; }, setAttribute: (k, v) => { attrs[k] = v; }, focus() { page.focused = this; },
      contains(el) { return el === this || inside.includes(el); } };
  };
  const button = node(), link = node(), text = node(), head = node([button, link]);
  button.closest = () => head;
  head.querySelectorAll = () => [link];
  const page = { head, button, link, text, focused: null,
    fire(type, target, extra = {}) { for (const fn of listeners[type] || []) fn({ target, ...extra }); if (type === 'click') target.on.click?.({ target, preventDefault() {} }); },
    get open() { return head.classes.has('open'); } };
  const ctx = {
    location: { hash: '', search: '', pathname: '/' }, history: { pushState() {}, replaceState() {} }, navigator: {},
    localStorage: { length: 0, key: () => null, getItem: () => null },
    document: { getElementById: id => (id === 'lpMenuBtn' ? button : ['landing', 'root'].includes(id) ? node() : null), querySelectorAll: () => [], body: node(), documentElement: node(),
      addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } },
    boot() {},
  };
  ctx.window = Object.assign(ctx, { matchMedia: () => ({ matches: false }), addEventListener() {} });
  vm.runInNewContext(read('js/landing.js'), ctx, { filename: 'js/landing.js' });
  return page;
}

test('the section menu closes when the page under it is touched, even where no click is sent', () => {
  const page = landingPage();
  page.fire('click', page.button);
  assert.equal(page.open, true);
  assert.equal(page.button.attrs['aria-expanded'], 'true');

  page.fire('pointerdown', page.link);
  assert.equal(page.open, true, 'touching the menu itself does not close it before the link is followed');
  page.fire('pointerdown', page.text);                       // Safari on an iPhone stops here for plain text: no click
  assert.equal(page.open, false);
  assert.equal(page.button.attrs['aria-expanded'], 'false');

  // The button still opens and closes it, and does not open it again after its own touch.
  page.fire('pointerdown', page.button); page.fire('click', page.button);
  assert.equal(page.open, true);
  page.fire('pointerdown', page.button); page.fire('click', page.button);
  assert.equal(page.open, false);

  page.fire('click', page.button);
  page.fire('keydown', page.text, { key: 'Escape' });
  assert.equal(page.open, false);
  assert.equal(page.focused, page.button, 'Escape gives the keyboard back to the button');
});
