// The parent screens an audit on 2026-12-23 found offering a control that could not work, or saying something that
// was not true. Each group runs the real source in a vm context over a small stand-in for the page, the browser's
// history and the database. The family in here is made up.
//
//   js/screen-activity.js   A family viewer was offered Mark done and Mark cancelled, which the database refuses.
//                           And once the activity screen had been closed, the Back button could not get past it.
//   js/week-rail.js         On a Sunday "Next game" showed yesterday's date, and its calendar file had no length.
//   js/account.js           The export could be downloaded once, and the share sheet was called "your downloads".
//   js/screen-profile.js    Roles were printed the way the database stores them, "Link copied" was said when
//                           nothing had been copied, and Week's "Invite someone" opened Profile at the top.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { fakeSupabase } = require('./support/fake-supabase.cjs');
const { fakeHistory } = require('./support/stand-in-page.cjs');

const base = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(base, file), 'utf8').replace(/\r\n/g, '\n');

// The source of one top-level function or block, found by its header and balanced braces.
function extract(source, header) {
  const start = source.indexOf(header);
  assert.ok(start >= 0, 'missing: ' + header);
  for (let i = source.indexOf('{', start + header.length - 1), depth = 0; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error('unbalanced: ' + header);
}

// H and esc as js/core.js defines them.
const H = (strings, ...v) => strings.reduce((a, s, i) => a + s + (v[i] ?? ''), '');
const esc = s => (s ?? '').toString().replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plain = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
// Everything the screens start without waiting for has finished by the next turn of the event loop.
const settle = () => new Promise(setImmediate);

// A clock fixed at one instant, so "today" is a day the test chooses.
function clockAt(iso) {
  const RealDate = Date;
  return class FakeDate extends RealDate {
    constructor(...args) { return args.length ? new RealDate(...args) : new RealDate(iso); }
    static now() { return new RealDate(iso).getTime(); }
  };
}

// The app's own date helpers: js/dates.js whole, and the three week functions from js/program.js.
function loadDates(ctx) {
  vm.runInContext(read('js/dates.js'), ctx);
  const program = read('js/program.js');
  for (const header of ['function mondayOfThisWeek(){', 'function isoDay(d){', 'function dateForDayIndex(i){']) vm.runInContext(extract(program, header), ctx);
}

// A stand-in for the page. The named slots always exist (#screen, or the rail's cards). Anything else exists only
// while a slot's markup carries its id, and [data-x] finds one element for each such attribute in the markup. An
// element is thrown away when its slot is drawn again, as a real one is. Scrolling and focus are recorded in order.
function fakePage(slotIds) {
  const calls = [];
  const slots = {};
  const page = { calls, slots, sheetOpen: false };
  const element = id => ({
    id, onclick: null,
    focus(options) { calls.push(['focus', id, JSON.stringify(options)]); },
    scrollIntoView(options) { calls.push(['scrollIntoView', id, JSON.stringify(options)]); },
  });
  const all = selector => {
    const hit = /^\[data-([a-z-]+)\]$/.exec(selector);
    if (!hit) return [];
    const key = hit[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return Object.values(slots).flatMap(slot => (slot.made[selector] ||=
      [...slot.innerHTML.matchAll(new RegExp('data-' + hit[1] + '="([^"]*)"', 'g'))].map(m => ({ dataset: { [key]: plain(m[1]) }, onclick: null }))));
  };
  for (const id of slotIds) {
    let html = '';
    slots[id] = {
      ...element(id), made: {},
      get innerHTML() { return html; },
      set innerHTML(value) { html = String(value); slots[id].made = {}; },
      querySelectorAll: all,
    };
  }
  page.$ = selector => {
    const id = selector.startsWith('#') ? selector.slice(1) : null;
    if (!id) return null;
    if (slots[id]) return slots[id];
    const home = Object.values(slots).find(slot => slot.innerHTML.includes('id="' + id + '"'));
    return home ? (home.made[id] ||= element(id)) : null;
  };
  page.document = { querySelectorAll: all, querySelector: selector => (selector === '.modal-bg' && page.sheetOpen ? {} : null) };
  return page;
}

// A stand-in for sheet(), after the one in tests/invite-revoke.test.cjs. An element inside it exists only if the
// markup carries its id, markup written into one of those elements later is searched the same way, and a link
// knows the address and file name its markup gave it.
function fakeSheets() {
  const opened = [];
  const find = (markup, made, selector) => {
    const id = selector.startsWith('#') ? selector.slice(1) : null;
    if (!id || !markup.includes('id="' + id + '"')) return null;
    return (made[id] ||= element(id, markup));
  };
  const element = (id, markup) => {
    const made = {};
    const el = {
      id, innerHTML: '', onclick: null, listeners: [],
      addEventListener(type, fn) { el.listeners.push([type, fn]); },
      click() { for (const [type, fn] of el.listeners) if (type === 'click') fn({ target: el }); if (el.onclick) el.onclick({ target: el }); },
      querySelector: selector => find(el.innerHTML, made, selector),
    };
    const tag = new RegExp('<[a-z0-9]+[^>]*\\bid="' + id + '"[^>]*>').exec(markup);
    for (const name of ['href', 'download']) { const hit = tag && new RegExp('\\b' + name + '="([^"]*)"').exec(tag[0]); if (hit) el[name] = plain(hit[1]); }
    return el;
  };
  const sheet = html => {
    const made = {};
    const bg = { html, removed: 0, remove() { bg.removed++; }, querySelector: selector => find(html, made, selector) };
    opened.push(bg);
    return bg;
  };
  return { opened, sheet, last: () => opened[opened.length - 1] };
}

// ---------------------------------------------------------------------------------------------------------------
//  js/screen-activity.js
// ---------------------------------------------------------------------------------------------------------------
const DRILL = { title: 'Wall sits', dur: '5 min', why: 'Strong legs carry a tired player.', how: ['Back flat on the wall.', 'Hold.'] };
// A practice day, today, with everything the week screen can put in an activity's context (js/screen-week.js).
const PRACTICE_TODAY = { date: '2026-12-23', kind: 'practice', loggable: true, teamSession: true, cancelled: false, done: false,
  changeOptions: [{ to: 3 }], changedHere: true };
const WRITES = ['actDone', 'actCancel', 'actUncancel', 'actChange', 'actUndoChange'];

// The real activity screen over a browser history. The app's own rules run over it, read from their source: the function
// in js/shell.js that keeps the address and the line of renderApp() that calls it, Back in js/sheets.js, and the popstate
// handler in js/init.js. The rest of renderApp() is stood in for: it starts each render with an empty #screen, as the
// real one does, and only the activity screen draws into it.
function activityHarness({ canEdit = true, hash = '#week' } = {}) {
  const page = fakePage(['screen']);
  const browser = fakeHistory('/' + hash);
  const ui = { rendered: [], writes: [] };
  const ctx = vm.createContext({
    console, Date: clockAt('2026-12-23T12:00:00'), location: browser.location, history: browser.history,
    root: { hidden: false, querySelector: () => null }, setTimeout: (fn, ms) => { if (!ms) setImmediate(fn); return 0; },
    window: { addEventListener: (type, fn) => { if (type === 'popstate') browser.onPopstate(fn); } },
    state: { user: { id: 'me' }, active: { id: 'kid-1', first_name: 'Sam' }, canEdit, activity: null },
    $: page.$, H, esc, rendered: ui.rendered,
    coachCornerHTML: () => '', sourceHTML: () => '',
    markSessionDone: c => ui.writes.push(['done', c.date, c.title]),
    undoSessionDone: c => ui.writes.push(['undo', c.date]),
    markCancelled: (c, _button, on) => ui.writes.push(['cancelled', c.date, on]),
    openWeekChange: c => ui.writes.push(['change', c.date]),
    undoWeekChange: c => ui.writes.push(['undo change', c.date]),
  });
  loadDates(ctx);
  const shell = read('js/shell.js');
  const tabs = /const APP_TABS=\[[^\]]*\];/.exec(shell);
  assert.ok(tabs, 'js/shell.js declares APP_TABS in one statement');
  vm.runInContext(tabs[0], ctx);
  const address = /\n  const back = !fromPop && showAddress\(tab\);\n/.exec(shell);
  assert.ok(address, 'renderApp() in js/shell.js keeps the address in one statement');
  vm.runInContext(extract(shell, 'function showAddress(tab, instead){') + '\nasync function renderApp(tab, fromPop, opts){' + address[0]
    + "state.renderSeq=(state.renderSeq||0)+1; state.shownTab=tab;\n$('#screen').innerHTML='';\nrendered.push(tab);\nif(tab==='activity') await screenActivity();\n}", ctx);
  vm.runInContext(read('js/screen-activity.js'), ctx, { filename: 'screen-activity.js' });
  // With no sheet open that handler goes on to the section (tests/audit-back-button.test.cjs is about the rest).
  const sheets = read('js/sheets.js');
  vm.runInContext(sheets.slice(sheets.indexOf('const OVER=[];'), sheets.indexOf('// ---------- sheets / modals ----------')), ctx);
  vm.runInContext(extract(read('js/init.js'), "window.addEventListener('popstate',()=>{") + ');', ctx);
  const rest = async () => { for (let i = 0; i < 6; i++) await settle(); };
  return {
    ctx, page, ui, hashes: browser.hashes, at: browser.at,
    html: () => page.slots.screen.innerHTML,
    async open(day, act = DRILL) { ctx.openActivity(act, day); await rest(); },
    async tap(id) { const el = page.$(id); assert.ok(el, 'no ' + id + ' on the page'); el.onclick(); await rest(); },
    // The device's own buttons. False: there was no entry left to go to, which for Back means the app closes.
    async back() { const moved = browser.press(-1); await rest(); return moved; },
    async forward() { const moved = browser.press(1); await rest(); return moved; },
  };
}

test('a family viewer reads the activity and is offered nothing that writes', async () => {
  const h = activityHarness({ canEdit: false });
  await h.open(PRACTICE_TODAY);
  assert.match(h.html(), /Wall sits/);
  assert.match(h.html(), /Why it matters/);
  for (const id of WRITES) {
    assert.doesNotMatch(h.html(), new RegExp('id="' + id + '"'), id + ' is drawn for someone who cannot change anything');
    assert.equal(h.page.$('#' + id), null);
  }
  assert.doesNotMatch(h.html(), /Mark done|Mark cancelled/);
  assert.ok(h.page.$('#actBack'), 'the way back is still there');

  // A day whose team session was cancelled has a control of its own, and it writes too.
  const cancelled = activityHarness({ canEdit: false });
  await cancelled.open({ date: '2026-12-23', kind: 'workout', loggable: true, teamSession: false, cancelled: true });
  for (const id of WRITES) assert.equal(cancelled.page.$('#' + id), null, id);
  assert.doesNotMatch(cancelled.html(), /Put the team session back/);
});

test('someone who can edit still gets every control, and each one reaches its handler', async () => {
  const h = activityHarness({ canEdit: true });
  await h.open(PRACTICE_TODAY);
  for (const id of ['actDone', 'actCancel', 'actChange', 'actUndoChange']) await h.tap('#' + id);
  assert.deepEqual(h.ui.writes, [['done', '2026-12-23', 'Wall sits'], ['cancelled', '2026-12-23', true], ['change', '2026-12-23'], ['undo change', '2026-12-23']]);

  const cancelled = activityHarness({ canEdit: true });
  await cancelled.open({ date: '2026-12-23', kind: 'workout', loggable: true, teamSession: false, cancelled: true });
  await cancelled.tap('#actUncancel');
  assert.deepEqual(cancelled.ui.writes, [['cancelled', '2026-12-23', false]]);

  // The rule that was already there is unchanged: a day that has not come yet cannot be marked done.
  const tomorrow = activityHarness({ canEdit: true });
  await tomorrow.open({ ...PRACTICE_TODAY, date: '2026-12-24' });
  assert.equal(tomorrow.page.$('#actDone'), null);
  assert.ok(tomorrow.page.$('#actCancel'));
});

test('the ← control goes back to the section the activity was opened from, as the device\'s own Back does', async () => {
  const h = activityHarness();
  assert.ok(vm.runInContext("APP_TABS.includes('activity') && APP_TABS.includes('week')", h.ctx));
  await h.open(PRACTICE_TODAY);
  assert.deepEqual(h.hashes(), ['#week', '#activity']);
  await h.tap('#actBack');
  assert.equal(h.ctx.state.activity, null);
  // The week used to be added again after the activity. Each activity looked at then left two presses of Back that did
  // nothing: one onto the closed activity, which became a second week, and one onto the week that had been there all along.
  assert.deepEqual([h.hashes(), h.at()], [['#week', '#activity'], 0], 'a step back, and nothing added');
  assert.deepEqual(h.ui.rendered, ['activity', 'week'], 'drawn once');
  assert.equal(await h.back(), false, 'so the next press leaves the app, as it would have before the activity was opened');

  // Forward goes onto the entry of the activity that was closed. It has nothing to show, so the app goes straight back.
  assert.equal(await h.forward(), true);
  assert.deepEqual([h.hashes(), h.at()], [['#week', '#activity'], 0]);
  assert.equal(h.ui.rendered.at(-1), 'week');
  assert.doesNotMatch(h.html(), /Wall sits/);
  assert.equal(await h.back(), false);
});

test('the device\'s Back out of an activity shows the week, and Forward the activity again', async () => {
  const h = activityHarness();
  await h.open(PRACTICE_TODAY);
  assert.equal(await h.back(), true);
  assert.deepEqual([h.hashes(), h.at(), h.ui.rendered], [['#week', '#activity'], 0, ['activity', 'week']]);
  assert.equal(await h.forward(), true);
  assert.match(h.html(), /Wall sits/);
  await h.tap('#actBack');
  assert.deepEqual([h.hashes(), h.at()], [['#week', '#activity'], 0]);

  // Five activities one after another leave one press, not eleven.
  for (let i = 0; i < 5; i++) { await h.open(PRACTICE_TODAY); await h.tap('#actBack'); }
  assert.equal(await h.back(), false);
});

test('if the address cannot be rewritten, the week is still drawn and nothing is pushed', async () => {
  const h = activityHarness({ hash: '#activity' });
  // A browser can refuse to rewrite an entry (Safari does when history is called too often). Whatever happens to
  // that call, the second argument to renderApp() means no fresh entry is pushed over the one the app opened on.
  h.ctx.history.replaceState = () => { throw new Error('SecurityError'); };
  vm.runInContext("renderApp('activity')", h.ctx);
  await settle(); await settle();
  assert.deepEqual([h.hashes(), h.at(), h.ui.rendered], [['#activity'], 0, ['activity', 'week']]);
});

test('a reload on #activity opens the week in the same history entry', async () => {
  const h = activityHarness({ hash: '#activity' });
  // What afterLogin() does with the address it finds (js/auth.js). A new page has no activity in memory.
  vm.runInContext("renderApp(APP_TABS.includes((location.hash||'').slice(1)) ? (location.hash||'').slice(1) : 'week')", h.ctx);
  await settle();
  assert.deepEqual(h.hashes(), ['#week'], 'the address is corrected in place; nothing is pushed on top of it');
  assert.deepEqual(h.ui.rendered, ['activity', 'week']);
  assert.equal(await h.back(), false, 'Back leaves the app; it cannot return to an empty activity');

  // Opened from a section, the browser still knows which after the reload, and the app goes back to it.
  const opened = activityHarness({ hash: '#journey' });
  await opened.open(PRACTICE_TODAY);
  opened.ctx.state.activity = null; opened.ui.rendered.length = 0;
  vm.runInContext("ACT_RETURN='week'; renderApp('activity')", opened.ctx);
  for (let i = 0; i < 6; i++) await settle();
  assert.deepEqual([opened.hashes(), opened.at(), opened.ui.rendered], [['#journey', '#activity'], 0, ['activity', 'journey']]);
});

test('a closed activity leads to the section it was opened from, whichever that was', async () => {
  const h = activityHarness({ hash: '#journey' });
  await h.open(PRACTICE_TODAY);
  await h.tap('#actBack');
  assert.deepEqual([h.hashes(), h.at(), h.ui.rendered.at(-1)], [['#journey', '#activity'], 0, 'journey']);
  await h.forward();
  assert.deepEqual([h.hashes(), h.at(), h.ui.rendered.at(-1)], [['#journey', '#activity'], 0, 'journey']);
});

// ---------------------------------------------------------------------------------------------------------------
//  js/week-rail.js
// ---------------------------------------------------------------------------------------------------------------
const week = game => Array.from({ length: 7 }, (_, i) => (i === game ? { t: 'game', title: 'vs Tigers' } : { t: i === 6 ? 'rest' : 'train', title: 'Training' }));
const longDay = iso => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

// The real rail over a household of four: an owner (the person looking), a co-parent, a family viewer and a coach.
function railHarness({ today, canEdit = true }) {
  const page = fakePage(['weekRail', 'railGoal', 'railGame', 'railWho']);
  const ui = { saved: [], renders: [] };
  const ctx = vm.createContext({
    console, Date: clockAt(today), Blob,
    state: { user: { id: 'me' }, active: { id: 'kid-1', first_name: 'Sam' }, canEdit },
    sb: fakeSupabase({
      athletes: [{ id: 'kid-1', family_id: 'family-1' }],
      family_members: [{ family_id: 'family-1', guardian_id: 'me', role: 'owner' }, { family_id: 'family-1', guardian_id: 'g2', role: 'co_parent' }],
      athlete_access: [{ athlete_id: 'kid-1', guardian_id: 'g3', role: 'family_view', revoked_at: null },
        { athlete_id: 'kid-1', guardian_id: 'g4', role: 'coach', revoked_at: null }],
      guardians: [{ id: 'me', display_name: 'Ana' }, { id: 'g2', display_name: 'Ben' }, { id: 'g3', display_name: 'Cy' }, { id: 'g4', display_name: 'Dee' }],
    }),
    $: page.$, H, esc,
    renderApp: tab => ui.renders.push(tab),
    saveFile: (blob, name) => { ui.saved.push({ blob, name }); return true; },
  });
  loadDates(ctx);
  vm.runInContext(extract(read('js/screen-profile.js'), 'function accessRoleLabel(r){'), ctx);
  vm.runInContext(read('js/week-rail.js'), ctx, { filename: 'week-rail.js' });
  // Today's place in the Monday-first week, worked out the way js/screen-week.js does before it calls the rail.
  const todayIdx = vm.runInContext('(new Date().getDay()+6)%7', ctx);
  return {
    ctx, page, ui, todayIdx,
    fill: days => ctx.fillWeekRail(ctx.state.active, [], days, todayIdx),
    game: () => page.slots.railGame.innerHTML,
    // "Add to calendar": the file it hands over, as text.
    async calendar() { page.$('#railIcs').onclick(); const file = ui.saved.at(-1); return { name: file.name, lines: (await file.blob.text()).split('\r\n') }; },
  };
}

test('on a Sunday, a Saturday game under "Next game" is next Saturday, not yesterday', async () => {
  assert.equal(new Date(2026, 11, 27).getDay(), 0, '2026-12-27 is a Sunday');
  assert.equal(new Date(2027, 0, 2).getDay(), 6, '2027-01-02 is the Saturday after it');
  const h = railHarness({ today: '2026-12-27T12:00:00' });
  assert.equal(h.todayIdx, 6);
  // What the rail used to print: Saturday's place in the week, dated inside this week. That is yesterday.
  assert.equal(h.ctx.dateForDayIndex(5), '2026-12-26');
  assert.ok(h.ctx.dateForDayIndex(5) < h.ctx.todayISO());

  await h.fill(week(5));
  assert.ok(h.game().includes('<h4>' + esc(longDay('2027-01-02')) + '</h4>'), h.game());
  assert.ok(!h.game().includes(esc(longDay('2026-12-26'))), 'yesterday is not the next game');
  const file = await h.calendar();
  assert.equal(file.name, 'Sam-2027-01-02.ics');
  assert.ok(file.lines.includes('DTSTART;VALUE=DATE:20270102'), 'the calendar event is on the coming Saturday');
});

test('whatever day it is, the next game is today or within the six days after it', async () => {
  for (let day = 21; day <= 27; day++) {                       // Monday 21 to Sunday 27 December 2026
    for (let game = 0; game < 7; game++) {
      const h = railHarness({ today: '2026-12-' + day + 'T12:00:00' });
      await h.fill(week(game));
      const offered = (await h.calendar()).name.slice('Sam-'.length, -'.ics'.length);
      const gap = Math.round((new Date(offered + 'T00:00:00') - new Date(2026, 11, day)) / 86400000);
      assert.ok(gap >= 0 && gap <= 6, 'on 2026-12-' + day + ' a game on day ' + game + ' was dated ' + offered);
      assert.equal((new Date(offered + 'T00:00:00').getDay() + 6) % 7, game, offered + ' falls on the game\'s weekday');
      assert.ok(h.game().includes('<h4>' + esc(longDay(offered)) + '</h4>'), 'the card and the calendar file agree');
    }
  }
  // Two of those, spelled out: a game later this week keeps this week's date, and so does a game today.
  const wednesday = railHarness({ today: '2026-12-23T12:00:00' });
  await wednesday.fill(week(5));
  assert.equal((await wednesday.calendar()).name, 'Sam-2026-12-26.ics');
  await wednesday.fill(week(2));
  assert.equal((await wednesday.calendar()).name, 'Sam-2026-12-23.ics');
});

test('a week with no game says so and offers no calendar file', async () => {
  const h = railHarness({ today: '2026-12-27T12:00:00' });
  await h.fill(week(-1));
  assert.equal(h.game(), 'Nothing on the calendar this week.');
  assert.equal(h.page.$('#railIcs'), null);
});

test('the calendar file is an all-day event that ends on the day after it starts', async () => {
  const h = railHarness({ today: '2026-12-23T12:00:00' });
  // Ordinary days, the ends of a month and a year, a leap day, and the days the clocks change in the US and in Europe.
  const cases = [['2026-12-26', '20261227'], ['2026-12-31', '20270101'], ['2027-02-28', '20270301'], ['2028-02-28', '20280229'],
    ['2026-03-08', '20260309'], ['2026-11-01', '20261102'], ['2026-03-29', '20260330'], ['2026-10-25', '20261026']];
  for (const [day, dayAfter] of cases) {
    h.ctx.downloadGameIcs({ id: 'kid-1', first_name: 'Sam' }, { title: 'vs Tigers' }, day);
    const file = h.ui.saved.at(-1);
    const lines = (await file.blob.text()).split('\r\n');
    assert.equal(file.name, 'Sam-' + day + '.ics');
    assert.ok(lines.includes('DTSTART;VALUE=DATE:' + day.replace(/-/g, '')), day);
    // DTEND is the first day the event is NOT on. Equal to DTSTART, as it was, is an event with no length.
    assert.ok(lines.includes('DTEND;VALUE=DATE:' + dayAfter), day + ' should end ' + dayAfter + ': ' + lines.find(line => line.startsWith('DTEND')));
    assert.equal(lines.filter(line => /^DT(START|END);/.test(line)).length, 2);
  }
});

test('the rail names a connected coach in words, and its Invite button asks Profile for the invite section', async () => {
  const h = railHarness({ today: '2026-12-23T12:00:00' });
  await h.fill(week(5));
  const who = h.page.slots.railWho.innerHTML;
  assert.match(who, /<b>Ana \(you\)<\/b>\s*<span>Owner · full control<\/span>/);
  assert.match(who, /<b>Ben<\/b>\s*<span>Co-parent · can edit<\/span>/);
  assert.match(who, /<b>Cy<\/b>\s*<span>Family view · can look<\/span>/);
  assert.match(who, /<b>Dee<\/b>\s*<span>Coach<\/span>/);
  assert.doesNotMatch(who, /<span>coach<\/span>|co_parent|family_view/, 'no database value reaches the rail');

  h.page.$('#railInvite').onclick();
  assert.equal(h.ctx.state.profileFocus, 'invite');
  assert.deepEqual(h.ui.renders, ['profile']);

  // A family viewer cannot invite anyone, so there is no button to ask with.
  const viewer = railHarness({ today: '2026-12-23T12:00:00', canEdit: false });
  await viewer.fill(week(5));
  assert.equal(viewer.page.$('#railInvite'), null);
});

// ---------------------------------------------------------------------------------------------------------------
//  js/account.js
// ---------------------------------------------------------------------------------------------------------------
// The real export sheet. URL hands out addresses and remembers which are still good; timers wait until they are run.
function exportHarness({ native = false } = {}) {
  const ui = { toasts: [], errors: [], timers: [] };
  const urls = { made: [], revoked: [], live: new Map() };
  const sheets = fakeSheets();
  const globals = {
    sheet: sheets.sheet, H, esc, Blob,
    URL: {
      createObjectURL(blob) { const url = 'blob:export-' + (urls.made.length + 1); urls.made.push(url); urls.live.set(url, blob); return url; },
      revokeObjectURL(url) { urls.revoked.push(url); urls.live.delete(url); },
    },
    state: { user: { email: 'parent@example.test' }, athletes: [{ id: 'kid-1' }] },
    sb: fakeSupabase({ athletes: [{ id: 'kid-1', first_name: 'Sam' }], games: [{ athlete_id: 'kid-1', opponent: 'Tigers' }] }),
    isoDay: () => '2026-12-23', adultTrainingExport: undefined, isNativeApp: () => native,
    toast: message => ui.toasts.push(message), reportError: error => ui.errors.push(error), console: { error: error => ui.errors.push(error) },
    setTimeout: (fn, ms) => { ui.timers.push({ fn, ms }); },
  };
  const openExportEverything = new Function(...Object.keys(globals),
    extract(read('js/account.js'), 'async function openExportEverything(){') + '\nreturn openExportEverything;')(...Object.values(globals));
  return {
    ui, urls, sheets, open: openExportEverything,
    link: () => sheets.last().querySelector('#exStatus').querySelector('#exDl'),
    // One tap on "Download the file", and whatever it set a timer for.
    tap() { this.link().click(); for (const timer of ui.timers.splice(0)) timer.fn(); },
  };
}

test('the export can be downloaded more than once: its file lasts until the sheet closes', async () => {
  const h = exportHarness();
  await h.open();
  assert.deepEqual(h.ui.errors, []);
  const link = h.link();
  assert.ok(link, 'the sheet offers the download');
  assert.equal(h.urls.made.length, 1);
  assert.equal(link.href, h.urls.made[0]);
  assert.equal(link.download, 'parent-playbook-export-2026-12-23.json');

  h.tap();
  assert.deepEqual(h.urls.revoked, [], 'the first tap used to throw the file away 600ms later, with the button still on screen');
  h.tap();
  assert.deepEqual(h.urls.revoked, []);
  assert.ok(h.urls.live.has(link.href), 'a second tap still has a file behind it');
  const data = JSON.parse(await h.urls.live.get(link.href).text());
  assert.equal(data.athletes[0].first_name, 'Sam');
  assert.equal(data.games[0].opponent, 'Tigers');
  assert.deepEqual(h.ui.toasts, ['Saved to your downloads', 'Saved to your downloads']);

  h.sheets.last().remove();
  assert.deepEqual(h.urls.revoked, [link.href], 'closing the sheet releases the file');
  assert.equal(h.sheets.last().removed, 1, 'and the sheet still closes the way it did');
});

test('in the iOS and Android apps the tap opens the share sheet, so nothing claims a download', async () => {
  const h = exportHarness({ native: true });
  await h.open();
  h.tap();
  assert.deepEqual(h.ui.toasts, [], 'the share sheet can be closed without keeping the file');
  assert.deepEqual(h.ui.timers, []);
  assert.deepEqual(h.urls.revoked, [], 'js/native.js reads this address to build the file it shares');
  h.sheets.last().remove();
  assert.equal(h.urls.revoked.length, 1);
});

// ---------------------------------------------------------------------------------------------------------------
//  js/screen-profile.js
// ---------------------------------------------------------------------------------------------------------------
// Midday on a local calendar day, as the database would send it, so the day is the same wherever this runs.
const noon = (year, month, day) => new Date(year, month, day, 12).toISOString();
const readable = (year, month, day) => new Date(year, month, day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const ACCESS = [{ id: 'acc-1', guardian_id: 'g2', role: 'co_parent' }, { id: 'acc-2', guardian_id: 'g3', role: 'family_view' },
  { id: 'acc-3', guardian_id: 'g4', role: 'coach' }];
const INVITES = [{ id: 'inv-1', role: 'family_view', token: 'tok-1', expires_at: noon(2027, 0, 3) },
  { id: 'inv-2', scope: 'family', role: 'co_parent', token: 'tok-2', expires_at: noon(2027, 0, 10) }];

// The real Profile screen. `clipboard` is what the browser offers for copying; leave it out for a device with none.
function profileHarness({ role = 'owner', canEdit = true, access = [], invites = [], clipboard = null } = {}) {
  const page = fakePage(['screen']);
  const sheets = fakeSheets();
  const ui = { toasts: [], timers: [] };
  const db = fakeSupabase({
    athlete_sports: [], sessions: [],
    athlete_access: access.map(row => ({ athlete_id: 'kid-1', ...row })),
    athlete_invites: invites.map(row => ({ athlete_id: 'kid-1', scope: 'athlete', ...row })),
    family_members: [{ family_id: 'family-1', guardian_id: 'me', role: 'owner' }],
  });
  const noop = () => {};
  const ctx = vm.createContext({
    console, Date: clockAt('2026-12-23T12:00:00'),
    state: { user: { id: 'me' }, active: { id: 'kid-1', first_name: 'Sam', family_id: 'family-1', birthdate: '2015-05-12' },
      athletes: [], ref: { sports: [] }, role, canEdit },
    // The shared stand-in has no lte(). Profile uses it only to count this week's sessions, which are left empty here.
    sb: { from: table => { const query = db.from(table); query.lte = () => query; return query; } },
    $: page.$, document: page.document, H, esc,
    location: { origin: 'https://app.example', pathname: '/' },
    navigator: clipboard ? { clipboard } : {},
    sheet: sheets.sheet, toast: message => ui.toasts.push(message),
    setTimeout: (fn, ms) => { ui.timers.push({ fn, ms }); },
    logUsageEvent: noop, ageFrom: () => 11, setAppBg: noop, topBar: () => '', playbookPath: () => '', bindTop: noop, bindPlaybookPath: noop,
    openEditAthlete: noop, openInvite: noop, startAddChild: noop, renderApp: noop, confirmRevokeInvite: noop, confirmRemoveAthleteAccess: noop,
  });
  loadDates(ctx);
  vm.runInContext(extract(read('js/dates.js'), 'function fmtDate(d){'), ctx);
  vm.runInContext(read('js/screen-profile.js'), ctx, { filename: 'screen-profile.js' });
  return {
    ctx, page, sheets, ui,
    html: () => page.slots.screen.innerHTML,
    copy: () => page.document.querySelectorAll('[data-copy]')[0].onclick(),
    runTimers() { for (const timer of ui.timers.splice(0)) timer.fn(); },
  };
}

test('a role has words for every value the database can hold', () => {
  const ctx = vm.createContext({});
  vm.runInContext(extract(read('js/screen-profile.js'), 'function accessRoleLabel(r){'), ctx);
  // access_role is owner, co_parent, family_view and coach; an invitation can carry the last three.
  assert.equal(ctx.accessRoleLabel('owner'), 'Owner');
  assert.equal(ctx.accessRoleLabel('co_parent'), 'Co-parent');
  assert.equal(ctx.accessRoleLabel('family_view'), 'Family view');
  assert.equal(ctx.accessRoleLabel('coach'), 'Coach');
  // One nobody has taught it yet is still not shown the way it is stored.
  assert.equal(ctx.accessRoleLabel('team_manager'), 'Team manager');
  assert.equal(ctx.accessRoleLabel(null), 'Shared');
  for (const role of ['owner', 'co_parent', 'family_view', 'coach', 'team_manager', undefined]) assert.doesNotMatch(ctx.accessRoleLabel(role), /_|undefined|null/);
});

test('Profile names roles in words and dates a pending invitation readably', async () => {
  const h = profileHarness({ role: 'co_parent', access: [{ id: 'acc-0', guardian_id: 'me', role: 'co_parent' }, ...ACCESS], invites: INVITES });
  await h.ctx.screenProfile();
  const html = h.html();
  assert.match(html, /<b>You<\/b><span>Co-parent access<\/span>/, 'it used to say "co_parent access"');
  assert.match(html, /<b>Shared guardian<\/b><span>Co-parent · can edit<\/span>/);
  assert.match(html, /<b>Shared guardian<\/b><span>Family view · can view<\/span>/);
  assert.match(html, /<b>Connected coach<\/b><span>Coach · can view<\/span>/);
  assert.ok(html.includes('<b>Invite pending</b><span>Family view · expires ' + esc(readable(2027, 0, 3)) + '</span>'), html);
  assert.ok(html.includes('<b>Family invite pending</b><span>Co-parent · expires ' + esc(readable(2027, 0, 10)) + '</span>'), html);
  assert.doesNotMatch(html, /co_parent|family_view/, 'no database value reaches the page');
  assert.doesNotMatch(html, /expires \d+\/\d+\/\d+/, 'it used to say "expires 1/3/2027"');
  assert.notEqual(readable(2027, 0, 3), new Date(2027, 0, 3).toLocaleDateString(), 'the date is the written-out form, not the numeric one');
  assert.equal(h.ctx.fmtDate('2027-01-03'), readable(2027, 0, 3), 'and it is the form the rest of the app uses for a date');

  const owner = profileHarness({ access: ACCESS });
  await owner.ctx.screenProfile();
  assert.match(owner.html(), /<b>You<\/b><span>Owner · full control<\/span>/);

  const viewer = profileHarness({ role: 'family_view', canEdit: false, access: ACCESS, invites: INVITES });
  await viewer.ctx.screenProfile();
  assert.match(viewer.html(), /<b>You<\/b><span>Family view access<\/span>/);
  assert.doesNotMatch(viewer.html(), /co_parent|family_view|data-revoke-invite|data-revoke-access|id="profileInvite"/);
});

test('pending invitations can be told apart by whoever can end one, and by nobody else', async () => {
  // Found on 2026-12-24: every row said "Family invite pending, Family view, expires Jan 7", and one was to be revoked.
  const invites = [
    { id: 'inv-1', scope: 'family', role: 'family_view', token: 't1', expires_at: noon(2027, 0, 3), invited_email: 'grandma@example.test', sent_via: 'email' },
    { id: 'inv-2', scope: 'family', role: 'family_view', token: 't2', expires_at: noon(2027, 0, 3), invited_phone: '+12015550134', sent_via: 'text' },
    { id: 'inv-3', scope: 'family', role: 'co_parent', token: 't3', expires_at: noon(2027, 0, 3), sent_via: 'link' },
    { id: 'inv-4', scope: 'family', role: 'family_view', token: 't4', expires_at: noon(2027, 0, 3), invited_phone: '+442079460000' }];
  const until = ' · expires ' + esc(readable(2027, 0, 3)) + '</span>', went = ['grandma@example.test', '(201) 555-0134', 'shared as a link', '+442079460000'];
  const editor = profileHarness({ invites, access: ACCESS });
  await editor.ctx.screenProfile();
  went.forEach((where, i) => assert.ok(editor.html().includes((i === 2 ? 'Co-parent · ' : 'Family view · ') + where + until), where));
  // A screen reader hears a list of buttons. "Revoke, Revoke, Revoke" said nothing about which.
  const names = [...editor.html().matchAll(/data-(copy|revoke-invite|revoke-access)="[^"]*" aria-label="([^"]+)">([^<]+)</g)].map(m => { assert.ok(m[2].startsWith(m[3]), m[2]); return m[2]; });
  assert.equal(names.length, invites.length * 2 + ACCESS.length);
  assert.equal(new Set(names).size, names.length, names.join(' / '));

  const viewer = profileHarness({ role: 'family_view', canEdit: false, invites });
  await viewer.ctx.screenProfile();
  for (const where of went) assert.ok(!viewer.html().includes(where), 'a phone number or an address is not for everybody in the family: ' + where);
});

test('"Link copied" is said only when the link was copied', async () => {
  const written = [];
  const h = profileHarness({ invites: INVITES, clipboard: { writeText: async text => { written.push(text); } } });
  await h.ctx.screenProfile();
  await h.copy();
  assert.deepEqual(written, ['https://app.example/?invite=tok-1']);
  assert.deepEqual(h.ui.toasts, ['Link copied']);
  assert.equal(h.sheets.opened.length, 0);
});

// Copy pressed where the link cannot be put on the clipboard. Called from two tests written out one by one, not
// from a loop: tests/deck-evidence.test.cjs counts the `test(` lines to check the suite size the deck cites, and a
// test made in a loop is run but not counted.
async function linkNotCopied(clipboard) {
  const h = profileHarness({ invites: INVITES, clipboard });
  await h.ctx.screenProfile();
  assert.doesNotMatch(h.html(), />[^<]*invite=tok-1/, 'the row itself never shows the link, only a Copy button');
  await h.copy();
  assert.deepEqual(h.ui.toasts, [], 'it used to say "Link copied" here');
  const bg = h.sheets.last();
  assert.ok(bg, 'a sheet opens with the link');
  assert.match(bg.html, /Could not copy automatically\. Select the link below to copy it\./);
  assert.match(bg.html, /<div class="linkbox"><span style="flex:1">https:\/\/app\.example\/\?invite=tok-1<\/span><\/div>/);
  assert.doesNotMatch(bg.html, /—/, 'plain words, no em dash');
  bg.querySelector('#copyClose').click();
  assert.equal(bg.removed, 1);
}

test('a device with no clipboard is told the link was not copied, and is shown it to copy by hand', async () => {
  await linkNotCopied(null);
});

test('a browser that refuses the copy is told the link was not copied, and is shown it to copy by hand', async () => {
  await linkNotCopied({ writeText: async () => { throw new Error('NotAllowedError'); } });
});

test('Week\'s "Invite someone" lands on the invite section of Profile, with focus on its title', async () => {
  const h = profileHarness({ access: ACCESS });
  h.ctx.state.profileFocus = 'invite';
  await h.ctx.screenProfile();
  assert.match(h.html(), /<div class="sec-title" id="profileAccess" tabindex="-1"[^>]*>Who can see Sam<\/div>/);
  assert.equal(h.ctx.state.profileFocus, null, 'the request is used once');
  // Straight there: no "smooth" behaviour is asked for, so nothing glides for someone who wants less motion.
  assert.deepEqual(h.page.calls, [['scrollIntoView', 'profileAccess', '{"block":"start"}']]);

  // renderApp() puts focus on the main region as soon as the screen function returns (js/shell.js). The title takes
  // it after that, without scrolling again.
  h.page.slots.screen.focus({ preventScroll: true });
  h.runTimers();
  assert.deepEqual(h.page.calls.slice(1), [['focus', 'screen', '{"preventScroll":true}'], ['focus', 'profileAccess', '{"preventScroll":true}']]);

  // Drawing Profile again, after a save say, does not jump back to the section.
  h.page.calls.length = 0;
  await h.ctx.screenProfile();
  h.runTimers();
  assert.deepEqual(h.page.calls, []);
});

test('Profile opened any other way stays at the top, and a sheet that opened meanwhile keeps the focus', async () => {
  const h = profileHarness({ access: ACCESS });
  await h.ctx.screenProfile();
  h.runTimers();
  assert.deepEqual(h.page.calls, []);
  assert.deepEqual(h.ui.timers, []);

  const covered = profileHarness({ access: ACCESS });
  covered.ctx.state.profileFocus = 'invite';
  await covered.ctx.screenProfile();
  covered.page.sheetOpen = true;
  covered.runTimers();
  assert.deepEqual(covered.page.calls, [['scrollIntoView', 'profileAccess', '{"block":"start"}']]);
});
