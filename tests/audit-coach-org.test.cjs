// The coach, roster, camps and story findings of the 23 December audit, held by tests.
//
// Every one of these was something a person on the screen could hit: three organization buttons that ended in
// "summary is not defined", a coach whose hand-entered stats dropped off the page after a few body scans, a failed
// request shown as "No measurements recorded yet.", a camp submission that never reached the review queue. Each test
// runs the real source file in a vm context against a small stand-in for the Supabase client and for the few DOM
// operations the screen uses. Nothing here opens a browser, so layout, focus and scrolling on a real device are not
// what these prove. The tests that read source rather than run it say so in their names.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { site, signedIn, gate, rows, PAT, SAM } = require('./support/stand-in-site.cjs');
const { El } = require('./support/stand-in-page.cjs');

const base = path.resolve(__dirname, '..');
// Windows line endings are folded away, so a pattern matched against source means the same on any checkout.
const read = file => fs.readFileSync(path.join(base, file), 'utf8').replace(/\r\n/g, '\n');
const H = (strings, ...values) => strings.reduce((out, part, i) => out + part + (values[i] ?? ''), '');
const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Lets everything already queued finish: a handler that starts a reload does not hand back its promise.
const flush = () => new Promise(resolve => setImmediate(resolve));
const count = (text, pattern) => (text.match(pattern) || []).length;

// The source of one top-level function, found by its header and balanced braces.
function extract(source, header) {
  const start = source.indexOf(header);
  assert.ok(start >= 0, 'missing: ' + header);
  for (let i = source.indexOf('{', start + header.length - 1), depth = 0; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error('unbalanced: ' + header);
}

// A stand-in for the supabase-js query builder. It filters, sorts by every order() in turn and cuts with limit() or
// range() the way PostgREST does, and like PostgREST it never returns more than maxRows rows for one request and says
// nothing when it stops there (1000 is the hosted default). An update lists the rows it changed only when .select()
// follows it. `answer` sees each request first and may reply in its place, which is how a test fails one read or
// stands in for row-level security. Every request is kept in `log`. `functions` holds the database functions that
// exist: each is given (args, tables) and returns the rows the query then filters and pages. Calling any other one gets
// the answer PostgREST gives for a function whose migration has not been applied.
function fakeDb(tables = {}, answer = () => null, maxRows = 1000, functions = {}) {
  const log = [];
  const from = (table, rpc = null) => {
    const call = { table, op: 'select', filters: [], orders: [], limit: null, range: null, values: null, returning: false, columns: null, ...rpc };
    const tests = [];
    const keep = (kind, column, value, passes) => { call.filters.push([kind, column, value]); tests.push(passes); return query; };
    const run = async () => {
      log.push(call);
      const canned = answer(call);
      if (canned) return canned;
      if (rpc && !functions[rpc.name]) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + rpc.name + ' in the schema cache' } };
      const hit = (rpc ? functions[rpc.name](rpc.args, tables) : tables[table] ||= []).filter(row => tests.every(passes => passes(row)));
      if (call.op === 'insert') { tables[table].push(...[].concat(call.values)); return { data: null, error: null }; }
      if (call.op === 'upsert') return { data: null, error: null };
      if (call.op === 'update') {
        for (const row of hit) Object.assign(row, call.values);
        return { data: call.returning ? hit.map(row => ({ id: row.id })) : null, error: null };
      }
      let rows = hit.slice().sort((a, b) => {
        for (const [column, ascending] of call.orders) if (a[column] !== b[column]) return (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1);
        return 0;
      });
      if (call.range) rows = rows.slice(call.range[0], call.range[1] + 1);
      if (call.limit != null) rows = rows.slice(0, call.limit);
      return { data: rows.slice(0, maxRows), error: null };
    };
    const query = {
      select(columns) { call.columns = columns; if (call.op !== 'select') call.returning = true; return query; },
      insert(values) { call.op = 'insert'; call.values = values; return query; },
      update(values) { call.op = 'update'; call.values = values; return query; },
      upsert(values) { call.op = 'upsert'; call.values = values; return query; },
      eq: (column, value) => keep('eq', column, value, row => row[column] === value),
      neq: (column, value) => keep('neq', column, value, row => row[column] !== value),
      in: (column, values) => keep('in', column, values, row => values.includes(row[column])),
      is: (column, value) => keep('is', column, value, row => (row[column] ?? null) === value),
      order(column, options = {}) { call.orders.push([column, options.ascending !== false]); return query; },
      limit(n) { call.limit = n; return query; },
      range(first, last) { call.range = [first, last]; return query; },
      maybeSingle: () => run().then(result => ({ ...result, data: result.data ? result.data[0] ?? null : null })),
      then: (resolve, reject) => run().then(resolve, reject),
    };
    return query;
  };
  return { from, rpc: (name, args) => from('rpc ' + name, { op: 'rpc', name, args }), log, tables };
}

// A stand-in for an element. Its markup is a string. A lookup by selector hands back one remembered element per
// selector, and querySelectorAll('[data-x]') gives one element for each data-x in the markup as it stands, the same
// ones until the markup is written again, so a test can reach the handler the screen put on a button. Writing the
// markup replaces what was inside, as it does in a browser: firstElementChild is a new node after every write, and
// `writes` counts them.
function element(html = '') {
  const remembered = new Map();
  let found = {}, first = null;
  const node = {
    value: '', textContent: '', type: '', disabled: false, hidden: false, checked: false, scrollTop: 0, onclick: null,
    style: {}, dataset: {}, className: '', classList: { add() {}, remove() {}, toggle() {} },
    writes: 0, removed: false, isConnected: true,
    get innerHTML() { return html; },
    set innerHTML(value) { html = String(value); node.writes++; found = {}; first = { markup: html }; },
    get firstElementChild() { return first; },
    querySelector(selector) { if (!remembered.has(selector)) remembered.set(selector, element()); return remembered.get(selector); },
    querySelectorAll(selector) {
      const attribute = /^\[(data-[a-z-]+)\]$/.exec(selector);
      if (!attribute) return [];
      const name = attribute[1], key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      return found[selector] ||= [...html.matchAll(new RegExp('\\b' + name + '(?![\\w-])(?:="([^"]*)")?', 'g'))].map(match => {
        const child = element();
        child.dataset[key] = match[1] ?? '';
        child.getAttribute = () => match[1] ?? '';
        return child;
      });
    },
    getAttribute() { return null; }, setAttribute() {}, removeAttribute() {},
    insertAdjacentHTML(_where, more) { html += more; },
    remove() { node.removed = true; node.isConnected = false; },
  };
  return node;
}
// $ over a page of remembered elements. With `within`, an element exists only if that markup carries its id.
function finder(within) {
  const page = new Map();
  return selector => {
    if (within && !within.innerHTML.includes('id="' + selector.slice(1) + '"')) return null;
    if (!page.has(selector)) page.set(selector, element());
    return page.get(selector);
  };
}

// One body scan as the database holds it: 25 rows that share a day.
const pad = n => String(n).padStart(2, '0');
const scan = (athlete, day, n) => Array.from({ length: 25 }, (_, i) => ({
  id: athlete + '-s' + pad(n) + '-' + pad(i), athlete_id: athlete, metric_key: 'scan_' + pad(i), value: 10 + n, unit: 'in',
  measured_on: day, created_at: day + 'T10:00:00Z' }));
const byHand = (athlete, key, value, unit, day, hour = 9) => ({
  id: athlete + '-' + key, athlete_id: athlete, metric_key: key, value, unit, measured_on: day, created_at: day + 'T' + pad(hour) + ':00:00Z' });
const FULL_ORDER = [['measured_on', false], ['created_at', false], ['id', false]];

// ---------------------------------------------------------------------------------------------------------------------
//  2. Organization body assessment: Save, Export and Delete for the company record
// ---------------------------------------------------------------------------------------------------------------------
function insights(tables) {
  let mounted; const downloads = [];
  const db = fakeDb(tables);
  const ctx = vm.createContext({ console: { error() {}, log() {} }, sb: db, esc, state: { user: { id: 'owner' } },
    root: { replaceChildren(host) { mounted = host; }, contains: host => mounted === host },
    document: { createElement: () => element() }, assessmentDownload: (...args) => downloads.push(args) });
  // In the order index.html loads them. org.js brings the roster read the dashboard uses, and its own screen is stood in for.
  for (const file of ['dates', 'maturity', 'body-outputs', 'scan-record', 'body-insights', 'org', 'org-composition', 'org-insights']) vm.runInContext(read('js/' + file + '.js'), ctx);
  ctx.openOrgRoster = () => {};
  return { ctx, db, downloads, host: () => mounted };
}
function insightTables({ copy = true } = {}) {
  const meta = { schema: 1, id: 'scan-new', athlete_id: 'a', captured_at: '2026-09-08T12:00:00Z', engine: { id: 'photo-local', version: '1', model: 'pose' } };
  return {
    teams: [{ id: 'team', name: 'Test roster', created_by: 'owner' }],
    team_memberships: [{ id: 'membership', athlete_id: 'a', team_id: 'team' }],
    athletes: [{ id: 'a', first_name: 'Alex' }],
    measurements: [{ id: 'r-wingspan', athlete_id: 'a', metric_key: 'wingspan', value: 60, unit: 'in', source: 'photo', measured_on: '2026-09-08', note: 'PP_SCAN_V1:' + JSON.stringify(meta) }],
    company_body_assessments: copy ? [{ id: 'copy', assessment_id: 'scan-new', team_id: 'team', athlete_id: 'a', captured_at: '2026-09-08T12:00:00Z',
      saved_at: '2026-09-09T12:00:00Z', retention_until: '2027-09-09T23:59:59Z' }] : [],
    company_reference_assessments: [],
  };
}

test('the three company-record buttons reach the loaded summary and copy instead of "is not defined"', async () => {
  const { ctx, host, downloads } = insights(insightTables());
  const saved = [], exported = [], deleted = [];
  // The two functions that would import the record modules and write to the database are replaced by recorders. What
  // is under test is that each button hands them the summary and the copy this screen loaded.
  ctx.oiSaveCompanyAssessment = async (teamId, summary) => { saved.push([teamId, summary.athlete.id, summary.latest.meta.id]); };
  ctx.oiCompanyStore = async (teamId, athleteId) => ({
    exportRecord: async wanted => { exported.push({ teamId, athleteId, ...wanted }); return { content: '{}', mediaType: 'application/json', filename: 'copy.json' }; },
    delete: async wanted => { deleted.push({ teamId, athleteId, ...wanted }); },
  });
  await ctx.openOrgBodyAthlete('team', 'a', '2026-09-09');
  for (const id of ['oiCompanySave', 'oiCompanyExport', 'oiCompanyDelete']) assert.match(host().innerHTML, new RegExp('id="' + id + '"'));
  for (const id of ['oiCompanySave', 'oiCompanyExport', 'oiCompanyDelete']) {
    const view = host();
    await view.querySelector('#' + id).onclick();
    // A handler that failed leaves its error in this line. One that worked leaves the progress note and reloads.
    assert.equal(view.querySelector('#oiCompanyMessage').textContent, 'Checking current access…', id);
    assert.notEqual(host(), view, id + ' should reload the athlete after it finishes');
  }
  assert.deepEqual(saved, [['team', 'a', 'scan-new']]);
  assert.deepEqual(exported, [{ teamId: 'team', athleteId: 'a', assessmentId: 'scan-new', subjectId: 'a' }]);
  assert.deepEqual(downloads.map(args => [...args]), [['{}', 'application/json', 'copy.json']]);
  assert.deepEqual(deleted, [{ teamId: 'team', athleteId: 'a', assessmentId: 'scan-new', subjectId: 'a' }]);
});

test('a company-record button that fails says why and can be pressed again', async () => {
  const { ctx, host } = insights(insightTables());
  ctx.oiCompanyStore = async () => ({ exportRecord: async () => { throw new Error('Access to this record has ended.'); } });
  await ctx.openOrgBodyAthlete('team', 'a', '2026-09-09');
  const view = host(), button = view.querySelector('#oiCompanyExport');
  await button.onclick();
  assert.equal(view.querySelector('#oiCompanyMessage').textContent, 'Access to this record has ended.');
  assert.equal(button.disabled, false);
  assert.equal(host(), view);
});

test('with no saved copy, and after a failed load, the screen offers no button that would need one', async () => {
  const none = insights(insightTables({ copy: false }));
  await none.ctx.openOrgBodyAthlete('team', 'a', '2026-09-09');
  assert.match(none.host().innerHTML, /id="oiCompanySave"/);
  assert.doesNotMatch(none.host().innerHTML, /oiCompanyExport|oiCompanyDelete/);

  const tables = insightTables(); tables.team_memberships = [];
  const lost = insights(tables);
  await lost.ctx.openOrgBodyAthlete('team', 'a', '2026-09-09');
  assert.match(lost.host().innerHTML, /no longer available/);
  assert.doesNotMatch(lost.host().innerHTML, /oiCompanySave|oiCompanyExport|oiCompanyDelete/);
});

// ---------------------------------------------------------------------------------------------------------------------
//  4, 5, (a), (b). The coach's screen and the parent's Team Connect sheet (js/screen-coach.js)
// ---------------------------------------------------------------------------------------------------------------------
function coach(db, { active = { id: 'kid', first_name: 'Sam', birthdate: '2018-05-01' } } = {}) {
  const sheets = [], toasts = [], errors = [], retries = [];
  const root = element(), $ = finder();
  const ctx = vm.createContext({ console: { error: (...args) => errors.push(args[0]), log() {} }, sb: db, H, esc, root, $,
    state: { active, user: { id: 'coach' }, ref: { sports: [{ key: 'soccer', name: 'Soccer' }] } },
    sheet: html => { const bg = element(html); sheets.push(bg); return bg; },
    document: { body: { classList: { remove() {} } } }, setAppBg() {}, adminError: retry => { root.innerHTML = 'ADMIN ERROR'; retries.push(retry); },
    topBar: title => '<header>' + esc(title) + '</header>', bindTop() {}, ageFrom: () => 8,
    metricName: key => 'metric:' + key, fmtMeasure: (_key, value, unit) => value + ' ' + unit,
    renderApp() {}, screenError() {}, openStoryCollaboration() {}, openInvite() {}, logUsageEvent() {}, toast: message => toasts.push(message) });
  vm.runInContext(read('js/dates.js'), ctx);
  vm.runInContext(read('js/screen-coach.js'), ctx);
  return { ctx, db, root, sheets, toasts, errors, retries, screen: () => $('#screen') };
}
const coachTables = measurements => ({
  athlete_sports: [{ athlete_id: 'kid', sport_key: 'soccer', positions: ['GK'], level: 'U10', is_primary: true }],
  measurements,
  coach_updates: [{ id: 'u1', athlete_id: 'kid', sender_id: 'coach', kind: 'general', body: 'Work on first touch.', created_at: '2026-12-20T10:00:00Z' }],
  guardians: [{ id: 'coach', display_name: 'Coach Kay' }],
  athlete_access: [{ athlete_id: 'kid', guardian_id: 'coach', role: 'coach', revoked_at: null }],
});

test('a stat entered by hand before five body scans is still on the coach\'s screen', async () => {
  // Five scans are 125 rows. The one request for 100 rows held four of them and nothing older.
  const rows = [1, 2, 3, 4, 5].flatMap(n => scan('kid', '2026-12-0' + n, n));
  rows.push(byHand('kid', 'vertical_jump', 14, 'in', '2026-10-01'), byHand('someone-else', 'sprint_40', 7, 's', '2026-12-09'));
  const view = coach(fakeDb(coachTables(rows)));
  await view.ctx.screenCoach();
  const html = view.screen().innerHTML, reads = view.db.log.filter(call => call.table === 'measurements');
  assert.ok(html.includes('metric:vertical_jump · ' + view.ctx.fmtDate('2026-10-01')));
  assert.match(html, /14 in/);
  // The newest reading of a scanned metric still wins, and another child's row is never read in.
  assert.ok(html.includes('metric:scan_00 · ' + view.ctx.fmtDate('2026-12-05')));
  assert.doesNotMatch(html, /sprint_40/);
  assert.equal(count(html, /class="mrow"/g), 26);
  assert.equal(reads.length, 2);
  assert.equal(reads[0].limit, 100);
  assert.deepEqual(reads[1].range, [100, 599]);
  for (const call of reads) {
    assert.deepEqual(call.orders, FULL_ORDER, 'every page must use the same total order, or the pages do not join up');
    assert.deepEqual(call.filters, [['eq', 'athlete_id', 'kid']]);
  }
});

test('the coach\'s measurements are read page after page until one comes back short', async () => {
  // 44 scans and three hand-entered stats: 1,103 rows, so 100, then 500, 500 and 3.
  const rows = Array.from({ length: 44 }, (_, n) => scan('kid', '2026-' + pad(1 + Math.floor(n / 4)) + '-' + pad(1 + (n % 4) * 7), n)).flat();
  rows.push(byHand('kid', 'height', 50, 'in', '2025-06-01'), byHand('kid', 'weight', 60, 'lb', '2025-06-01'), byHand('kid', 'vertical_jump', 12, 'in', '2025-05-01'));
  const view = coach(fakeDb(coachTables(rows)));
  await view.ctx.screenCoach();
  const reads = view.db.log.filter(call => call.table === 'measurements');
  assert.deepEqual(reads.map(call => call.range || [0, call.limit - 1]), [[0, 99], [100, 599], [600, 1099], [1100, 1599]]);
  for (const key of ['height', 'weight', 'vertical_jump']) assert.match(view.screen().innerHTML, new RegExp('metric:' + key + ' · '));
});

test('a child with fewer than a hundred measurements costs the coach one request, as before', async () => {
  const view = coach(fakeDb(coachTables([...scan('kid', '2026-12-01', 1), byHand('kid', 'height', 50, 'in', '2026-11-01')])));
  await view.ctx.screenCoach();
  assert.equal(view.db.log.filter(call => call.table === 'measurements').length, 1);
  assert.equal(count(view.screen().innerHTML, /class="mrow"/g), 26);
});

test('a reply that never comes back short cannot keep the coach\'s screen loading for ever', async () => {
  const page = scan('kid', '2026-12-01', 1).concat(Array.from({ length: 475 }, (_, i) => byHand('kid', 'extra_' + i, i, 'in', '2026-11-01')));
  const db = fakeDb(coachTables([]), call => call.table !== 'measurements' ? null : { data: call.range ? page : page.slice(0, 100), error: null });
  const view = coach(db);
  await view.ctx.screenCoach();
  assert.equal(db.log.filter(call => call.table === 'measurements').length, 41);
  assert.match(view.screen().innerHTML, /metric:scan_00/);
});

test('a failed measurements read shows a way to try again, not "No measurements recorded yet."', async () => {
  let offline = true;
  const db = fakeDb(coachTables([byHand('kid', 'height', 50, 'in', '2026-11-01')]), call => offline && call.table === 'measurements' ? { data: null, error: { message: 'offline' } } : null);
  const view = coach(db);
  await view.ctx.screenCoach();
  let html = view.screen().innerHTML;
  assert.match(html, /Could not load\. Try again\./);
  assert.doesNotMatch(html, /No measurements recorded yet/);
  // The parts whose reads worked are still there.
  assert.match(html, /Work on first touch\./);
  assert.match(html, /Soccer · GK · U10/);
  assert.equal(view.errors.length, 1);
  const [retry] = view.screen().querySelectorAll('[data-tc-retry]');
  assert.equal(view.screen().querySelectorAll('[data-tc-retry]').length, 1);

  offline = false;
  retry.onclick();
  assert.equal(retry.disabled, true, 'the button shows it is busy until the reload finishes');
  assert.match(retry.innerHTML, /spinner/);
  await flush();
  assert.equal(view.screen().writes, 1, 'the form in the middle of it is not drawn again');
  const parts = ['#cuAbout', '#cuStats', '#cuList'].map(id => view.ctx.$(id).innerHTML).join('');
  assert.match(parts, new RegExp('metric:height · ' + view.ctx.fmtDate('2026-11-01')));
  assert.match(parts, /Work on first touch\./);
  assert.doesNotMatch(parts, /Could not load/);
});

test('a failed updates read is not shown as "No updates sent yet.", and an empty one still is', async () => {
  const failed = coach(fakeDb(coachTables([]), call => call.table === 'coach_updates' ? { data: null, error: { message: 'offline' } } : null));
  await failed.ctx.screenCoach();
  assert.match(failed.screen().innerHTML, /Could not load\. Try again\./);
  assert.doesNotMatch(failed.screen().innerHTML, /No updates sent yet/);
  // Nothing measured is a true empty state here: that read worked.
  assert.match(failed.screen().innerHTML, /No measurements recorded yet\./);

  const tables = coachTables([]); tables.coach_updates = [];
  const empty = coach(fakeDb(tables));
  await empty.ctx.screenCoach();
  assert.match(empty.screen().innerHTML, /No updates sent yet\./);
  assert.match(empty.screen().innerHTML, /No measurements recorded yet\./);
  assert.doesNotMatch(empty.screen().innerHTML, /Could not load/);
  assert.equal(empty.screen().querySelectorAll('[data-tc-retry]').length, 0);
});

test('a later page of measurements that fails fails the whole list, not half of it', async () => {
  const rows = [1, 2, 3, 4, 5].flatMap(n => scan('kid', '2026-12-0' + n, n));
  const view = coach(fakeDb(coachTables(rows), call => call.table === 'measurements' && call.range ? { data: null, error: { message: 'offline' } } : null));
  await view.ctx.screenCoach();
  assert.match(view.screen().innerHTML, /Could not load\. Try again\./);
  assert.doesNotMatch(view.screen().innerHTML, /metric:scan_00|No measurements recorded yet/);
});

test('when only the sport could not be read, the card does not claim "No sport set" and one retry is offered', async () => {
  const view = coach(fakeDb(coachTables([byHand('kid', 'height', 50, 'in', '2026-11-01')]), call => call.table === 'athlete_sports' ? { data: null, error: { message: 'offline' } } : null));
  await view.ctx.screenCoach();
  assert.doesNotMatch(view.screen().innerHTML, /No sport set/);
  assert.equal(count(view.screen().innerHTML, /data-tc-retry/g), 1);
  assert.match(view.screen().innerHTML, /metric:height/);

  const tables = coachTables([]); tables.athlete_sports = [];
  const none = coach(fakeDb(tables));
  await none.ctx.screenCoach();
  assert.match(none.screen().innerHTML, /No sport set/);
});

test('a load overtaken by a switch of athlete paints nothing under the new child\'s name', async () => {
  let view;
  const db = fakeDb(coachTables([byHand('kid', 'height', 50, 'in', '2026-11-01')]), call => {
    if (call.table === 'measurements') view.ctx.state.active = { id: 'other', first_name: 'Lee' };
    return null;
  });
  view = coach(db);
  await view.ctx.screenCoach();
  assert.equal(view.screen().writes, 0);

  // The same for a later page, and for the screen having been drawn again by something else.
  let late;
  const rows = [1, 2, 3, 4, 5].flatMap(n => scan('kid', '2026-12-0' + n, n));
  late = coach(fakeDb(coachTables(rows), call => { if (call.range) late.ctx.state.user = { id: 'another-account' }; return null; }));
  await late.ctx.screenCoach();
  assert.equal(late.screen().writes, 0);
});

test('the parent\'s Team Connect sheet does not turn a failed read into "No updates yet." or an invitation', async () => {
  let offline = true;
  const db = fakeDb(coachTables([]), call => offline && (call.table === 'coach_updates' || call.table === 'athlete_access') ? { data: null, error: { message: 'offline' } } : null);
  const view = coach(db);
  await view.ctx.openTeamConnect();
  const failed = view.sheets.at(-1);
  assert.equal(count(failed.innerHTML, /Could not load\. Try again\./g), 2);
  assert.doesNotMatch(failed.innerHTML, /No updates yet|Invite a coach or trainer/);
  assert.equal(view.errors.length, 2);

  offline = false;
  failed.querySelectorAll('[data-tc-retry]')[0].onclick();
  await flush();
  const reopened = view.sheets.at(-1);
  assert.equal(failed.removed, true);
  assert.notEqual(reopened, failed);
  assert.match(reopened.innerHTML, /Work on first touch\./);
  assert.match(reopened.innerHTML, /1 connected/);
  assert.doesNotMatch(reopened.innerHTML, /Could not load|Invite a coach or trainer/);
});

test('the parent\'s sheet still says so when there really are no updates and nobody is connected', async () => {
  const view = coach(fakeDb({ coach_updates: [], athlete_access: [] }));
  await view.ctx.openTeamConnect();
  assert.match(view.sheets.at(-1).innerHTML, /No updates yet\./);
  assert.match(view.sheets.at(-1).innerHTML, /Invite a coach or trainer/);
  assert.doesNotMatch(view.sheets.at(-1).innerHTML, /Could not load/);

  // One read failing does not hide what the other one found.
  const half = coach(fakeDb(coachTables([]), call => call.table === 'athlete_access' ? { data: null, error: { message: 'offline' } } : null));
  await half.ctx.openTeamConnect();
  assert.match(half.sheets.at(-1).innerHTML, /Work on first touch\./);
  assert.equal(count(half.sheets.at(-1).innerHTML, /Could not load\. Try again\./g), 1);
  assert.doesNotMatch(half.sheets.at(-1).innerHTML, /Invite a coach or trainer/);
});

test('the failed state is plain and muted: no red, and no em dash in the new words', () => {
  const view = coach(fakeDb({}));
  const html = view.ctx.coachLoadFailed();
  assert.match(html, /class="empty" role="alert">Could not load\. Try again\.</);
  assert.match(html, /<button class="btn ghost" data-tc-retry/);
  assert.doesNotMatch(html, /class="err"|danger|—/);
});

function safetyTables() {
  return {
    coach_updates: [{ id: 'u1', athlete_id: 'kid', sender_id: 'coach', kind: 'general', body: 'Flagged words', created_at: '2026-12-20T10:00:00Z', auto_flagged: true, admin_reviewed: false }],
    coach_update_reports: [{ id: 'r1', update_id: 'u1', reported_by: 'parent', reason: 'Too personal', status: 'open', created_at: '2026-12-21T10:00:00Z' }],
    athletes: [{ id: 'kid', first_name: 'Sam' }], guardians: [{ id: 'coach', display_name: 'Coach Kay' }],
  };
}
test('a safety-queue update that changed no row is reported, not taken as done', async () => {
  // Row-level security that filters an update down to nothing answers with no error and no rows.
  const view = coach(fakeDb(safetyTables(), call => call.op === 'update' ? { data: call.returning ? [] : null, error: null } : null));
  await view.ctx.openTeamConnectSafety();
  for (const selector of ['[data-clearflag]', '[data-dismiss]', '[data-reviewed]']) {
    const before = view.db.log.length, said = view.toasts.length;
    await view.root.querySelectorAll(selector)[0].onclick();
    const [update, ...rest] = view.db.log.slice(before);
    assert.equal(update.op, 'update', selector);
    assert.equal(update.returning, true, selector + ' must ask which rows changed');
    assert.deepEqual(rest, [], selector + ' must not reload the queue as if it had worked');
    assert.deepEqual(view.toasts.slice(said), ['Could not update that'], selector);
  }
});

test('a safety-queue update that did change its row reloads the queue without it', async () => {
  const view = coach(fakeDb(safetyTables()));
  await view.ctx.openTeamConnectSafety();
  assert.match(view.root.innerHTML, /1 auto-flagged · 1 reported/);
  await view.root.querySelectorAll('[data-clearflag]')[0].onclick();
  await flush();
  assert.match(view.root.innerHTML, /0 auto-flagged · 1 reported/);
  await view.root.querySelectorAll('[data-reviewed]')[0].onclick();
  await flush();
  assert.match(view.root.innerHTML, /0 auto-flagged · 0 reported/);
  assert.deepEqual(view.toasts, []);
  assert.equal(view.db.tables.coach_update_reports[0].status, 'reviewed');
  assert.equal(view.db.tables.coach_update_reports[0].reviewed_by, 'coach');
});

// What public.coach_update_review_names() gives an administrator: two names for each message in the queue.
const reviewNames = { coach_update_review_names: ({ update_ids }, tables) => tables.coach_updates.filter(u => update_ids.includes(u.id)).map(u => ({
  update_id: u.id, athlete_name: tables.athletes.find(a => a.id === u.athlete_id).first_name,
  sender_name: tables.guardians.find(g => g.id === u.sender_id)?.display_name ?? null })) };
test('the safety queue names the child and the sender without reading either household', async () => {
  const db = fakeDb(safetyTables(), () => null, 1000, reviewNames), view = coach(db);
  await view.ctx.openTeamConnectSafety();
  // The one message is both flagged and reported, so it is on two cards.
  assert.equal(count(view.root.innerHTML, /Sam · from Coach Kay/g), 2);
  assert.equal(count(view.root.innerHTML, /Flagged words/g), 2);
  assert.deepEqual(db.log.filter(call => call.op === 'rpc').map(call => [call.name, ...call.args.update_ids]), [['coach_update_review_names', 'u1']]);
  // An administrator can read neither table for another family, so asking them always came back empty.
  assert.deepEqual(db.log.filter(call => ['athletes', 'guardians'].includes(call.table)), []);
});

test('a message whose sender has deleted their account says so', async () => {
  const tables = safetyTables();
  tables.coach_updates[0].sender_id = null;
  const view = coach(fakeDb(tables, () => null, 1000, reviewNames));
  await view.ctx.openTeamConnectSafety();
  assert.equal(count(view.root.innerHTML, /Sam · from a deleted account/g), 2);
});

test('names that cannot be read leave the queue open, with the message and its buttons', async () => {
  for (const functions of [{}, { coach_update_review_names: () => [] }]) {
    const view = coach(fakeDb(safetyTables(), () => null, 1000, functions));
    await view.ctx.openTeamConnectSafety();
    assert.equal(count(view.root.innerHTML, /Unknown athlete · from Unknown sender/g), 2);
    assert.equal(count(view.root.innerHTML, /Flagged words/g), 2);
    assert.match(view.root.innerHTML, /data-clearflag="u1"/);
    assert.match(view.root.innerHTML, /data-dismiss="r1"/);
    assert.equal(view.retries.length, 0);
  }
});

test('reported messages that fail to load give the retry screen, not a report with its message missing', async () => {
  // Before, this card said "Original message no longer available." and could be dismissed by someone who never saw it.
  const view = coach(fakeDb(safetyTables(), call => call.table === 'coach_updates' && call.filters.some(([kind]) => kind === 'in')
    ? { data: null, error: { message: 'offline' } } : null, 1000, reviewNames));
  await view.ctx.openTeamConnectSafety();
  assert.equal(view.root.innerHTML, 'ADMIN ERROR');
  assert.equal(view.retries.length, 1);
  // A message the database does not show is a different thing, and is not described as deleted: deleting a message
  // deletes its reports with it.
  const tables = safetyTables();
  tables.coach_updates = [];
  const hidden = coach(fakeDb(tables, () => null, 1000, reviewNames));
  await hidden.ctx.openTeamConnectSafety();
  assert.match(hidden.root.innerHTML, /The message itself could not be loaded\./);
  assert.match(hidden.root.innerHTML, /Too personal/);
  assert.doesNotMatch(hidden.root.innerHTML, /no longer available/);
});

// The report sheet a parent opens from one message.
function reportSheet(answer) {
  const view = coach(fakeDb({}, answer));
  view.ctx.openReportUpdate('u1');
  const bg = view.sheets.at(-1), part = selector => bg.querySelector(selector), send = part('#repSend');
  return { ...view, bg, send, reason: part('#repReason'), err: part('#repErr'), note: part('#repNote'), press: () => send.onclick({ target: send }) };
}
test('reporting a message a second time is answered, and is not shown as a failure', async () => {
  // The database keeps one report per account for each message, and refuses the next with 23505.
  const view = reportSheet(call => call.op === 'insert'
    ? { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "coach_update_reports_once_each"' } } : null);
  view.reason.value = 'He wrote to her again.';
  await view.press();
  assert.equal(view.note.textContent, 'You already reported this message, and our team has your report. To add something, email support@playbookbp.com.');
  assert.equal(view.err.textContent, '', 'nothing in the red line');
  assert.deepEqual(view.errors, [], 'nothing logged as an error');
  assert.deepEqual(view.toasts, [], 'and no claim that a new report went out');
  // Their words stay, to copy into an email, and the button now only closes the sheet.
  assert.equal(view.bg.removed, false);
  assert.equal(view.reason.value, 'He wrote to her again.');
  assert.equal(view.send.innerHTML, 'Close');
  assert.equal(view.send.disabled, false);
  await view.press();
  assert.equal(view.bg.removed, true);
  assert.equal(view.db.log.length, 1, 'closing sends nothing');
});

test('a report that could not be sent keeps the words and can be sent again', async () => {
  let offline = true;
  const view = reportSheet(call => call.op === 'insert' && offline ? { data: null, error: { message: 'offline' } } : null);
  await view.press();
  assert.equal(view.err.textContent, 'Say a bit about what concerned you.');
  assert.equal(view.db.log.length, 0);
  view.reason.value = '  Asked her to keep a secret.  ';
  await view.press();
  assert.equal(view.err.textContent, 'Could not send that. Try again.');
  assert.equal(view.note.textContent, '');
  assert.equal(view.send.innerHTML, 'Send report');
  assert.equal(view.send.disabled, false);
  offline = false;
  await view.press();
  assert.equal(view.bg.removed, true);
  assert.deepEqual(view.toasts, ['Reported — our team will review it']);
  assert.deepEqual({ ...view.db.tables.coach_update_reports[0] }, { update_id: 'u1', reported_by: 'coach', reason: 'Asked her to keep a secret.' });
});

test('the report sheet names its box and announces both kinds of answer', () => {
  const { bg } = reportSheet();
  assert.match(bg.innerHTML, /<label for="repReason">/);
  assert.match(bg.innerHTML, /id="repErr" role="alert"/);
  assert.match(bg.innerHTML, /id="repNote" role="status"/);
});

// ---------------------------------------------------------------------------------------------------------------------
//  4, (a). The organization roster (js/org.js)
// ---------------------------------------------------------------------------------------------------------------------
function roster(db) {
  const sheets = [], toasts = [], renders = [];
  const root = element(), $ = finder();
  const ctx = vm.createContext({ console: { error() {}, log() {} }, sb: db, H, esc, root, $,
    state: { user: { id: 'owner' }, ref: { sports: [{ key: 'soccer', name: 'Soccer' }] } },
    sheet: html => { const bg = element(html); sheets.push(bg); return bg; },
    DAY_LABELS: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], schedChips: () => '', ageFrom: () => 9, fmtDate: day => day || '',
    metricName: key => 'metric:' + key, fmtMeasure: (_key, value, unit) => value + ' ' + unit,
    renderApp: tab => renders.push(tab), logUsageEvent() {}, toast: message => toasts.push(message), openOrgBodyInsights() {} });
  vm.runInContext(read('js/org.js'), ctx);
  return { ctx, db, root, sheets, toasts, renders };
}
function rosterTables(measurements) {
  return {
    teams: [{ id: 't1', name: 'Under 10s', sport_key: 'soccer', join_code: 'ABC123', created_by: 'owner', created_at: '2026-09-01T12:00:00Z' }],
    team_memberships: ['a1', 'a2', 'a3'].map(id => ({ team_id: 't1', athlete_id: id })),
    athletes: [{ id: 'a1', first_name: 'Ana' }, { id: 'a2', first_name: 'Ben' }, { id: 'a3', first_name: 'Cy' }],
    athlete_sports: [], athlete_access: [], measurements,
  };
}
// Two athletes with 21 scans each are 1,050 rows, more than one reply holds. The third has two older readings.
function bigRoster() {
  const rows = [];
  for (const id of ['a1', 'a2']) for (let n = 1; n <= 21; n++) rows.push(...scan(id, '2026-12-' + pad(n), n));
  rows.push(byHand('a3', 'height', 52, 'in', '2026-09-01', 9), byHand('a3', 'weight', 70, 'lb', '2026-09-01', 11));
  return rows;
}

test('an athlete whose readings are older than the first thousand rows still has stats on the roster', async () => {
  const view = roster(fakeDb(rosterTables(bigRoster())));
  await view.ctx.openOrgRoster('t1');
  const html = view.root.innerHTML, reads = view.db.log.filter(call => call.table === 'measurements');
  assert.match(html, /3 on roster/);
  assert.doesNotMatch(html, /No stats yet/);
  // Cy's card shows the reading recorded last on that day.
  const card = html.slice(html.indexOf('data-a="a3"'));
  assert.match(card, /70 lb/);
  assert.match(card, /metric:weight/);
  assert.deepEqual(reads.map(call => call.range || [0, call.limit - 1]), [[0, 499], [500, 999], [1000, 1499]]);
  for (const call of reads) {
    assert.deepEqual(call.orders, FULL_ORDER, 'every page must use the same total order, or the pages do not join up');
    assert.deepEqual(call.filters.map(([kind, column]) => [kind, column]), [['in', 'athlete_id']]);
  }
  // The athlete's own sheet is built from the same rows.
  view.root.querySelectorAll('[data-a]').find(button => button.dataset.a === 'a3').onclick();
  assert.match(view.sheets[0].innerHTML, /metric:height · 2026-09-01/);
  assert.match(view.sheets[0].innerHTML, /metric:weight · 2026-09-01/);
  assert.doesNotMatch(view.sheets[0].innerHTML, /No measurements recorded yet/);
});

// public.roster_athletes(): the athletes on that roster, for the account that created it. The other tests here leave it
// out, as a database whose migration has not been applied does, so they also hold the way back to the table.
const rosterFunction = { roster_athletes: ({ target_team }, tables) => tables.teams.some(team => team.id === target_team && team.created_by === 'owner')
  ? tables.athletes.filter(athlete => tables.team_memberships.some(m => m.team_id === target_team && m.athlete_id === athlete.id)) : [] };
test('the roster asks for the three things it shows about an athlete, and never reads the child\'s record', async () => {
  const db = fakeDb(rosterTables([]), () => null, 1000, rosterFunction), view = roster(db);
  await view.ctx.openOrgRoster('t1');
  assert.match(view.root.innerHTML, /3 on roster/);
  for (const name of ['Ana', 'Ben', 'Cy']) assert.match(view.root.innerHTML, new RegExp('>' + name + ', 9<'));
  const asked = db.log.filter(call => call.op === 'rpc');
  assert.deepEqual(asked.map(call => [call.name, { ...call.args }, call.columns]), [['roster_athletes', { target_team: 't1' }, 'id,first_name,birthdate']]);
  assert.deepEqual(db.log.filter(call => call.table === 'athletes'), []);
});

test('until that function exists the roster is read from the table, and no other failure is taken for that', async () => {
  const before = fakeDb(rosterTables([])), view = roster(before);
  await view.ctx.openOrgRoster('t1');
  assert.match(view.root.innerHTML, /3 on roster/);
  const [read, ...rest] = before.log.filter(call => call.table === 'athletes');
  assert.deepEqual(rest, []);
  assert.equal(read.columns, 'id,first_name,birthdate');
  assert.deepEqual(read.filters.map(([kind, column, ids]) => [kind, column, ...ids]), [['in', 'id', 'a1', 'a2', 'a3']]);
  // A database that is busy has not said that the function is missing. The table would answer with nobody on the roster.
  const db = fakeDb(rosterTables([]), call => call.op === 'rpc' ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } } : null, 1000, rosterFunction);
  const failed = roster(db);
  await failed.ctx.openOrgRoster('t1');
  assert.match(failed.root.innerHTML, /Couldn't load/);
  assert.deepEqual(db.log.filter(call => call.table === 'athletes'), []);
});

test('the shared-measurements list on the organization dashboard takes its names the same way', async () => {
  const tables = rosterTables([]);
  tables.external_composition_records = [{ id: 'e1', record_id: 'r1', athlete_id: 'a2', team_id: 't1', measured_at: '2026-12-01', source_class: 'dexa', record: {} }];
  const db = fakeDb(tables, () => null, 1000, rosterFunction), { ctx } = roster(db);
  vm.runInContext(read('js/org-composition.js'), ctx);
  const loaded = await ctx.loadOrgComposition('t1', () => true);
  assert.equal(loaded.athletesById.get('a2').first_name, 'Ben');
  assert.deepEqual(db.log.map(call => [call.table, call.columns]).slice(1), [['rpc roster_athletes', 'id,first_name']]);
});

test('the list of assessments follows the name as it is typed, under a page that stays as it is', async () => {
  // The name was taken when the field was left, and the whole page was drawn again for it. Leaving a field is the start
  // of the next tap, so a tap on View results was lost with the button it was on, and it took two.
  const s = await signedIn('account');
  await s.tap('#myOrg'); await s.tap('[data-t]'); await s.tap('#orgBodyInsights');
  const field = s.$('#oiSearch'), name = s.$('h1'), before = s.$('#oiRows').textContent;
  assert.equal(s.$('#oiShown').textContent, '');
  field.focus();
  s.type('#oiSearch', 'zz');
  assert.match(s.$('#oiRows').textContent, /No athletes match this view\./);
  assert.equal(s.$('#oiShown').textContent, '0 of 1 athlete matches this view.');
  assert.equal(s.$('#oiExport').disabled, true, 'nothing to export');
  s.type('#oiSearch', 'KI');
  assert.equal(s.$('#oiRows').textContent, before);
  assert.equal(s.$('#oiExport').disabled, false);
  const button = s.$('[data-oi-athlete]');
  field.change(field.value);          // the field is left as the button is tapped
  assert.ok(button.isConnected && field.isConnected && name.isConnected, 'nothing went from under the finger');
  assert.equal(s.page.document.activeElement, field);
  await s.choose('#oiStatus', 'recorded');
  assert.match(s.$('#oiRows').textContent, /No athletes match this view\./, 'both filters count');
  assert.ok(field.isConnected && name.isConnected);
  await s.choose('#oiStatus', '');
  s.type('#oiSearch', '');
  assert.equal(s.$('#oiShown').textContent, '', 'nothing is said about a list that is not filtered');
  s.type('#oiSearch', 'ki');
  await s.tap('[data-oi-athlete]');
  assert.ok(s.$('#oiReturn'));
  assert.deepEqual(s.errors, []);
});

test('a roster that has never been measured still says "No stats yet" after one request', async () => {
  const view = roster(fakeDb(rosterTables([])));
  await view.ctx.openOrgRoster('t1');
  assert.equal(count(view.root.innerHTML, /No stats yet/g), 3);
  assert.equal(view.db.log.filter(call => call.table === 'measurements').length, 1);
});

test('the roster stops asking after a hundred pages however many rows there are', async () => {
  const page = Array.from({ length: 20 }, (_, n) => scan('a1', '2026-12-01', n)).flat();
  const db = fakeDb(rosterTables([]), call => call.table === 'measurements' ? { data: page, error: null } : null);
  const view = roster(db);
  await view.ctx.openOrgRoster('t1');
  assert.equal(page.length, 500);
  assert.equal(db.log.filter(call => call.table === 'measurements').length, 100);
  assert.match(view.root.innerHTML, /3 on roster/);
});

test('a later page of roster measurements that fails gives the retry screen, not a roster with gaps', async () => {
  const view = roster(fakeDb(rosterTables(bigRoster()), call => call.table === 'measurements' && call.range ? { data: null, error: { message: 'offline' } } : null));
  await view.ctx.openOrgRoster('t1');
  assert.match(view.root.innerHTML, /Couldn't load/);
  assert.match(view.root.innerHTML, /Retry/);
  assert.doesNotMatch(view.root.innerHTML, /on roster|No stats yet/);
});

test('a roster that finishes loading after the person has gone Back does not draw over where they went', async () => {
  for (const leaveDuring of ['teams', 'team_memberships', 'measurements', 'guardians']) {
    let view;
    const tables = rosterTables(bigRoster());
    tables.athlete_access = [{ athlete_id: 'a1', guardian_id: 'g1', role: 'coach', revoked_at: null }];
    tables.guardians = [{ id: 'g1', display_name: 'Coach Kay' }];
    // Leaving on the last page of measurements, not the first, for that case.
    const db = fakeDb(tables, call => {
      if (call.table === leaveDuring && (leaveDuring !== 'measurements' || (call.range && call.range[0] === 1000))) view.root.innerHTML = '<p>Account</p>';
      return null;
    });
    view = roster(db);
    await view.ctx.openOrgRoster('t1');
    assert.equal(view.root.innerHTML, '<p>Account</p>', leaveDuring);
  }
  // The same for the list of rosters, whether its read worked or failed.
  for (const error of [null, { message: 'offline' }]) {
    let view;
    const db = fakeDb(rosterTables([]), call => { if (call.table === 'teams') view.root.innerHTML = '<p>Account</p>'; return error ? { data: null, error } : null; });
    view = roster(db);
    await view.ctx.openMyOrg();
    assert.equal(view.root.innerHTML, '<p>Account</p>');
  }
});

test('a roster nobody navigated away from still loads, and still retries after a failure', async () => {
  const view = roster(fakeDb(rosterTables([])));
  await view.ctx.openMyOrg();
  assert.match(view.root.innerHTML, /Your rosters/);
  assert.match(view.root.innerHTML, /Under 10s/);
  const failing = roster(fakeDb(rosterTables([]), call => call.table === 'teams' ? { data: null, error: { message: 'offline' } } : null));
  await failing.ctx.openMyOrg();
  assert.match(failing.root.innerHTML, /Couldn't load/);
});

// ---------------------------------------------------------------------------------------------------------------------
//  9, (b). The camps review queue (js/camps.js)
// ---------------------------------------------------------------------------------------------------------------------
function camps(db) {
  const toasts = [], retries = [];
  const root = element(), $ = finder(root);
  const ctx = vm.createContext({ console: { error() {}, log() {} }, sb: db, H, esc, root, $, state: { user: { id: 'admin' } },
    document: { body: { classList: { remove() {} } } }, setAppBg() {}, renderApp() {}, logUsageEvent() {},
    adminError: retry => { root.innerHTML = 'ADMIN ERROR'; retries.push(retry); }, toast: message => toasts.push(message) });
  vm.runInContext(read('js/camps.js'), ctx);
  return { ctx, db, root, $, toasts, retries };
}
const camp = (id, status, created_at) => ({ id, org_name: 'Org ' + id, contact_name: 'Pat', contact_email: 'pat@example.com', sport_key: 'soccer',
  age_min: 6, age_max: 10, location_text: 'Town', start_date: '2027-06-01', end_date: '2027-06-05', description: '',
  external_signup_url: 'https://example.com/' + id, status, created_at });
// 250 listings decided over the year, one that has waited since January, and three submitted this month.
function campRows() {
  const rows = Array.from({ length: 250 }, (_, i) => camp('old' + String(i).padStart(3, '0'), i % 5 ? 'approved' : 'rejected',
    '2026-' + pad(2 + Math.floor(i / 28)) + '-' + pad(1 + (i % 28)) + 'T12:00:00Z'));
  rows.push(camp('waiting', 'pending', '2026-01-15T12:00:00Z'));
  for (const n of [1, 2, 3]) rows.push(camp('new' + n, 'pending', '2026-12-2' + n + 'T12:00:00Z'));
  return rows;
}

test('a camp submitted after two hundred others still reaches the review queue', async () => {
  const view = camps(fakeDb({ camps: campRows() }));
  await view.ctx.openCampsAdminQueue();
  const html = view.root.innerHTML, at = id => html.indexOf('>Org ' + id + '<');
  assert.match(html, /4 awaiting review · 204 total/);
  for (const id of ['waiting', 'new1', 'new2', 'new3']) assert.ok(at(id) > 0, id + ' should be listed');
  // Longest waiting first, and nothing decided ahead of anything pending.
  assert.ok(at('waiting') < at('new1') && at('new1') < at('new2') && at('new2') < at('new3'));
  assert.ok(at('new3') < html.indexOf('>Approved<') && at('new3') < html.indexOf('>Rejected<'));
  // The decided listings that follow are the newest ones.
  assert.ok(at('old249') > at('new3'));
  assert.equal(at('old049'), -1);
  assert.ok(at('old050') > at('old249'));
  assert.equal(count(html, />Approve</g), 4);

  const reads = view.db.log.filter(call => call.table === 'camps');
  assert.equal(reads.length, 2);
  assert.deepEqual(reads.map(call => [call.filters, call.orders, call.limit]), [
    [[['eq', 'status', 'pending']], [['created_at', true]], 200],
    [[['neq', 'status', 'pending']], [['created_at', false]], 200],
  ]);
});

test('either read of the camps queue failing gives the retry screen', async () => {
  for (const kind of ['eq', 'neq']) {
    const view = camps(fakeDb({ camps: campRows() }, call => call.filters[0]?.[0] === kind ? { data: null, error: { message: 'offline' } } : null));
    await view.ctx.openCampsAdminQueue();
    assert.equal(view.root.innerHTML, 'ADMIN ERROR', kind);
    assert.equal(view.retries.length, 1);
  }
});

test('approving a camp changes it and says so; an approval that changed no row does not say "Approved"', async () => {
  const few = () => [camp('done', 'approved', '2026-11-01T12:00:00Z'), camp('new1', 'pending', '2026-12-21T12:00:00Z'), camp('new2', 'pending', '2026-12-22T12:00:00Z')];
  const view = camps(fakeDb({ camps: few() }));
  await view.ctx.openCampsAdminQueue();
  assert.match(view.root.innerHTML, /2 awaiting review · 3 total/);
  await view.$('#cApprnew2').onclick();
  await flush();
  assert.deepEqual(view.toasts, ['Approved']);
  const changed = view.db.tables.camps.find(row => row.id === 'new2');
  assert.equal(changed.status, 'approved');
  assert.equal(changed.reviewed_by, 'admin');
  assert.match(view.root.innerHTML, /1 awaiting review · 3 total/);
  assert.equal(view.$('#cApprnew2'), null);

  // Row-level security that filters the update down to nothing answers with no error and no rows.
  const blocked = camps(fakeDb({ camps: few() }, call => call.op === 'update' ? { data: call.returning ? [] : null, error: null } : null));
  await blocked.ctx.openCampsAdminQueue();
  for (const button of ['#cApprnew1', '#cRejnew1']) {
    const before = blocked.db.log.length, said = blocked.toasts.length;
    await blocked.$(button).onclick();
    await flush();
    assert.deepEqual(blocked.toasts.slice(said), ['Could not update that'], button);
    assert.equal(blocked.db.log.length, before + 1, 'the queue is not reloaded as if it had worked');
    assert.equal(blocked.db.log.at(-1).returning, true);
  }
  assert.equal(blocked.db.tables.camps.find(row => row.id === 'new1').status, 'pending');
});

// ---------------------------------------------------------------------------------------------------------------------
//  14. The day under a highlight (js/athlete-story.js)
// ---------------------------------------------------------------------------------------------------------------------
test('a highlight is dated by the day it was saved where the family is, not by the UTC day', () => {
  const ctx = vm.createContext({ console });
  vm.runInContext(read('js/dates.js'), ctx);
  vm.runInContext(read('js/athlete-story.js'), ctx);
  // Built from local parts, so each line means the same thing in whatever timezone the tests run. West of UTC, 9pm is
  // already tomorrow in UTC; east of it, 1am is still yesterday. Cutting the text at "T" printed the UTC day for both.
  const evening = new Date(2026, 5, 14, 21, 0, 0), smallHours = new Date(2026, 5, 14, 1, 0, 0);
  assert.equal(ctx.storyClipDay({ created_at: evening.toISOString() }), '2026-06-14');
  assert.equal(ctx.storyClipDay({ created_at: smallHours.toISOString() }), '2026-06-14');
  // A day the family chose is already a calendar day and is used as it is.
  assert.equal(ctx.storyClipDay({ taken_on: '2026-06-01', created_at: evening.toISOString() }), '2026-06-01');
  assert.equal(ctx.storyClipDay({}), '');
});

test('source: the highlight line uses that day, and nothing in the story cuts a timestamp at "T"', () => {
  const source = read('js/athlete-story.js');
  assert.match(source, /<p>\$\{esc\(fmtDate\(storyClipDay\(m\)\)\)\}<\/p>/);
  assert.doesNotMatch(source, /split\('T'\)/);
  // localDay comes from js/dates.js, which the page loads before this file.
  const page = read('index.html');
  assert.ok(page.indexOf('/js/dates.js') > 0 && page.indexOf('/js/dates.js') < page.indexOf('/js/athlete-story.js'));
});

// ---------------------------------------------------------------------------------------------------------------------
//  21. Coming back from a booking checkout while booking is switched off (js/pwa.js)
// ---------------------------------------------------------------------------------------------------------------------
// The function is run on its own: the rest of js/pwa.js registers a service worker and wants a real page.
function stripeReturn(search, flag) {
  const seen = { toasts: [], notified: [], tidied: [] };
  const ctx = vm.createContext({ URLSearchParams, location: { search, pathname: '/' }, history: { replaceState: (_state, _title, url) => seen.tidied.push(url) },
    setTimeout: run => run(), toast: message => seen.toasts.push(message), notifyBooking: (...args) => seen.notified.push(args) });
  vm.runInContext((flag === undefined ? '' : 'const MARKETPLACE_ENABLED=' + flag + ';') + extract(read('js/pwa.js'), 'function handleStripeReturn()') + '\nhandleStripeReturn();', ctx);
  return seen;
}

test('with booking switched off, a link ending in ?paid= announces nothing and notifies nobody', () => {
  for (const flag of [false, undefined]) for (const search of ['?paid=11111111-2222-4333-8444-555555555555', '?paycancel=abc', '?stripe=return', '?stripe=refresh']) {
    const seen = stripeReturn(search, flag);
    assert.deepEqual(seen.toasts, [], search);
    assert.deepEqual(seen.notified, [], search);
    // The address is still tidied, so a reload does not carry the query along.
    assert.deepEqual(seen.tidied, ['/'], search);
  }
});

test('with booking switched on, the three returns behave as they did', () => {
  const paid = stripeReturn('?paid=booking-1', true);
  assert.deepEqual(paid.toasts, ['Payment complete 🎉']);
  assert.deepEqual(paid.notified, [['booking-1', 'paid']]);
  assert.deepEqual(stripeReturn('?paycancel=booking-1', true).toasts, ['Payment canceled']);
  assert.deepEqual(stripeReturn('?stripe=return', true).toasts, ['Stripe payout setup updated']);
  assert.deepEqual(stripeReturn('?stripe=refresh', true).toasts, []);
});

test('the Premium return is not this function\'s: ?premium= is left exactly as it arrived', () => {
  for (const flag of [false, true]) {
    const seen = stripeReturn('?premium=success', flag);
    assert.deepEqual([seen.toasts, seen.notified, seen.tidied], [[], [], []]);
  }
});

test('source: the flag this reads is the one js/core.js defines, and it is off', () => {
  assert.match(read('js/core.js'), /^const MARKETPLACE_ENABLED = false;$/m);
  const page = read('index.html');
  assert.ok(page.indexOf('/js/core.js') > 0 && page.indexOf('/js/core.js') < page.indexOf('/js/pwa.js'));
});

// ---------------------------------------------------------------------------------------------------------------------
//  8, 22. Run a practice (js/coach-practice.js)
// ---------------------------------------------------------------------------------------------------------------------
function practiceContext(extra = {}) {
  const ctx = vm.createContext({ console: { error() {}, log() {} }, H, esc, DAY_LABELS: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], ...extra });
  vm.runInContext(read('js/coach-practice.js'), ctx);
  // const declarations are not properties of the context object; read them through the script scope.
  ctx.get = name => vm.runInContext(name, ctx);
  return ctx;
}
// The screen asks the clock which practice of the week it is, and the plan follows from that. "Now" is pinned to the
// Tuesday of a Tuesday and Thursday roster, so these read the same plan on whatever day they are run.
class Tuesday extends Date { constructor(...args) { if (args.length) super(...args); else super(2026, 11, 15, 12); } }
function practice() {
  const host = element(), store = new Map();
  const team = { id: 't1', name: 'Hoops', sport_key: 'basketball', practice_days: [1, 3], created_by: 'coach', created_at: '2026-12-01T12:00:00Z' };
  const ctx = practiceContext({ Date: Tuesday, sb: fakeDb({ teams: [team] }), state: { user: { id: 'coach' } }, document: { createElement: () => host },
    root: { replaceChildren(h) { this.child = h; }, contains(h) { return this.child === h; } },
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
    toast() {}, renderApp() {}, openOrgRoster() {}, sportName: () => 'Basketball', weeksSince: () => 0 });
  return { ctx, host, store };
}

test('typing the two numbers rewrites only the lines that depend on them, never the screen under the finger', async () => {
  const { ctx, host, store } = practice();
  await ctx.openTeamPractice('t1');
  let drawn = host.writes;
  const kids = host.querySelector('#cpKids'), balls = host.querySelector('#cpBalls'), lines = host.querySelector('#cpLines'), note = host.querySelector('#cpTodayNote');
  assert.match(host.innerHTML, /Practice 1 · this one/);
  assert.match(host.innerHTML, /<div class="cp-plan" id="cpLines">/);
  assert.match(host.innerHTML, /<p class="cp-fine" id="cpTodayNote"[^>]*>Enter who came and how many balls you have/);

  kids.value = '14'; kids.oninput();
  assert.equal(note.textContent, 'Each drill below says how to split 14 kids.');
  balls.value = '6'; balls.oninput();
  assert.equal(host.writes, drawn, 'the screen itself must not be rebuilt: that is what took the tap');
  assert.equal(note.textContent, 'Each drill below says how to split 14 kids with 6 balls.');
  assert.match(lines.innerHTML, /4 pairs and 2 threes/);
  assert.equal(count(lines.innerHTML, /cp-today-out/g), 5);
  assert.equal(count(lines.innerHTML, /class="cp-block"/g), 6);
  assert.equal(store.get('pp_cp_t1'), '{"kids":14,"balls":6}');

  // Leaving a field (which is when the next tap lands) finds nothing left to work out and rewrites nothing.
  const wrote = lines.writes;
  kids.onchange(); balls.onchange();
  assert.equal(host.writes, drawn);
  assert.equal(lines.writes, wrote);
  assert.equal(kids.value, 14);
  assert.equal(balls.value, 6);

  // What typing left in place is exactly what a full redraw with the same numbers writes there.
  const typed = lines.innerHTML;
  host.querySelectorAll('[data-cp-min]').find(button => button.dataset.cpMin === '45').onclick();
  assert.equal(host.writes, drawn + 1);
  const redrawn = /<div class="cp-plan" id="cpLines">([\s\S]*?)<\/div>\s*<p class="cp-fine">\d+ minutes in all/.exec(host.innerHTML);
  assert.ok(redrawn, 'the plan should be drawn inside #cpLines');
  assert.equal(typed, redrawn[1]);
  assert.match(host.innerHTML, /how to split 14 kids with 6 balls\.<\/p>/);
  drawn = host.writes;

  // What was understood is shown back, as the full redraw used to do.
  kids.value = '75'; kids.oninput(); kids.onchange();
  assert.equal(kids.value, 60);
  balls.value = ''; balls.oninput(); balls.onchange();
  assert.equal(balls.value, '');
  assert.equal(note.textContent, 'Each drill below says how to split 60 kids.');
  kids.value = ''; kids.oninput();
  assert.match(note.textContent, /^Enter who came/);
  assert.doesNotMatch(lines.innerHTML, /cp-today/);
  assert.equal(host.writes, drawn);
});

test('the Drills tab gets its lines the same way, and the other controls still redraw with the numbers kept', async () => {
  const { ctx, host } = practice();
  await ctx.openTeamPractice('t1');
  const kids = host.querySelector('#cpKids'), balls = host.querySelector('#cpBalls'), lines = host.querySelector('#cpLines');
  kids.value = '14'; kids.oninput(); balls.value = '6'; balls.oninput();
  let drawn = host.writes;
  host.querySelectorAll('[data-cp-tab]').find(button => button.dataset.cpTab === 'drills').onclick();
  assert.equal(host.writes, drawn + 1);
  assert.match(host.innerHTML, /id="cpKids"[^>]*value="14"/);
  assert.match(host.innerHTML, /id="cpBalls"[^>]*value="6"/);
  assert.match(host.innerHTML, /<div id="cpLines"><div class="sec-title">Warm-up<\/div>/);
  drawn = host.writes;
  kids.value = '9'; kids.oninput();
  assert.equal(host.writes, drawn);
  assert.match(lines.innerHTML, /<div class="sec-title">Dribbling<\/div>/);
  assert.match(lines.innerHTML, /<b>Today:<\/b> No ball needed\. All 9 go at once\./);
});

test('source: the two fields no longer call the full redraw', () => {
  const source = read('js/coach-practice.js');
  assert.doesNotMatch(source, /[kb]In\.onchange=\(\)=>\{[^}]*draw\(\)/);
  assert.match(source, /kIn\.oninput=bIn\.oninput=retally;/);
});

test('one child at practice gets a line that makes sense for the team games', () => {
  const ctx = practiceContext();
  const drills = Array.from(ctx.get('CP_DRILLS')), line = (id, kids, balls) => ctx.cpTodayLine(drills.find(d => d.id === id), kids, balls);
  for (const id of ['ga-three', 'ga-treasure', 'ga-numbers', 'de-matchup']) for (const balls of [null, '', 1, 6])
    assert.equal(line(id, 1, balls), 'With one child here, you are the other team. Play one against one.', id + ' with ' + balls);
  for (const d of drills) for (const balls of [null, 1, 2, 6]) assert.doesNotMatch(ctx.cpTodayLine(d, 1, balls), /against 0|1 and 0|Too few balls/, d.id);
  // No ball at all is still said first, and two children are still a game of one against one.
  assert.match(line('ga-three', 1, 0), /needs a ball/);
  assert.equal(line('ga-three', 2, null), 'One game, 1 against 1.');
  assert.equal(line('ga-numbers', 2, 1), 'Two teams, 1 and 1, with one ball.');
  assert.equal(line('ga-treasure', 14, null), '2 teams of 3 and 2 teams of 4, with every ball you have in the middle.');
});

test('the line under the two boxes counts one child and one ball in the singular', () => {
  const ctx = practiceContext();
  assert.equal(ctx.cpTodayNote(1, null), 'Each drill below says how to split 1 kid.');
  assert.equal(ctx.cpTodayNote(1, 1), 'Each drill below says how to split 1 kid with 1 ball.');
  assert.equal(ctx.cpTodayNote(14, 6), 'Each drill below says how to split 14 kids with 6 balls.');
  assert.equal(ctx.cpTodayNote(null, 6), 'Enter who came and how many balls you have, and each drill says how to split the group.');
  assert.equal(ctx.cpTodayNote(0, null), ctx.cpTodayNote(null, null));
});

test('a roster made after that week\'s practice days opens on Practice 1, and counts on from there', () => {
  const at = (y, m, d, hour = 12) => new Date(y, m - 1, d, hour);
  const week = n => practiceContext({ weeksSince: () => n });
  // Made on Thursday 17 December 2026, in the evening. Practice is on Monday and Wednesday.
  for (const created_at of [at(2026, 12, 17, 18).toISOString(), '2026-12-17']) {
    const team = { practice_days: [0, 2], created_at };
    assert.equal(week(0).cpPracticeNumber(team, at(2026, 12, 17)), 0, 'the day it was made: Practice 1, not Practice 2');
    assert.equal(week(0).cpPracticeNumber(team, at(2026, 12, 20)), 0);
    assert.equal(week(1).cpPracticeNumber(team, at(2026, 12, 21)), 0, 'its first Monday is Practice 1');
    assert.equal(week(1).cpPracticeNumber(team, at(2026, 12, 22)), 0);
    assert.equal(week(1).cpPracticeNumber(team, at(2026, 12, 23)), 1, 'its first Wednesday is Practice 2');
    assert.equal(week(1).cpPracticeNumber(team, at(2026, 12, 27)), 1);
    assert.equal(week(2).cpPracticeNumber(team, at(2026, 12, 28)), 2);
  }
  // Made between the two: Monday's was missed, Wednesday's is the first.
  const tuesday = { practice_days: [0, 2], created_at: at(2026, 12, 15).toISOString() };
  assert.equal(week(0).cpPracticeNumber(tuesday, at(2026, 12, 15)), 0);
  assert.equal(week(0).cpPracticeNumber(tuesday, at(2026, 12, 16)), 0);
  assert.equal(week(1).cpPracticeNumber(tuesday, at(2026, 12, 21)), 1);
  // A roster made on or before its first practice day of the week is numbered as it always was.
  const monday = { practice_days: [0, 2], created_at: at(2026, 12, 14, 8).toISOString() };
  assert.equal(week(0).cpPracticeNumber(monday, at(2026, 12, 14)), 0);
  assert.equal(week(0).cpPracticeNumber(monday, at(2026, 12, 16)), 1);
  assert.equal(week(1).cpPracticeNumber(monday, at(2026, 12, 21)), 2);
  // No date to go by: nothing is taken off.
  assert.equal(week(2).cpPracticeNumber({ practice_days: [1, 3] }, at(2026, 12, 17)), 5);
  assert.equal(week(2).cpPracticeNumber({ practice_days: [1, 3], created_at: 'not a date' }, at(2026, 12, 17)), 5);
});

// ---------------------------------------------------------------------------------------------------------------------
//  10. Coach contributions and sharing (js/story-tools.js)
// ---------------------------------------------------------------------------------------------------------------------
function story() {
  const sheets = [];
  const db = fakeDb({
    story_coach_grants: [], media: [], story_contributions: [],
    athlete_access: [{ athlete_id: 'kid', guardian_id: 'coach1', role: 'coach', revoked_at: null }],
    guardians: [{ id: 'coach1', display_name: 'Coach Kay' }],
  });
  const ctx = vm.createContext({ console: { error() {}, log() {} }, sb: db, esc, document: { getElementById: () => null },
    state: { active: { id: 'kid' }, user: { id: 'parent' }, canEdit: true, role: 'parent' },
    sheet: html => { const bg = element(html); sheets.push(bg); return bg; } });
  vm.runInContext(read('js/story-tools.js'), ctx);
  return { ctx, db, sheets };
}

test('after a saved tick the sharing sheet comes back where it was, not at the top', async () => {
  const { ctx, db, sheets } = story();
  await ctx.openStoryCollaboration();
  const first = sheets[0], card = first.querySelector('.sheet');
  assert.match(card.innerHTML, /Allow Coach Kay to contribute/);
  assert.equal(card.scrollTop, 0);

  card.scrollTop = 640;                                   // the parent has scrolled down the list
  const box = card.querySelectorAll('[data-grant]')[0];
  box.type = 'checkbox'; box.checked = true;
  await box.onchange();
  await flush();
  assert.deepEqual({ ...db.log.find(call => call.op === 'upsert').values }, { athlete_id: 'kid', coach_id: 'coach1', enabled: true });
  assert.equal(first.removed, true);
  assert.equal(sheets.length, 2);
  assert.equal(sheets[1].querySelector('.sheet').scrollTop, 640);
});

test('opening the sharing sheet from a button starts at the top', async () => {
  // The coach screen passes the function straight to onclick, so it is called with the click event.
  for (const argument of [undefined, { type: 'click' }, 0]) {
    const { ctx, sheets } = story();
    await ctx.openStoryCollaboration(argument);
    assert.equal(sheets[0].querySelector('.sheet').scrollTop, 0);
    assert.match(sheets[0].querySelector('.sheet').innerHTML, /Allow Coach Kay to contribute/);
  }
});

test('a tick that could not be saved leaves the sheet open where it is and says so', async () => {
  const { ctx, db, sheets } = story();
  await ctx.openStoryCollaboration();
  const card = sheets[0].querySelector('.sheet');
  card.scrollTop = 300;
  db.from = () => ({ upsert: async () => ({ error: { message: 'offline' } }) });
  const box = card.querySelectorAll('[data-grant]')[0];
  box.type = 'checkbox'; box.checked = true;
  await box.onchange();
  await flush();
  assert.equal(box.checked, false, 'a change that was not saved must not look saved');
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].removed, false);
  assert.equal(card.scrollTop, 300);
  assert.match(card.querySelector('#collabMessage').textContent, /Could not save/);
});

test('an update that could not be sent is put back for that athlete and that coach only, once', async () => {
  // The coach pressed Send and opened something else before the answer came. In a browser drawing the screen makes a new,
  // empty text box; this file's $ hands back one remembered element per id for good, which would hide exactly that. So
  // here the page forgets every element but the screen itself whenever the screen is written, the way a real page does.
  const view = coach(fakeDb(coachTables([]), call => call.op === 'insert' ? { data: null, error: { message: 'offline' } } : null));
  const screen = view.screen(), page = new Map();
  let written = screen.writes;
  view.ctx.$ = selector => {
    if (selector === '#screen') return screen;
    if (screen.writes !== written) { written = screen.writes; page.clear(); }
    if (!page.has(selector)) page.set(selector, element());
    return page.get(selector);
  };
  const SAM = view.ctx.state.active, opened = async (athlete, coach = 'coach') => {
    view.ctx.state.active = athlete; view.ctx.state.user = { id: coach };
    await view.ctx.screenCoach();
    return view.ctx.$('#cuBody').value;
  };
  assert.equal(await opened(SAM), '');
  view.ctx.$('#cuBody').value = 'For Sam only.';
  const sending = view.ctx.$('#cuSend').onclick({ target: element() });
  view.ctx.state.active = { id: 'other', first_name: 'Riley', birthdate: '2017-03-01' };
  await sending;
  assert.deepEqual(view.toasts, ['Your update was not sent. It is still in the box.']);
  assert.equal(await opened({ id: 'other', first_name: 'Riley', birthdate: '2017-03-01' }), '');
  assert.equal(await opened(SAM, 'another-coach'), '', 'signed in on the same phone');
  assert.equal(await opened(SAM), 'For Sam only.');
  assert.equal(await opened(SAM), '', 'once');
});

// ---------------------------------------------------------------------------------------------------------------------
//  The coach's page on the whole site (tests/support/stand-in-site.cjs)
// ---------------------------------------------------------------------------------------------------------------------
const LIMIT = { timeout: 300000 };
// `hold` is a table and what is done to it: those answers wait until the test lets them through.
async function asCoach(answer = () => null) {
  let held = null;
  const s = await site({ user: PAT, answer: call => {
    const reply = () => answer(call) || (call.table === 'athlete_access' ? rows([{ athlete_id: SAM.id, role: 'coach' }]) : call.table === 'family_members' ? rows([])
      : call.table === 'athlete_sports' ? rows([{ sport_key: 'soccer', positions: ['GK'], level: 'U10', is_primary: true }]) : null);
    return held && call.table === held.table && call.op === held.op ? held.waiting.then(reply) : reply();
  } });
  s.hold = (table, op) => {
    const mine = held = { ...gate(), table, op };
    return async () => { held = null; mine.open(true); await s.rest(); };
  };
  s.focused = () => s.page.document.activeElement;
  return s;
}
// The updates of one athlete, kept the way the database keeps them.
function updates(refuse = () => false) {
  const kept = [], asked = [];
  return { kept, asked, answer: call => {
    if (call.table !== 'coach_updates') return null;
    asked.push(call.op);
    if (refuse(call)) return { data: null, error: { message: 'refused' }, status: 400 };
    if (call.op === 'insert') kept.unshift({ id: 'u' + kept.length, created_at: '2026-12-24T10:00:00Z', ...call.args });
    return rows(call.op === 'select' ? kept.slice() : []);
  } };
}

test('the coach\'s page is a page like the others: named, with one main region, and the focus goes to it', LIMIT, async () => {
  const s = await asCoach(), screen = s.$('#screen');
  assert.equal(screen.tagName.toLowerCase(), 'main');
  assert.equal(s.$('#screenTitle').textContent, 'Team Connect');
  assert.equal(screen.getAttribute('aria-labelledby'), 'screenTitle');
  assert.equal(s.focused(), screen);
  assert.equal(s.$('#root nav'), null, 'there is nowhere for a coach to go, so nothing says it is for going places');
  assert.equal(s.$('#nav').getAttribute('aria-hidden'), 'true');
  // On a phone that was an empty strip along the bottom.
  assert.match(read('css/app.css'), /@media \(max-width:767\.98px\)\{ \.nav:not\(:has\(button\)\)\{display:none\} \}/);
  // Back from their account: to the button that opened it, at the top of the page.
  await s.tap('#coachAccount');
  const own = s.ctx.scrollTo, places = [];
  s.ctx.scrollTo = (...to) => { places.push(to); own(...to); };
  s.scrollY = 500;
  await s.back();
  assert.deepEqual([s.focused(), s.scrollY], [s.$('#coachAccount'), 0]);
  // With no signal the page can be filled in before the browser has seen it empty, and it stays as far down as it was.
  assert.ok(places.some(([x, y]) => x === 0 && y === 0));
});

test('sending an update leaves the page where it is, with what the coach has typed since', LIMIT, async () => {
  const { kept, answer } = updates(), s = await asCoach(answer);
  const box = s.$('#cuBody'), send = s.$('#cuSend');
  await s.tap('#cuKind [data-k="workout"]');
  s.type('#cuBody', 'Ten wall passes.');
  s.scrollY = 240; send.focus();
  await s.tap('#cuSend');
  assert.deepEqual(kept.map(u => [u.kind, u.body]), [['workout', 'Ten wall passes.']]);
  assert.deepEqual(s.toasts, ['Sent']);
  assert.equal(s.$('#cuBody'), box, 'the form was not drawn again');
  assert.deepEqual([box.value, s.$('#cuKind .chip.on').getAttribute('data-k')], ['', 'general'], 'ready for the next one');
  assert.match(s.$('#cuList').textContent, /You.*Workout.*Ten wall passes\./s);
  assert.deepEqual([send.disabled, send.textContent, s.scrollY, s.focused()], [false, 'Send to the family', 240, send]);

  // Off while it is sent, the button loses the focus, and gets it back.
  s.type('#cuBody', 'Bring water.');
  let through = s.hold('coach_updates', 'insert');
  await s.tap('#cuSend');
  assert.equal(send.disabled, true);
  El.focused = null;
  await through();
  assert.equal(s.focused(), send);

  // The next one, begun while this one is on its way, is still there, and so is the cursor.
  s.type('#cuBody', 'Rest on Friday.');
  through = s.hold('coach_updates', 'insert');
  await s.tap('#cuSend');
  s.type('#cuBody', 'Rest on Friday. And sleep.'); await s.tap('#cuKind [data-k="nutrition"]'); box.focus();
  await through();
  assert.deepEqual(kept.map(u => u.body), ['Rest on Friday.', 'Bring water.', 'Ten wall passes.']);
  assert.deepEqual([box.value, s.$('#cuKind .chip.on').getAttribute('data-k'), s.focused()], ['Rest on Friday. And sleep.', 'nutrition', box]);
});

test('an update that was not sent is not lost, wherever the coach is when they hear of it', LIMIT, async () => {
  let refused = true;
  const { kept, answer } = updates(call => refused && call.op === 'insert'), s = await asCoach(answer);
  s.type('#cuBody', 'Ten wall passes.'); await s.tap('#cuKind [data-k="workout"]');
  await s.tap('#cuSend');
  assert.deepEqual([s.$('#cuErr').textContent, s.$('#cuBody').value], ['Could not send that. What you wrote is still here.', 'Ten wall passes.']);
  assert.deepEqual([s.$('#cuSend').disabled, s.toasts], [false, []]);
  // They tapped Send and went on to their account.
  const through = s.hold('coach_updates', 'insert');
  await s.tap('#cuSend'); await s.tap('#coachAccount');
  await through();
  assert.deepEqual(s.toasts, ['Your update was not sent. It is still in the box.']);
  refused = false;
  await s.back();
  assert.deepEqual([s.$('#cuBody').value, s.$('#cuKind .chip.on').getAttribute('data-k')], ['Ten wall passes.', 'workout']);
  await s.tap('#cuSend');
  assert.deepEqual(kept.map(u => [u.kind, u.body]), [['workout', 'Ten wall passes.']]);
});

test('an update that was sent after the coach went on says so, and does not touch the page they are on', LIMIT, async () => {
  const { kept, asked, answer } = updates(), s = await asCoach(answer);
  s.type('#cuBody', 'Ten wall passes.');
  const through = s.hold('coach_updates', 'insert');
  await s.tap('#cuSend'); await s.tap('#coachAccount');
  await through();
  assert.deepEqual([s.toasts, kept.length, !!s.$('#orgAccountAthlete'), s.errors], [['Sent'], 1, true, []]);
  assert.deepEqual(asked, ['select', 'insert'], 'and the list of a page that is gone is not read again');
  await s.back();
  assert.equal(s.$('#cuBody').value, '');
  assert.match(s.$('#cuList').textContent, /Ten wall passes\./);
});

test('the list that could not be read again after an update says so, and trying again is one press', LIMIT, async () => {
  let lost = false;
  const { answer } = updates(call => lost && call.op === 'select'), s = await asCoach(answer);
  s.type('#cuBody', 'Ten wall passes.'); lost = true;
  await s.tap('#cuSend');
  assert.deepEqual(s.toasts, ['Sent']);
  assert.match(s.$('#cuList').textContent, /Could not load/);
  lost = false;
  s.type('#cuBody', 'Bring water.');
  El.focused = null;
  await s.tap('#cuList [data-tc-retry]');
  assert.match(s.$('#cuList').textContent, /Ten wall passes\./);
  assert.equal(s.$('#cuBody').value, 'Bring water.');
  assert.equal(s.focused(), s.$('#screen'), 'the button that was pressed is gone');
});

test('trying again leaves the update that is being written alone, and the cursor in it', LIMIT, async () => {
  let lost = true;
  const s = await asCoach(call => (lost && call.table === 'measurements' ? { data: null, error: { message: 'offline' } } : null));
  const box = s.$('#cuBody');
  s.type('#cuBody', 'Ten minutes of'); await s.tap('#cuKind [data-k="nutrition"]');
  lost = false;
  const through = s.hold('measurements', 'select');
  await s.tap('#cuStats [data-tc-retry]');
  assert.equal(s.$('#cuStats [data-tc-retry]').disabled, true);
  // It takes a moment, and they go on writing. What was typed by then used to be gone.
  s.type('#cuBody', 'Ten minutes of wall passes before Thursday.'); box.focus();
  await through();
  assert.doesNotMatch(s.$('#screen').textContent, /Could not load/);
  assert.equal(s.$('#cuBody'), box);
  assert.deepEqual([box.value, s.$('#cuKind .chip.on').getAttribute('data-k'), s.focused()], ['Ten minutes of wall passes before Thursday.', 'nutrition', box]);

  // And one that fails again says so again, with the focus on the way to try once more.
  lost = true;
  s.ctx.renderApp('week'); await s.rest();
  El.focused = null;
  await s.tap('#cuStats [data-tc-retry]');
  assert.deepEqual([s.focused(), s.focused().disabled], [s.$('#cuStats [data-tc-retry]'), false]);
  // Left while it is tried: nothing is drawn, and nothing goes wrong.
  const wait = s.hold('measurements', 'select');
  await s.tap('#cuStats [data-tc-retry]'); await s.tap('#coachAccount');
  s.errors.length = 0;
  await wait();
  assert.deepEqual([!!s.$('#orgAccountAthlete'), s.errors], [true, []]);
  await s.back();
  await s.tap('#cuStats [data-tc-retry]');
  lost = false;
  await s.tap('#cuStats [data-tc-retry]');
  assert.doesNotMatch(s.$('#screen').textContent, /Could not load/, 'the second press works like the first');
});

test('a coach\'s page that could not be read opens by itself when the signal is back', LIMIT, async () => {
  let signal = true;
  const s = await asCoach(call => (signal || ['athlete_access', 'family_members'].includes(call.table) ? null : { data: null, error: { message: 'offline' }, status: 0 }));
  signal = s.ctx.navigator.onLine = false;
  s.ctx.renderApp('week'); await s.rest();
  assert.equal(s.$('#screen').querySelectorAll('[data-tc-retry]').length, 2);
  assert.match(s.$('.who span').textContent, /^Team Connect$/);
  s.type('#cuBody', 'Ten wall passes.');
  signal = s.ctx.navigator.onLine = true;
  await s.ctx.owBack(); await s.rest();
  assert.equal(s.$('#screen').querySelectorAll('[data-tc-retry]').length, 0);
  assert.equal(s.$('#cuBody').value, 'Ten wall passes.');
  assert.match(s.$('.who span').textContent, /^Soccer · GK · U10$/);
  assert.match(s.$('#cuAbout').textContent, /Soccer · GK · U10/);
});

test('source: with no signal and nothing saved, nobody is told a week will be there next time', () => {
  // A coach's page and an organizer's rosters are never kept on the phone.
  const said = read('js/init.js').match(/"You're offline, and there is no saved week[^"]*"/);
  assert.equal(said && said[0], '"You\'re offline, and there is no saved week on this device to show. The app opens by itself when your signal is back."');
});
