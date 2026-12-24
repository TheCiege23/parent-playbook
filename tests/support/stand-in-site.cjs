// The whole site on a stand-in page: the public page as index.html has it, with the app behind it, every script index.html
// loads from this repository, in its order, and a history that behaves as a browser's does. Nothing of the app is
// replaced except what draws the child-facing sections, because most of these tests are about getting around and not
// about what a section shows. A test that is names the ones it wants in `real`. The database answers what the test tells
// it to.
//
// Used by tests/audit-back-button, audit-left-while-loading, audit-late-saves, audit-failed-reads and audit-invitation.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { read, settle, El, MutationObserver, fakePage, fakeHistory, fakeDb, noAnswer } = require('./stand-in-page.cjs');

const INDEX = read('index.html');
const between = (from, to) => { const a = INDEX.indexOf(from), b = INDEX.indexOf(to, a); assert.ok(a >= 0 && b > a, 'index.html has ' + from); return INDEX.slice(a, b); };
const PUBLIC = between('<div id="landing">', '<div class="wrap" id="root" hidden>');
const APP = between('<div class="wrap" id="root" hidden>', '\n</div>') + '\n</div>';
const FILES = [...INDEX.matchAll(/<script[^>]*\ssrc="\/(js\/[^"]+)"/g)].map(m => m[1]);
// Read and compiled once; run afresh for every page.
const scripts = FILES.map(file => new vm.Script(read(file), { filename: file }));

const KEY = 'sb-xqvqjkdxykowwpcmyudz-auth-token';               // where supabase-js keeps this project's sign-in
const PAT = { id: 'parent-1', email: 'pat@example.test' };
const SAM = { id: 'kid-1', first_name: 'Sam', family_id: 'fam-1', birthdate: '2015-03-01' };
const REF = {
  sports: [{ key: 'football', name: 'Football', sort: 1, selectable: true, level_vocab: ['Rec', 'Travel'] }, { key: 'soccer', name: 'Soccer', sort: 2, selectable: true, level_vocab: [] }],
  positions: [{ sport_key: 'football', code: 'RB', name: 'Running Back', sort: 1 }],
  metrics: [{ key: 'vertical_jump', name: 'Vertical jump', unit: 'in', sort: 1 }],
};
const rows = data => ({ data, error: null, status: 200 });

// Answers for somebody who runs a roster and also reviews for the site, so that every page there is can be opened, with
// one thing waiting in each queue.
const TEAM = { id: 'team-1', name: 'Riverside Hawks', sport_key: 'football', join_code: 'HAWKS26', is_active: true, created_by: PAT.id, practice_days: [1, 3], created_at: '2026-09-01T00:00:00Z' };
const PLAYER = { id: 'kid-9', first_name: 'Kim', birthdate: '2014-05-05', sex_at_birth: null };
const TRAINER = { id: 'trainer-1', display_name: 'Coach Dee', status: 'submitted', submitted_at: '2026-12-01T00:00:00Z' };
const CAMP = { id: 'camp-1', org_name: 'Riverside Camp', contact_name: 'Lee', contact_email: 'lee@example.test', sport_key: 'football', location_text: 'Riverside', external_signup_url: 'https://camp.example.test', status: 'pending', created_at: '2026-12-01T00:00:00Z' };
const MESSAGE = { id: 'update-1', athlete_id: PLAYER.id, sender_id: 'coach-1', kind: 'announcement', body: 'Call me.', created_at: '2026-12-20T00:00:00Z', admin_reviewed: false };
const office = call => {
  const one = row => rows(call.one ? row : [row]), waiting = call.op !== 'select' || call.filters.some(([kind, , value]) => kind === 'eq' && value === 'pending');
  switch (call.table) {
    case 'teams': return one(TEAM);
    case 'team_memberships': return rows([{ id: 'member-1', team_id: TEAM.id, athlete_id: PLAYER.id }]);
    case 'rpc:roster_athletes': return rows([PLAYER]);
    case 'app_admins': return one({ guardian_id: PAT.id });
    case 'adult_training_access': return rows([{ guardian_id: PAT.id }]);
    case 'trainer_profiles': return one(TRAINER);
    case 'trainer_verifications': return rows(call.op === 'update' ? [{ id: 'check-1' }] : []);
    case 'camps': return rows(waiting ? [CAMP] : []);
    case 'coach_updates': return rows([MESSAGE]);
    case 'coach_update_reports': return rows([{ id: 'report-1', update_id: MESSAGE.id, reported_by: PAT.id, reason: 'Please look at this', status: 'open', created_at: '2026-12-21T00:00:00Z' }]);
  }
};

const rest = async (turns = 16) => { for (let i = 0; i < turns; i++) await settle(); };
// An answer that waits until the test lets it through.
const gate = () => { let open; const waiting = new Promise(resolve => { open = resolve; }); return { waiting, open }; };

// Opens the site at an address. `user` is who is signed in on this device; `answer(call)` is the database's reply, and
// nothing means the ordinary one: Pat, who runs the household with Sam in it. It may be a promise, and so be slow.
async function site({ at = '/', user = null, children = user ? [SAM] : [], answer = () => null, auth = {}, real = [], browser = fakeHistory(at), local = new Map(), tab = new Map() } = {}) {
  const options = { at, user, children, answer, auth, real, browser, local, tab };
  const page = fakePage(), listeners = {}, keys = new Set();
  const html = new El('html', { class: INDEX.includes('pp-boot') ? 'pp-boot' : '' });
  page.body.innerHTML = '<div id="appbg"></div>' + PUBLIC + APP;
  if (user) local.set(KEY, JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_at: 1, user }));
  El.focused = null;

  const s = { page, local, tab, browser, drawn: [], toasts: [], errors: [], scrollY: 0, unload: 0 };
  // A section is drawn empty and filled in once its reads are back. An empty page has nothing to scroll, so a browser
  // is at the top of it by then, wherever it was before. A page that says it is loading is as short.
  const inner = Object.getOwnPropertyDescriptor(El.prototype, 'innerHTML');
  Object.defineProperty(page.body.querySelector('#root'), 'innerHTML', { get() { return inner.get.call(this); }, set(text) { inner.set.call(this, text); if (/<main id="screen"[^>]*><\/main>|^\s*<div class="center-screen"/.test(text)) s.scrollY = 0; } });
  const table = {
    athletes: call => rows(call.one ? { family_id: 'fam-1', first_name: 'Sam', birthdate: '2015-03-01' } : children),
    family_members: () => rows(children.length ? [{ family_id: 'fam-1', role: 'owner' }] : []),
    sports: () => rows(REF.sports), positions: () => rows(REF.positions), metrics: () => rows(REF.metrics),
    families: () => rows([{ id: 'fam-1', name: 'The Parents' }]),
    guardians: call => rows(call.one ? { display_name: 'Pat', birthdate: null } : []),
  };
  const usual = call => (table[call.table] ? table[call.table](call) : call.one ? rows(null) : null);
  const db = s.db = fakeDb(call => {
    const own = answer(call);
    return own && own.then ? own.then(reply => reply || usual(call) || rows([])) : own || usual(call);
  });
  const storage = map => ({
    get length() { return map.size; }, key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, removeItem: k => { map.delete(k); },
  });
  const document = Object.assign(page.document, {
    documentElement: html, head: new El('head'), title: 'Parent Playbook', visibilityState: 'visible', referrer: '',
    addEventListener: (type, fn) => { if (type === 'keydown') keys.add(fn); else (listeners[type] ||= []).push(fn); },
    removeEventListener: (type, fn) => { keys.delete(fn); listeners[type] = (listeners[type] || []).filter(f => f !== fn); },
  });
  delete document.activeElement;
  Object.defineProperty(document, 'activeElement', { get: () => (El.focused && page.body.contains(El.focused) ? El.focused : page.body) });

  const signedIn = () => JSON.parse(local.get(KEY) || 'null');
  const ctx = vm.createContext({
    console: { error(...args) { s.errors.push(args); }, warn() {}, log() {}, info() {}, debug() {} },
    URL, URLSearchParams, TextEncoder, TextDecoder, Blob, AbortController, structuredClone, crypto: globalThis.crypto, performance,
    document, history: browser.history, location: browser.location, MutationObserver,
    navigator: { onLine: true, userAgent: 'Mozilla/5.0 (Linux; Android 15)', language: 'en-US', maxTouchPoints: 5 },
    localStorage: storage(local), sessionStorage: storage(tab), matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    requestAnimationFrame: fn => { setImmediate(fn); return 0; }, cancelAnimationFrame() {},
    // What is due now happens a moment later. A real wait does not come round while a test is looking.
    setTimeout: (fn, ms, ...args) => { if (!ms) setImmediate(() => fn(...args)); return 0; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    fetch: async () => { throw new TypeError('Failed to fetch'); },
    scrollTo: (x, y) => { s.scrollY = typeof x === 'object' ? x.top : y; },
    supabase: { createClient: () => ({
      from: db.sb.from, rpc: db.sb.rpc, storage: { from: bucket => ({ ...db.sb.storage.from(bucket), createSignedUrl: async () => ({ data: { signedUrl: 'https://x.test/file' }, error: null }), createSignedUrls: async paths => ({ data: paths.map(path => ({ path, signedUrl: 'https://x.test/' + path })), error: null }) }) },
      functions: { invoke: async () => ({ data: null, error: null }) },
      auth: {
        getSession: async () => ({ data: { session: signedIn() }, error: null }), getUser: async () => ({ data: { user: signedIn()?.user || null }, error: null }),
        signInWithPassword: async ({ email }) => { const me = { id: 'parent-1', email }; local.set(KEY, JSON.stringify({ access_token: 'a', refresh_token: 'r', user: me })); return { data: { user: me, session: signedIn() }, error: null }; },
        signUp: async ({ email }) => ({ data: { user: { id: 'parent-1', email, identities: [{}] }, session: null }, error: null }),
        signOut: async () => { local.delete(KEY); return { error: null }; }, resetPasswordForEmail: async () => ({ data: {}, error: null }),
        updateUser: async () => ({ data: { user: signedIn()?.user }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), ...auth,
      },
    }) },
  });
  Object.defineProperty(ctx, 'scrollY', { get: () => s.scrollY });
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx; ctx.top = ctx;
  ctx.addEventListener = (type, fn) => { if (type === 'popstate') browser.onPopstate(fn); else (listeners[type] ||= []).push(fn); };
  ctx.removeEventListener = () => {};
  for (const script of scripts) {
    // The last script opens the app for somebody signed in, so what draws the sections is put in its place before that.
    if (script === scripts.at(-1)) Object.assign(ctx, sections(ctx));
    script.runInContext(ctx);
  }
  function sections() {
    const draw = (name, screen) => {
      const own = ctx[screen];
      return async (...args) => { s.drawn.push(name); if (real.includes(name)) return own(...args); page.body.querySelector('#screen').innerHTML = `<h3>${name}, for real</h3>`; };
    };
    return { toast: message => { s.toasts.push(message); }, reportError() {}, logUsageEvent() {},
      screenWeek: draw('week', 'screenWeek'), screenGrowth: draw('growth', 'screenGrowth'), screenScan: draw('scan', 'screenScan'),
      screenBodyInsights: draw('insights', 'screenBodyInsights'), screenJourney: draw('journey', 'screenJourney'), screenProfile: draw('profile', 'screenProfile') };
  }

  const $ = selector => page.body.querySelector(selector);
  Object.assign(s, {
    ctx, $, state: vm.runInContext('state', ctx), run: code => vm.runInContext(code, ctx), rest,
    // What somebody looking at the screen would read, and which side of the site they are on.
    says: () => { const shown = $('#landing').hidden ? $('#root') : $('#landing'); return shown.textContent.replace(/\s+/g, ' ').trim(); },
    isPublic: () => { assert.notEqual($('#landing').hidden, $('#root').hidden, 'one of the two is showing, and only one'); return $('#root').hidden; },
    hash: browser.hash, hashes: browser.hashes, over: browser.over, place: browser.at, steps: browser.steps,
    async choose(what, value) { const el = $(what); assert.ok(el, 'on the page: ' + what); el.change(value); await rest(); return el; },
    async tap(what) { const el = typeof what === 'string' ? $(what) : what; assert.ok(el, 'on the page: ' + what); el.click(); await rest(); return el; },
    type(selector, text) { const el = $(selector); assert.ok(el, 'on the page: ' + selector); el.write(text); return el; },
    async submit(selector) { const form = $(selector); assert.ok(form, 'on the page: ' + selector); await form.onsubmit({ preventDefault() {} }); await rest(); },
    key: name => { let stopped = false; for (const fn of [...keys]) { if (stopped) break; fn({ key: name, preventDefault() {}, stopImmediatePropagation() { stopped = true; } }); } },
    // The device's own buttons. False: there was nothing left to go to, which for Back means the app closes.
    async back() { const moved = browser.press(-1); await rest(); return moved; },
    async forward() { const moved = browser.press(1); await rest(); return moved; },
    // The same tab loaded again, by the person or by the page itself: the same entries, and what the tab had kept.
    async reload() { browser.reload(); return site({ ...options, user: signedIn()?.user || null }); },
    async go(section) { ctx.renderApp(section); await rest(); s.drawn.length = 0; },
  });
  await rest();
  return s;
}

// Signed in with a section open. `unanswered` does something and holds back what that asked the database for, all of it
// or one table's part. It returns what lets the answer through: the ordinary one, or none.
async function signedIn(section, answer = office, options = {}) {
  let held = null;
  const s = await site({ user: PAT, ...options, answer: call => {
    if (!held || (held.table && held.table !== call.table)) return answer(call);
    return held.waiting.then(works => (works ? answer(call) : noAnswer()));
  } });
  s.ctx.renderApp('profile'); await s.rest();
  if (section !== 'profile') { s.ctx.renderApp(section); await s.rest(); }
  s.unanswered = async (action, table) => {
    const mine = held = { ...gate(), table };
    await action(); await s.rest();
    held = null;
    return async (works = true) => { mine.open(works); await s.rest(); };
  };
  return s;
}
// How many sheets and photos are open, and what the page is: one that is drawn again is another element.
const open = s => s.page.body.children.filter(el => /\b(modal-bg|mv)\b/.test(el.className)).length;
const shown = s => s.$('#root').firstElementChild;

module.exports = { site, signedIn, open, shown, office, rest, gate, rows, PAT, SAM, REF, KEY, FILES };
