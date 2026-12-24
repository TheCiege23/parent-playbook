// The Growth and scan findings from the December 2026 audit, pinned by driving the real source.
//
// Each test loads the js/ files it needs into a vm context with small fakes for the database and
// the sheets, does what a family would do, and reads what they would see. The number in a test's
// name is the audit finding it covers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
// This checkout has CRLF line endings on Windows. Everything is read with LF, so the text matched
// here and the text the templates produce are the same on every machine.
const source = file => fs.readFileSync(path.join(root, 'js', file), 'utf8').replace(/\r\n/g, '\n');

// esc and H as js/core.js defines them, so these tests escape exactly the way the app does.
const CORE_HELPERS = ['esc', 'H'].map(name => {
  const line = source('core.js').split('\n').find(text => text.startsWith('const ' + name + ' = '));
  assert.ok(line, 'js/core.js should still define ' + name + ' on one line');
  return line;
}).join('\n');
const esc = vm.runInContext(CORE_HELPERS + '\n;esc', vm.createContext({}));

function load(context, files) {
  vm.runInContext(CORE_HELPERS, context, { filename: 'core.js' });
  for (const file of files) vm.runInContext(source(file), context, { filename: file });
  return context;
}

// What a person reads on screen: tags dropped, each entity decoded once as a browser does, spaces collapsed.
const shown = html => String(html).replace(/<[^>]*>/g, ' ')
  .replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[name]))
  .replace(/\s+/g, ' ').trim();

// Lets everything a click started run to its end. The fakes answer without any real waiting.
const settle = () => new Promise(resolve => setImmediate(resolve));

// The app code logs the failures these tests cause on purpose. Left on, that would bury the results.
const quiet = { ...console, error() {} };

// A stand-in for sheet(html) in js/sheets.js. It keeps the markup, hands back the elements the markup
// names by id, and records when it is closed. An element that is not in the markup is null, as in a browser.
function sheets() {
  const all = [];
  const sheet = html => {
    const nodes = {};
    const bg = {
      html, removed: false,
      querySelector(selector) {
        if (nodes[selector]) return nodes[selector];
        const id = /^#([\w-]+)$/.exec(selector);
        if (!id || !html.includes(`id="${id[1]}"`)) return null;
        return nodes[selector] = { textContent: '', innerHTML: '', value: '', disabled: false, classList: { add() {}, toggle() {} } };
      },
      querySelectorAll: () => [],
      remove() { bg.removed = true; },
    };
    all.push(bg);
    return bg;
  };
  return { sheet, all, last: () => all[all.length - 1], open: () => all.filter(bg => !bg.removed) };
}

// The outputs one body scan saves, read from the real dictionary so these tests cannot drift from it.
const BODY_LABELS = JSON.parse(vm.runInContext(source('body-outputs.js')
  + '\n;JSON.stringify(Object.fromEntries(Object.entries(BODY_OUTPUTS).map(([key, output]) => [key, output.label])))', vm.createContext({})));
const BODY_KEYS = Object.keys(BODY_LABELS);

// ===================================================================
//  GROWTH (findings 1 and 3)
// ===================================================================

// The metrics table as the database seeds it for these keys. Nothing is seeded for reaction time,
// footwork cadence or most scan outputs, which is finding 3.
const SEEDED_METRICS = () => [
  { key: 'dash_40', name: '40-yard dash', unit: 's', lower_is_better: true },
  { key: 'height', name: 'Height', unit: 'in', lower_is_better: false },
  { key: 'weight', name: 'Weight', unit: 'lb', lower_is_better: false },
];

// screenGrowth() over an in-memory database. Reads are answered in the order they ask for, a page or
// a limit at a time, and every read is recorded. `fail(read)` returns an error to answer with, or null.
function growthScreen(tables, { fail = () => null } = {}) {
  const calls = [];
  const sb = { from(table) {
    const read = { table, orders: [], range: null, limit: null, count: false, single: false };
    calls.push(read);
    const answer = () => {
      const error = fail(read);
      if (error) return { data: null, error };
      let rows = (tables[table] || []).slice();
      // The first column asked for is the most significant, as in the database.
      for (const [column, ascending] of read.orders.slice().reverse())
        rows.sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * (ascending ? 1 : -1));
      const count = rows.length;
      if (read.range) rows = rows.slice(read.range[0], read.range[1] + 1);
      if (read.limit != null) rows = rows.slice(0, read.limit);
      return { data: read.single ? rows[0] ?? null : rows, error: null, count: read.count ? count : null };
    };
    const builder = {
      select(_columns, options) { read.count = !!(options && options.count); return builder; },
      eq: () => builder,
      order(column, options) { read.orders.push([column, !(options && options.ascending === false)]); return builder; },
      limit(n) { read.limit = n; return builder; },
      range(from, to) { read.range = [from, to]; return builder; },
      maybeSingle() { read.single = true; return builder; },
      then(resolve, reject) { try { resolve(answer()); } catch (error) { reject(error); } },
    };
    return builder;
  } };
  const screen = { innerHTML: '', querySelectorAll: () => [] };
  const nodes = {}, seen = { topBar: null, rowsRead: null };
  const c = load(vm.createContext({
    console, sb,
    state: { active: { id: 'kid', first_name: 'Sam', birthdate: '2015-05-12' }, ref: { metrics: SEEDED_METRICS() }, canEdit: true, activeSportKey: null },
    logUsageEvent() {}, setAppBg() {}, bindTop() {}, bindPlaybookPath() {}, clickableCard() {}, renderApp() {}, openMarketplace() {},
    ageFrom: birthdate => birthdate ? 11 : null,
    ageBand: () => 'youth',
    fmtDate: day => day,
    topBar: label => { seen.topBar = label; return ''; },
    playbookPath: () => '',
    MARKETPLACE_ENABLED: false,
    $: selector => selector === '#screen' ? screen : (nodes[selector] ??= { setAttribute() {}, classList: { toggle() {} } }),
  }), ['body-outputs.js', 'body-insights.js', 'cdc-stature.js', 'maturity.js', 'pop-warner.js', 'screen-growth.js']);
  // The growth read is handed every measurement row the screen loaded, so it shows how many that was.
  const maturityReport = c.maturityReport;
  c.maturityReport = (athlete, rows, sport) => { seen.rowsRead = rows.length; return maturityReport(athlete, rows, sport); };
  return { c, calls, screen, seen };
}

// One row of the Measurements card, as markup.
function measurementRow(app, key) {
  const html = app.screen.innerHTML, start = html.indexOf(`<div class="mtrend" data-measure-history="${key}"`);
  assert.ok(start >= 0, 'Growth should list ' + key);
  const rest = html.slice(start + 1), end = rest.search(/<div class="mtrend"|<div class="teach"/);
  return rest.slice(0, end);
}

// One body scan as js/scan-record.js saves it: a row for every output, all on the same date.
const scanRows = (n, day) => BODY_KEYS.map((metric_key, i) => ({
  id: 'scan-' + String(n).padStart(2, '0') + '-' + String(i).padStart(2, '0'), athlete_id: 'kid', metric_key, value: 20 + i, unit: 'in',
  measured_on: day, created_at: day + 'T10:00:00Z', source: 'photo', conditions: null, scan_assessment_id: 'scan-' + n,
}));
const manyScans = count => Array.from({ length: count }, (_, n) => scanRows(n + 1, '2026-10-' + String(n + 1).padStart(2, '0'))).flat();
const byHand = (id, metric_key, value, unit, measured_on) => ({
  id, athlete_id: 'kid', metric_key, value, unit, measured_on, created_at: measured_on + 'T09:00:00Z', source: 'manual', conditions: null, scan_assessment_id: null,
});
// What a parent typed in over the year, all of it older than the scans.
const BY_HAND = () => [
  byHand('h1', 'height', 54, 'in', '2026-01-10'), byHand('d1', 'dash_40', 7.9, 's', '2026-02-01'),
  byHand('w1', 'weight', 92, 'lb', '2026-03-01'), byHand('d2', 'dash_40', 7.6, 's', '2026-04-01'),
  byHand('h2', 'height', 56, 'in', '2026-09-01'),
];

test('finding 1: readings entered by hand are still on Growth after thirty body scans', async () => {
  for (const key of ['height', 'weight', 'dash_40']) assert.ok(!BODY_KEYS.includes(key), 'a scan does not save ' + key);
  const measurements = [...manyScans(30), ...BY_HAND()];
  assert.equal(measurements.length, 30 * 25 + 5);
  const app = growthScreen({
    measurements,
    goals: [{ id: 'g1', key: 'speed', label: 'Get faster', type: 'physical', status: 'active', created_at: '2026-01-01T00:00:00Z' }],
    athlete_sports: [{ sport_key: 'football', is_primary: true, age_cutoff_md: null, pw_ball_carrier_lb: null }],
    athletes: [{ sex_at_birth: 'male', mother_height_in: 64, father_height_in: 70, birthdate: '2015-05-12' }],
  });
  await app.c.screenGrowth();

  // Every row is asked for, a page at a time, in an order that cannot shuffle same-day rows between pages.
  const reads = app.calls.filter(read => read.table === 'measurements');
  assert.deepEqual(reads.map(read => read.range), [[0, 499], [500, 999]]);
  for (const read of reads) {
    assert.deepEqual(read.orders, [['measured_on', false], ['created_at', false], ['id', false]]);
    assert.equal(read.limit, null, 'the newest 60 rows are not the whole record');
  }
  assert.equal(app.seen.rowsRead, 755);

  const html = app.screen.innerHTML, text = shown(html);
  // The dash time leads the screen, not the invitation to time a first one.
  assert.ok(html.includes('<div class="gh-num"><b>7.6</b><span>s</span></div>'), 'the latest 40-yard dash is the hero number');
  assert.ok(text.includes('0.3s faster'));
  assert.ok(!text.includes('Time one'));
  // Height for age needs the heights.
  assert.ok(text.includes('Height for age'));
  // Pop Warner needs the weight.
  assert.ok(text.includes('Pop Warner divisions') && text.includes('Pee Wee'));
  assert.ok(!text.includes('Record a weight above'));
  // "since" is the month of the first reading on record, which is the last row of the whole list.
  assert.ok(app.seen.topBar.includes('since ' + new Date('2026-01-10T00:00:00').toLocaleDateString(undefined, { month: 'long' })));
});

test('finding 1: a full page is followed by another request, and a failed page offers Retry instead of part of the record', async () => {
  const measurements = manyScans(20);
  assert.equal(measurements.length, 500);
  const full = growthScreen({ measurements });
  await full.c.screenGrowth();
  assert.deepEqual(full.calls.filter(read => read.table === 'measurements').map(read => read.range), [[0, 499], [500, 999]]);
  assert.equal(full.seen.rowsRead, 500);

  // renderApp() shows its Retry screen when a screen function rejects, so rejecting is the whole behaviour here.
  const offline = new Error('Failed to fetch');
  const broken = growthScreen({ measurements: [...measurements, ...BY_HAND()] },
    { fail: read => read.table === 'measurements' && read.range[0] === 500 ? offline : null });
  await assert.rejects(broken.c.screenGrowth(), error => error === offline);
  assert.equal(broken.screen.innerHTML, '', 'nothing is painted from the first page alone');
});

test('finding 1: the sessions line counts every session, not only the 60 it loaded', async () => {
  const sessions = Array.from({ length: 75 }, (_, i) => ({
    done_on: '2026-' + String(1 + (i % 9)).padStart(2, '0') + '-' + String(1 + (i % 28)).padStart(2, '0'), title: 'Session ' + i,
  }));
  const app = growthScreen({ sessions });
  await app.c.screenGrowth();
  assert.equal(app.calls.find(read => read.table === 'sessions').limit, 60, 'only the newest sessions are loaded');
  assert.ok(shown(app.screen.innerHTML).includes('75 sessions logged'));
});

test('finding 3: an output with no row in the metrics table gets a name a person can read, and reaction time knows lower is better', () => {
  const { c } = growthScreen({});
  // The metrics table still answers when it has the row.
  assert.equal(c.metricName('dash_40'), '40-yard dash');
  // No row: the label the app already has for that output.
  assert.equal(c.metricName('left_shoulder_hip_length'), BODY_LABELS.left_shoulder_hip_length);
  assert.equal(c.metricName('hip_width'), BODY_LABELS.hip_width);
  assert.equal(c.metricName('ear_width'), BODY_LABELS.ear_width);
  assert.equal(c.metricName('reaction_time'), 'Reaction time');
  assert.equal(c.metricName('footwork_cadence'), 'Footwork cadence');
  for (const key of [...BODY_KEYS, 'reaction_time', 'footwork_cadence', 'sitting_height']) {
    const name = c.metricName(key);
    assert.ok(name && name !== key && !name.includes('_'), key + ' must not be shown as "' + name + '"');
  }
  // Which way is better: the table answers for the metrics it lists.
  assert.equal(c.metricLowerIsBetter('dash_40'), true);
  assert.equal(c.metricLowerIsBetter('height'), false);
  // No row for reaction time: lower is better. Footwork cadence has none either, and more steps a second is better.
  assert.equal(c.metricLowerIsBetter('reaction_time'), true);
  assert.equal(c.metricLowerIsBetter('footwork_cadence'), false);
  // Once the table has a row for it, the table answers.
  c.state.ref.metrics.push({ key: 'reaction_time', name: 'Reaction', unit: 's', lower_is_better: false });
  assert.equal(c.metricName('reaction_time'), 'Reaction');
  assert.equal(c.metricLowerIsBetter('reaction_time'), false);

  // With neither label list on the page, the key is put in plain words.
  const bare = vm.createContext({ state: { ref: { metrics: [] } } });
  vm.runInContext(source('screen-growth.js'), bare, { filename: 'screen-growth.js' });
  assert.equal(bare.metricName('left_shoulder_hip_length'), 'Left shoulder hip length');
  assert.equal(bare.metricName('reaction_time'), 'Reaction time');
  assert.equal(bare.metricName(null), '');
});

test('finding 3: on Growth a faster reaction time reads as better, a slower one does not, and no row is titled with a raw key', async () => {
  const reaction = (id, value, measured_on) => ({
    id, athlete_id: 'kid', metric_key: 'reaction_time', value, unit: 's', measured_on, created_at: measured_on + 'T12:00:00Z', source: 'video', conditions: null,
  });
  const faster = growthScreen({ measurements: [reaction('r1', 0.42, '2026-08-10'), reaction('r2', 0.35, '2026-09-10'), ...scanRows(1, '2026-09-12')] });
  await faster.c.screenGrowth();
  const quick = measurementRow(faster, 'reaction_time');
  assert.ok(quick.includes('<b>Reaction time</b>'));
  assert.ok(quick.includes('▲ better') && !quick.includes('▼'), 'a faster reaction is the better one');
  // Taller always means better on the bars: the newest reading is the fastest, so it is the tallest.
  assert.ok(quick.includes('<i style="height:100%" class="on"></i>'));
  for (const key of BODY_KEYS) assert.ok(measurementRow(faster, key).includes('<b>' + esc(BODY_LABELS[key]) + '</b>'), key);
  assert.doesNotMatch(shown(faster.screen.innerHTML), /[a-z]_[a-z]/, 'no raw key is shown as text');

  const slower = growthScreen({ measurements: [reaction('r1', 0.35, '2026-08-10'), reaction('r2', 0.42, '2026-09-10')] });
  await slower.c.screenGrowth();
  const slow = measurementRow(slower, 'reaction_time');
  assert.ok(slow.includes('▼') && !slow.includes('▲ better'), 'a slower reaction is not "better"');
  assert.ok(slow.includes('<i style="height:18%" class="on"></i>'));
});

test('a child\'s height, weight and scan lengths are given as a change, never as better or worse', async () => {
  const up = growthScreen({ measurements: [
    byHand('w1', 'weight', 92, 'lb', '2026-03-01'), byHand('w2', 'weight', 95, 'lb', '2026-09-01'),
    byHand('h1', 'height', 54, 'in', '2026-01-10'), byHand('h2', 'height', 56, 'in', '2026-09-01'),
    byHand('d1', 'dash_40', 7.9, 's', '2026-02-01'), byHand('d2', 'dash_40', 7.6, 's', '2026-04-01'),
    ...scanRows(1, '2026-08-12'), ...scanRows(2, '2026-09-12'),
  ] });
  await up.c.screenGrowth();
  const weight = measurementRow(up, 'weight'), height = measurementRow(up, 'height');
  // It used to read a green "▲ better 3 lb": the metrics table has no way to say a number is neither.
  assert.ok(weight.includes('<span class="pill flat">+3 lb</span>'), weight.slice(0, 300));
  assert.ok(height.includes('<span class="pill flat">+2 in</span>'), height.slice(0, 300));
  for (const row of [weight, height]) assert.doesNotMatch(row, /better|▲|▼|pill good/);
  for (const key of BODY_KEYS) assert.doesNotMatch(measurementRow(up, key), /better|▲|▼|pill good/, key);
  // A performance reading is still judged, and still says which way.
  assert.ok(measurementRow(up, 'dash_40').includes('<span class="pill good">▲ better 0.3 s</span>'));

  const down = growthScreen({ measurements: [
    byHand('w1', 'weight', 95, 'lb', '2026-03-01'), byHand('w2', 'weight', 92.5, 'lb', '2026-09-01'),
    byHand('h1', 'height', 56, 'in', '2026-01-10'), byHand('h2', 'height', 56, 'in', '2026-09-01'),
    byHand('d1', 'dash_40', 7.6, 's', '2026-02-01'), byHand('d2', 'dash_40', 7.6, 's', '2026-04-01'),
  ] });
  await down.c.screenGrowth();
  const lost = measurementRow(down, 'weight');
  assert.ok(lost.includes('<span class="pill flat">−2.5 lb</span>'), lost.slice(0, 300));
  assert.doesNotMatch(lost, /better|▲|▼|pill good/);
  // The same number twice is no change, for a body reading and a timed one alike. It used to read "▼ 0".
  assert.ok(measurementRow(down, 'height').includes('<span class="pill flat">no change</span>'));
  assert.ok(measurementRow(down, 'dash_40').includes('<span class="pill flat">no change</span>'));
});

test('sitting height is a child\'s body too: more of it is not "better"', async () => {
  const app = growthScreen({ measurements: [byHand('s1', 'sitting_height', 30, 'in', '2026-03-01'), byHand('s2', 'sitting_height', 30.5, 'in', '2026-09-01')] });
  await app.c.screenGrowth();
  const row = measurementRow(app, 'sitting_height');
  assert.ok(row.includes('<span class="pill flat">+0.5 in</span>'), row.slice(0, 300));
  assert.doesNotMatch(row, /better|▲|▼|pill good/);
});

test('a slip put right on the same day is not a change: the reading is compared with the one before it', async () => {
  const slip = { ...byHand('slip', 'height', 95, 'in', '2026-09-01'), created_at: '2026-09-01T09:00:00Z' };
  const right = { ...byHand('right', 'height', 59, 'in', '2026-09-01'), created_at: '2026-09-01T09:01:00Z' };
  const app = growthScreen({ measurements: [byHand('before', 'height', 57, 'in', '2026-01-10'), slip, right] });
  await app.c.screenGrowth();
  const row = measurementRow(app, 'height');
  assert.ok(row.includes('<span class="pill flat">+2 in</span>'), 'it said a child had lost 36 inches: ' + row.slice(0, 300));
});

test('a height is given as it was measured, and never as twelve inches', () => {
  // 59.5 inches read 4′ 12″: the inches were rounded by themselves, after the feet had been taken off.
  const bare = vm.createContext({});
  vm.runInContext(source('screen-growth.js'), bare, { filename: 'screen-growth.js' });
  const says = value => bare.fmtMeasure('height', value, 'in');
  assert.deepEqual([54, '54', 59.5, 59.25, 60, 71.99, 71.999, 24].map(says),
    ['4′ 6″', '4′ 6″', '4′ 11.5″', '4′ 11.25″', '5′ 0″', '5′ 11.99″', '6′ 0″', '2′ 0″']);
  for (let hundredths = 2400; hundredths < 9600; hundredths++) {
    const [, feet, inches] = says(hundredths / 100).match(/^(\d+)′ ([\d.]+)″$/) || [];
    assert.ok(Number(inches) < 12, says(hundredths / 100));
    assert.equal(Math.round((feet * 12 + Number(inches)) * 100), hundredths, 'nothing is lost: ' + says(hundredths / 100));
  }
  // Anything else keeps its own number and unit.
  assert.deepEqual([bare.fmtMeasure('height', 150.5, 'cm'), bare.fmtMeasure('vertical_jump', 21.5, 'in'), bare.fmtMeasure('forty', 5.123, 's')],
    ['150.5 cm', '21.5 in', '5.12 s']);
});

test('a reading with no row in the metrics table still shows its unit beside the change', async () => {
  const reaction = (id, value, measured_on) => ({
    id, athlete_id: 'kid', metric_key: 'reaction_time', value, unit: 's', measured_on, created_at: measured_on + 'T12:00:00Z', source: 'video', conditions: null,
  });
  const app = growthScreen({ measurements: [reaction('r1', 0.42, '2026-08-10'), reaction('r2', 0.35, '2026-09-10')] });
  await app.c.screenGrowth();
  // It read "▲ better 0.07" with nothing after the number.
  assert.ok(measurementRow(app, 'reaction_time').includes('<span class="pill good">▲ better 0.07 s</span>'));
});

// ===================================================================
//  BODY INSIGHTS (findings 6 and 20)
// ===================================================================

function insights(extra = {}) {
  return load(vm.createContext({ console: quiet, ...extra }),
    ['dates.js', 'body-outputs.js', 'cdc-stature.js', 'maturity.js', 'scan-record.js', 'body-insights.js', 'assessment-report.js']);
}

test('finding 6: a measurement that was not taken again says so, on Body Insights and in the report', () => {
  const c = insights();
  const reading = (metric_key, measured_on, value) => ({ id: metric_key + ':' + measured_on, metric_key, value, unit: 'in', source: 'photo', measured_on });
  const reach = reading('standing_reach', '2026-08-01', 78);

  // The same row on both sides is not a comparison.
  const same = c.biComparison(reach, reach);
  const said = c.fmtDate;
  assert.notEqual(said('2026-08-01'), '2026-08-01');
  assert.equal(same.label, 'Not re-measured since ' + said('2026-08-01'));
  assert.equal(same.delta, null);
  // Two readings are still compared, including two that happen to be equal.
  assert.equal(c.biComparison(reading('wingspan', '2026-09-09', 63), reading('wingspan', '2026-08-01', 60)).label, '+3 in');
  const equal = c.biComparison(reading('wingspan', '2026-09-09', 60), reading('wingspan', '2026-08-01', 60));
  assert.equal(equal.label, 'No change');
  assert.equal(equal.delta, 0);

  // Wingspan was measured once, in August. Standing reach was measured again in September.
  const rows = [reading('wingspan', '2026-08-01', 60), reach, reading('standing_reach', '2026-09-09', 79)];
  const page = c.biMarkup({ first_name: 'Sam' }, rows, '2026-09-09', '2026-08-01');
  const card = name => page.split('<article class="bi-metric">').find(part => part.includes('>' + name + '<'));
  assert.ok(card('Wingspan').includes('<span class="bi-delta">Not re-measured since ' + said('2026-08-01') + '</span>'));
  assert.ok(card('Standing reach').includes('<span class="bi-delta">+1 in</span>'));
  assert.ok(!page.includes('No change'), 'nothing on the page was measured twice and found equal');

  const report = c.assessmentReport({ first_name: 'Sam' }, rows, '2026-09-09', '2026-08-01');
  assert.match(report, new RegExp('<td>Wingspan</td><td>60 in</td><td>' + said('2026-08-01') + '</td><td>[^<]*</td><td>Not re-measured since ' + said('2026-08-01') + '</td>'));
  assert.match(report, new RegExp('<td>Standing reach</td><td>79 in</td><td>' + said('2026-09-09') + '</td><td>[^<]*</td><td>\\+1 in</td>'));
  assert.doesNotMatch(report.replace(/<style>[\s\S]*?<\/style>/, ''), /\d{4}-\d{2}-\d{2}/, 'a report is read by people');
  assert.ok(!report.includes('<td>No change</td>'));
});

test('two heights exactly far enough apart count, whatever the clocks did in between', () => {
  // From January 1 to May 1, 2026 is 120 days, and one of them has 23 hours in New York. 119.96 days were not 120.
  const ask = `const vm=require('node:vm'),fs=require('node:fs'),c=vm.createContext({console});
    for(const f of ['dates.js','cdc-stature.js','maturity.js']) vm.runInContext(fs.readFileSync('js/'+f,'utf8'),c);
    const h=(on,value)=>({metric_key:'height',value,measured_on:on});
    const track=(...rows)=>c.percentileTrack(rows,'2015-03-01','male');
    console.log(JSON.stringify([new Date(2026,2,8,12).getTimezoneOffset()-new Date(2026,2,7,12).getTimezoneOffset(),
      c.growthVelocity([h('2026-05-01',57),h('2026-01-01',56)])?.days, c.growthVelocity([h('2026-04-30',57),h('2026-01-01',56)]),
      !!track(h('2026-06-30',57),h('2026-01-01',56)).prior, !!track(h('2026-06-29',57),h('2026-01-01',56)).prior]))`;
  const out = require('node:child_process').execFileSync(process.execPath, ['-e', ask], { cwd: root, encoding: 'utf8', env: { ...process.env, TZ: 'America/New_York' } });
  assert.deepEqual(JSON.parse(out), [-60, 120, null, true, false]);
});

test('finding 20: "Import a measurement" says so when the import cannot open', async () => {
  const elements = {}, host = { innerHTML: '', querySelector: selector => elements[selector] ??= {} };
  const toasts = [], reported = [];
  const table = { select() { return this; }, eq() { return this; }, order() { return this; },
    async maybeSingle() { return { data: {}, error: null }; }, async range() { return { data: [], error: null }; } };
  const c = insights({
    document: { querySelector: () => host }, sb: { from: () => table },
    state: { active: { id: 'kid', first_name: 'Sam' }, user: { id: 'parent' } },
    topBar: () => '', bindTop() {}, renderApp() {},
    toast: message => toasts.push(message), reportError: (error, where) => reported.push(where),
  });
  await c.screenBodyInsights();
  // A script run this way has no module loader, so import() rejects here, as it does for a family
  // who is offline. The click used to reject with it and nothing told them.
  await elements['#biImport'].onclick();
  assert.deepEqual(toasts, ['Could not open the import. Check your connection and try again.']);
  assert.deepEqual(reported, ['insights:import']);
});

// ===================================================================
//  SCANS (findings 7 and 13)
// ===================================================================

const KID = () => ({ id: 'kid', first_name: "O'Neil", birthdate: '2015-05-12' });
// The three answers a read of biometric_consents can give.
const OFFLINE = () => ({ data: null, error: { message: 'TypeError: Failed to fetch' } });
const ON_FILE = () => ({ data: [{ id: 'release' }], error: null });
const NOTHING_ON_FILE = () => ({ data: [], error: null });

// The body, jump, speed and sprint scans loaded together as they are on the page. `app.consent` is
// what the next read of biometric_consents answers: one of the three above, or a function of the read.
// The measuring code lives in files these tests do not load, and the screens on either side of the
// permission check are replaced, so a test can see exactly which of them was reached.
function scanApp({ canEdit = true } = {}) {
  const ui = sheets();
  const seen = { reads: [], measured: [], results: [], failures: [], releases: [], setups: [] };
  const app = { ui, seen, consent: NOTHING_ON_FILE() };
  const sb = { from(table) {
    const read = { table, filters: {} };
    const filter = (column, value) => { read.filters[column] = value; return builder; };
    const builder = {
      select: () => builder, order: () => builder, eq: filter, is: filter, gte: filter,
      limit() {
        seen.reads.push(read);
        if (table === 'measurements') return { data: [{ value: 58, measured_on: '2026-09-01', source: 'manual' }], error: null };
        return typeof app.consent === 'function' ? app.consent(read) : app.consent;
      },
    };
    return builder;
  } };
  let ids = 0;
  const measure = async input => { seen.measured.push(input.videoBlob); return { measured: true }; };
  const c = load(vm.createContext({
    console: quiet, sb, sheet: ui.sheet,
    state: { user: { id: 'parent' }, active: KID(), canEdit },
    ageFrom: birthdate => birthdate ? 11 : null,
    scanCapOk: async () => true,
    logUsageEvent() {}, renderApp() {},
    uuid: () => 'uuid-' + (++ids),
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    performance: { now: () => 1000 }, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    measureJumpFromVideo: measure, measureReactionTimeFromVideo: measure, measureFootworkCadenceFromVideo: measure, measureSprintFromVideo: measure,
    loadVideoPoseLandmarker: async () => {},
    measureBody: async input => {
      seen.measured.push(Object.keys(input.frames).length + ' photos');
      return { metrics: { wingspan: 61 }, confidence: 0.7, detail: { framesUsed: ['front', 'right', 'back', 'left'] } };
    },
    testKid: KID(), testClip: { clip: true },
  }), ['dates.js', 'scan-record.js', 'body-scan.js', 'jump-scan.js', 'speed-scan.js', 'sprint-scan.js']);
  const result = value => { seen.results.push(value); }, failed = error => { seen.failures.push(error); };
  Object.assign(c, {
    jmpResult: result, spdResult: result, sptvResult: result, bsResult: (measured, subject, record) => result(record),
    jmpFailed: failed, spdFailed: failed, sptvFailed: failed, bsFailed: failed,
    jmpConsent: () => { seen.releases.push('jump'); }, spdConsent: () => { seen.releases.push('speed'); },
    sptvConsent: () => { seen.releases.push('sprint'); }, bsConsent: () => { seen.releases.push('body'); },
    jmpPrepareEngine: () => { seen.setups.push('jump'); }, spdPrepareEngine: () => { seen.setups.push('speed'); },
    sptvSetup: () => { seen.setups.push('sprint'); }, bsPrepareEngine: () => { seen.setups.push('body'); },
  });
  app.c = c;
  app.run = code => vm.runInContext(code, c);
  app.run(`registerBodyProvider({id:'ondevice-pose',version:'1',model:'full',defaultUnit:'in',measure:input=>measureBody(input)})`);
  return app;
}

// The three video captures. `open` is the way in, `arm` puts a recorded clip in hand, `go` is the
// step that checks the permission again and then measures.
const VIDEO_SCANS = [
  { name: 'jump', held: 'JMP', go: 'jmpRun', again: '#jmpUncheckedAgain', notNow: '#jmpUncheckedNo', engine: 'JUMP_ENGINE_ID', wording: 'JUMP_POLICY_VERSION',
    open: (app, kid) => app.c.openJumpScan(kid),
    arm: `JMP.subject=testKid;JMP.videoBlob=testClip;JMP.consent=true;JMP.consentId='release'` },
  { name: 'speed', held: 'SPD', go: 'spdRun', again: '#spdUncheckedAgain', notNow: '#spdUncheckedNo', engine: 'SPD_ENGINE_ID', wording: 'SPD_POLICY_VERSION',
    open: (app, kid) => app.c.openReactionScan(kid),
    arm: `SPD.subject=testKid;SPD.mode='reaction';SPD.videoBlob=testClip;SPD.consent=true;SPD.consentId='release'` },
  { name: 'sprint', held: 'SPTV', go: 'sptvRun', again: '#sptvUncheckedAgain', notNow: '#sptvUncheckedNo', engine: 'SPRINT_ENGINE_ID', wording: 'SPRINT_POLICY_VERSION',
    open: (app, kid) => { app.c.testKid = kid; app.run('SPT.subject=testKid'); return app.c.sptvOpen(); },
    arm: `SPT.subject=testKid;SPT.distance=SPRINT_DISTANCES[0];SPTV.subject=testKid;SPTV.videoBlob=testClip;`
      + `SPTV.startPoint={x:.2,y:.5};SPTV.finishPoint={x:.8,y:.5};SPTV.consent=true;SPTV.consentId='release'` },
];
const BODY_SCAN = { name: 'body', open: (app, kid) => app.c.openBodyScan(kid) };
const ARM_BODY = `BS.subject=testKid;BS.frames={front:{},right:{},back:{},left:{}};BS.consent=true;BS.consentId='release';`
  + `BS.heightIn=58;BS.heightReference={value:58,measured_on:'2026-09-01',source:'manual'}`;
// Words that tell a family someone withdrew the permission. None of them may follow a failed read.
const SAYS_WITHDRAWN = /was stopped|withdrew|no longer active|permission changed/i;

test('finding 7: a failed permission read is told apart from "no release on file", and is never consent', async () => {
  const app = scanApp();
  // The read answers with an error, or never answers at all.
  for (const failure of [OFFLINE(), () => { throw new Error('Failed to fetch'); }]) {
    app.consent = failure;
    const check = {};
    assert.equal(await app.c.loadScanConsent('kid', 'ondevice-jump', '2026-09-08.jump.v1', check), null, 'a failed read is not a release');
    assert.equal(check.failed, true);
    // A caller that passes no check (saving, in js/scan-record.js) gets null as before, and nothing is thrown.
    assert.equal(await app.c.loadScanConsent('kid', 'ondevice-pose'), null);
  }
  // The read works and there is nothing on file: still null, and not a failure.
  app.consent = NOTHING_ON_FILE();
  const none = {};
  assert.equal(await app.c.loadScanConsent('kid', 'ondevice-jump', '2026-09-08.jump.v1', none), null);
  assert.equal(none.failed, undefined);
  // The read works and there is a release.
  app.consent = ON_FILE();
  const found = {};
  assert.equal((await app.c.loadScanConsent('kid', 'ondevice-jump', '2026-09-08.jump.v1', found)).id, 'release');
  assert.equal(found.failed, undefined);
});

test('finding 7: each capture looks for its release under its own wording, at the start and again before measuring', async () => {
  const body = scanApp(), bodyWording = body.run('SCAN_POLICY_VERSION');
  await body.c.loadScanConsent('kid', 'ondevice-pose');
  assert.equal(body.seen.reads.at(-1).filters.policy_version, bodyWording, 'the body scan wording is the default');
  assert.equal(body.seen.reads.at(-1).filters.revoked_at, null);

  for (const scan of VIDEO_SCANS) {
    const app = scanApp(), wording = app.run(scan.wording), engine = app.run(scan.engine);
    assert.notEqual(wording, bodyWording, scan.name + ' records its own wording');
    // The only release on file is the one this capture's own release screen records.
    app.consent = read => ({ error: null,
      data: read.filters.athlete_id === 'kid' && read.filters.policy_version === wording && read.filters.scan_engine === engine ? [{ id: 'release' }] : [] });
    await scan.open(app, KID());
    assert.deepEqual(app.seen.setups, [scan.name], scan.name + ' goes on to setup');
    assert.deepEqual(app.seen.releases, [], scan.name + ' does not ask for the release again');
    app.run(scan.arm);
    await app.c[scan.go]();
    assert.equal(app.seen.measured.length, 1, scan.name + ' measures under the release it recorded');
    assert.equal(app.seen.results.length, 1);
  }
});

test('finding 7: a failed read at the start says the permission could not be checked, and does not ask for the release again', async () => {
  for (const scan of [BODY_SCAN, ...VIDEO_SCANS]) {
    const app = scanApp();
    app.consent = OFFLINE();
    await scan.open(app, KID());
    const text = shown(app.ui.last().html);
    assert.match(text, /^Could not check the (scan )?permission\. Check your connection, then try again\. Nothing was (measured|recorded)\./, scan.name);
    assert.deepEqual(app.seen.releases, [], scan.name + ': a family that already agreed is not asked again');
    assert.deepEqual(app.seen.setups, [], scan.name + ': an unchecked permission does not open the camera');

    // With the read working and nothing on file, the release is what a family sees, as before.
    const first = scanApp();
    await scan.open(first, KID());
    assert.deepEqual(first.seen.releases, [scan.name]);
  }
});

test('finding 7: a failed read before measuring keeps the video, measures nothing, and offers to try again', async () => {
  for (const scan of VIDEO_SCANS) {
    const app = scanApp();
    app.run(scan.arm);
    app.consent = OFFLINE();
    await app.c[scan.go]();

    const sheet = app.ui.last(), text = shown(sheet.html);
    assert.match(text, /^Could not check the permission Nothing was measured and nothing was saved\./, scan.name);
    assert.ok(!text.includes('—'));
    for (const bg of app.ui.all) assert.doesNotMatch(shown(bg.html), SAYS_WITHDRAWN, scan.name + ': a failed read is not a withdrawal');
    assert.equal(app.seen.measured.length, 0, scan.name + ': an unchecked permission is never consent');
    assert.equal(app.run(scan.held + '.videoBlob===testClip'), true, scan.name + ': the video is kept');
    assert.equal(app.run(scan.held + '.consent'), true);

    // Still offline: trying again asks the same question and still measures nothing.
    sheet.querySelector(scan.again).onclick();
    await settle();
    assert.equal(sheet.removed, true);
    assert.equal(app.ui.open().length, 1);
    assert.match(shown(app.ui.last().html), /^Could not check the permission/);
    assert.equal(app.seen.measured.length, 0);
    assert.equal(app.run(scan.held + '.videoBlob===testClip'), true);

    // Back online with the release still on file: the same video is measured, once.
    app.consent = ON_FILE();
    app.ui.last().querySelector(scan.again).onclick();
    await settle();
    assert.deepEqual(app.seen.measured, [app.c.testClip], scan.name);
    assert.equal(app.seen.results.length, 1);
    assert.equal(app.run(scan.held + '.videoBlob'), null, 'the video is discarded once it has been measured');
    assert.equal(app.ui.open().length, 0);

    // Not now (or closing the sheet any other way) discards the video like every other way out.
    const leaving = scanApp();
    leaving.run(scan.arm);
    leaving.consent = OFFLINE();
    await leaving.c[scan.go]();
    leaving.ui.last().querySelector(scan.notNow).onclick();
    assert.equal(leaving.run(scan.held + '.videoBlob'), null);
    assert.equal(leaving.run(scan.held + '.consent'), false);
    assert.equal(leaving.ui.open().length, 0);
    assert.equal(leaving.seen.measured.length, 0);
  }
});

test('finding 7: a release that really was withdrawn still stops the capture and discards the video', async () => {
  for (const scan of VIDEO_SCANS) {
    const app = scanApp();
    app.run(scan.arm);
    app.consent = NOTHING_ON_FILE();
    await app.c[scan.go]();
    assert.match(shown(app.ui.last().html), /This capture was stopped\./, scan.name);
    assert.equal(app.run(scan.held + '.videoBlob'), null);
    assert.equal(app.run(scan.held + '.consent'), false);
    assert.equal(app.seen.measured.length, 0);
  }
});

// The real failure screen of the video sprint, put back over the recorder scanApp() installs.
function realSprintFailure(app) {
  const src = source('sprint-scan.js'), from = src.indexOf('function sptvFailed(err){'), to = src.indexOf('function sptvResult(result){');
  assert.ok(from !== -1 && to > from, 'missing: sptvFailed');
  app.run(src.slice(from, to));
}

test('a video sprint that fails to measure is discarded as its screen says, and trying again reads the permission again', async () => {
  // The measuring model does not load: nothing is measured, and the video and both marks are let go.
  const app = scanApp();
  realSprintFailure(app);
  app.c.loadVideoPoseLandmarker = async () => { throw new Error('model did not load'); };
  app.run(VIDEO_SCANS[2].arm);
  app.consent = ON_FILE();
  await app.c.sptvRun();
  const failed = app.ui.last();
  assert.match(shown(failed.html), /The video has been discarded and nothing was saved\./);
  assert.equal(app.run('SPTV.videoBlob'), null, 'it used to stay in memory after this screen said it was gone');
  assert.equal(app.run('SPTV.startPoint===null&&SPTV.finishPoint===null'), true);
  assert.equal(app.seen.measured.length, 0);

  // Try again goes back through the permission check, then to the course setup with the permission on record.
  const readsBefore = app.seen.reads.length;
  failed.querySelector('#sptvFRetry').onclick();
  await settle();
  assert.equal(app.seen.reads.length, readsBefore + 1, 'the release is read again');
  assert.deepEqual(app.seen.setups, ['sprint']);
  assert.equal(app.run('SPTV.consent'), true);

  // So the second recording is measured. It used to be refused as "no longer active" every time.
  app.c.loadVideoPoseLandmarker = async () => {};
  app.run('SPTV.videoBlob=testClip;SPTV.startPoint={x:.2,y:.5};SPTV.finishPoint={x:.8,y:.5}');
  await app.c.sptvRun();
  assert.deepEqual(app.seen.measured, [app.c.testClip]);
  assert.equal(app.seen.results.length, 1);
  for (const bg of app.ui.all) assert.doesNotMatch(shown(bg.html), SAYS_WITHDRAWN);

  // A release withdrawn between the two tries is still honoured: Try again shows the release, not the setup.
  const gone = scanApp();
  realSprintFailure(gone);
  gone.run(VIDEO_SCANS[2].arm);
  gone.consent = ON_FILE();
  gone.c.measureSprintFromVideo = async () => { throw new Error('no_pose'); };
  await gone.c.sptvRun();
  gone.consent = NOTHING_ON_FILE();
  gone.ui.last().querySelector('#sptvFRetry').onclick();
  await settle();
  assert.deepEqual(gone.seen.setups, []);
  assert.deepEqual(gone.seen.releases, ['sprint']);
  assert.equal(gone.run('SPTV.consent'), false);
});

test('finding 7: the body scan keeps its photos when the permission cannot be read, and measures nothing', async () => {
  const app = scanApp();
  app.run(ARM_BODY);
  app.consent = OFFLINE();
  await app.c.bsRun();

  const sheet = app.ui.last(), text = shown(sheet.html);
  assert.match(text, /^Could not check the scan permission No measurement was kept and nothing was saved\./);
  assert.ok(!text.includes('—'));
  for (const bg of app.ui.all) assert.doesNotMatch(shown(bg.html), SAYS_WITHDRAWN);
  assert.equal(app.seen.measured.length, 0, 'an unchecked permission is never consent');
  assert.equal(app.run('Object.keys(BS.frames).length'), 4, 'the four photos are kept');
  assert.equal(app.run('BS.consent'), true);

  // Back online with the release on file: the same photos are measured and then discarded.
  app.consent = ON_FILE();
  sheet.querySelector('#bsUncheckedAgain').onclick();
  await settle();
  assert.deepEqual(app.seen.measured, ['4 photos']);
  assert.equal(app.seen.results.length, 1);
  assert.equal(app.seen.results[0].meta.consent_id, 'release');
  assert.equal(app.run('Object.keys(BS.frames).length'), 0);

  // Not now discards the photos.
  const leaving = scanApp();
  leaving.run(ARM_BODY);
  leaving.consent = OFFLINE();
  await leaving.c.bsRun();
  leaving.ui.last().querySelector('#bsUncheckedNo').onclick();
  assert.equal(leaving.run('Object.keys(BS.frames).length'), 0);
  assert.equal(leaving.run('BS.consent'), false);
  assert.equal(leaving.seen.measured.length, 0);

  // A release that really is gone still ends the scan and discards the photos.
  const withdrawn = scanApp();
  withdrawn.run(ARM_BODY);
  await withdrawn.c.bsRun();
  assert.match(shown(withdrawn.ui.last().html), /This scan was stopped\./);
  assert.equal(withdrawn.run('Object.keys(BS.frames).length'), 0);
  assert.equal(withdrawn.seen.measured.length, 0);
});

test('a body scan closed while its permission is being checked is just closed', async () => {
  const app = scanApp();
  app.run(ARM_BODY);
  let answer;
  app.consent = () => new Promise(resolve => { answer = resolve; });
  const run = app.c.bsRun();
  await settle();
  app.ui.last().remove();
  answer(ON_FILE());
  await run;
  // It said "The permission covering this scan is no longer active", which nobody had withdrawn.
  assert.deepEqual(app.ui.open().map(bg => shown(bg.html)), []);
  assert.equal(app.ui.all.length, 1, 'and no other sheet came up on the way');
  assert.equal(app.seen.measured.length, 0);
  assert.equal(app.run('Object.keys(BS.frames).length'), 0, 'the photos are gone with it');
});

test('finding 7: a failed read while a photo is reviewed, or during the optional 3D step, keeps the photos and shows no result', async () => {
  // Review of one photo: it is not accepted, the earlier photo stays, and nothing says "withdrawn".
  const review = scanApp();
  review.run(`BS.subject=testKid;BS.frames={front:{}};BS.consent=true;BS.consentId='release'`);
  review.consent = OFFLINE();
  await review.c.bsReview(1, { photo: true });
  const sheet = review.ui.last();
  assert.match(sheet.querySelector('#bsPhotoCheck').textContent, /^Could not check the scan permission, so this photo has not been checked or accepted\./);
  assert.equal(sheet.removed, false);
  sheet.querySelector('#bsUse').onclick();
  assert.equal(review.run('Object.keys(BS.frames).join()'), 'front', 'the unchecked photo is not accepted, the earlier one is kept');
  assert.equal(review.run('BS.consent'), true);
  for (const bg of review.ui.all) assert.doesNotMatch(shown(bg.html), SAYS_WITHDRAWN);

  // The 3D step checks the permission again. The connection drops between measuring and that check.
  const surface = scanApp();
  surface.run(ARM_BODY + ';BS.surfaceRequested=true');
  surface.consent = ON_FILE();
  surface.c.bsReviewSurface = async options => {
    surface.consent = OFFLINE();
    assert.equal(await options.authorize(), false, 'an unchecked permission does not authorize the 3D step');
    throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
  };
  await surface.c.bsRun();
  assert.match(shown(surface.ui.last().html), /^Could not check the scan permission No measurement was kept and nothing was saved\./);
  assert.equal(surface.seen.results.length, 0, 'no result is shown');
  assert.equal(surface.run('Object.keys(BS.frames).length'), 4, 'the photos are kept for another try');
});

test('finding 13: a name with an apostrophe reads as written on the sheets that say a scan cannot start', async () => {
  const starts = [
    ['body scan', (app, kid) => app.c.openBodyScan(kid)],
    ['jump', (app, kid) => app.c.openJumpScan(kid)],
    ['reaction', (app, kid) => app.c.openReactionScan(kid)],
    ['sprint', (app, kid) => app.c.openSprintScan(kid)],
  ];
  for (const [name, start] of starts) {
    // Someone with family view: the sheet names the child.
    const viewer = scanApp({ canEdit: false });
    await start(viewer, KID());
    const html = viewer.ui.last().html;
    assert.ok(shown(html).includes("You have view access to O'Neil, which does not include this."), name + ': ' + shown(html));
    assert.ok(html.includes('O&#39;Neil') && !html.includes('&amp;'), name + ': escaped once, not twice');

    // Escaped once is still escaped. A name is never markup.
    const markup = scanApp({ canEdit: false });
    await start(markup, { ...KID(), first_name: '<img src=x onerror=alert(1)>' });
    assert.ok(!markup.ui.last().html.includes('<img'), name);
    assert.ok(shown(markup.ui.last().html).includes('You have view access to <img src=x onerror=alert(1)>,'), name);
  }

  // No date of birth on file: the sheet asks for it by name.
  const needDob = [...starts.slice(0, 3), ['sprint video', VIDEO_SCANS[2].open]];
  for (const [name, start] of needDob) {
    const app = scanApp();
    await start(app, { id: 'kid', first_name: "O'Neil" });
    const html = app.ui.last().html;
    assert.ok(shown(html).includes("Add O'Neil date of birth in Edit, then come back"), name + ': ' + shown(html));
    assert.ok(html.includes('O&#39;Neil') && !html.includes('&amp;'), name + ': escaped once, not twice');
  }
});

test('finding 13: the stopwatch label is set as text and shows the name as written', () => {
  const app = scanApp();
  app.run('SPT.subject=testKid;SPT.distance=SPRINT_DISTANCES[0]');
  app.c.sptTimer();
  const sheet = app.ui.last();
  // In the markup the name is escaped, once.
  assert.ok(sheet.html.includes('Tap when O&#39;Neil takes off'));
  // The first tap changes the label through textContent, which shows its text exactly as given.
  sheet.querySelector('#sptBtn').onclick();
  assert.equal(sheet.querySelector('#sptLabel').textContent, "Tap when O'Neil crosses the line");
});

// ===================================================================
//  THE GROWTH READ (findings 12 and 15)
// ===================================================================

test('finding 15: the ends of the height chart read as 1 and 99 out of every 100', () => {
  const c = load(vm.createContext({ console }), ['cdc-stature.js', 'maturity.js']);
  const card = (pct, sex) => shown(c.growthCard({ track: { latest: { pct }, prior: null, crossed: null }, sex }, { first_name: 'Sam' }));

  const top = card(99.7, 'male');
  assert.ok(top.includes('above the 99th percentile'));
  assert.ok(top.includes('Taller than about 99 out of every 100 boys the same age'), top);
  const bottom = card(0.2, 'female');
  assert.ok(bottom.includes('below the 1st percentile'));
  assert.ok(bottom.includes('Taller than about 1 out of every 100 girls the same age'), bottom);
  // Everything in between is the rounded number, as before.
  assert.ok(card(62.4, 'female').includes('Taller than about 62 out of every 100 girls'));
  assert.ok(card(1.4, 'male').includes('Taller than about 1 out of every 100 boys'));
  for (const text of [top, bottom]) assert.doesNotMatch(text, /about (0|100) out of every 100/);

  // What a screen reader is told about the curve.
  const label = pct => /aria-label="([^"]*)"/.exec(c.pctCurveSVG(pct))[1];
  assert.equal(label(22), 'Height for age, 22nd percentile on a normal distribution');
  assert.equal(label(51.2), 'Height for age, 51st percentile on a normal distribution');
  assert.equal(label(99.9), 'Height for age, above the 99th percentile on a normal distribution');
  assert.equal(label(0.1), 'Height for age, below the 1st percentile on a normal distribution');
});

test('finding 15: a move to or from the end of the chart reads as a sentence', () => {
  const c = load(vm.createContext({ console }), ['cdc-stature.js', 'maturity.js']);
  const moved = (from, to) => shown(c.growthCard({ sex: 'male',
    track: { latest: { pct: to }, prior: { pct: from }, crossed: { delta: to - from, dir: to > from ? 'up' : 'down', months: 8 } } }, { first_name: 'Sam' }));

  assert.ok(moved(0.3, 14.2).includes('Sam has moved from below the 1st to the 14th.'));
  assert.ok(moved(80.4, 99.8).includes('Sam has moved from the 80th to above the 99th.'));
  assert.ok(moved(60.2, 25.1).includes('Sam has moved from the 60th to the 25th.'));
  for (const text of [moved(0.3, 14.2), moved(80.4, 99.8), moved(14.2, 0.3), moved(99.8, 80.4)]) assert.doesNotMatch(text, /the (below|above)/);
});

// The growth sheet, opened and ready to fill in. `refuse` names a table whose write the database rejects.
function growthSheet({ refuse = null } = {}) {
  const ui = sheets(), writes = [], seen = { saved: 0 };
  const sb = { from(table) {
    const write = (kind, values) => {
      const builder = { eq: () => builder,
        then(resolve) { writes.push({ kind, table, values }); resolve({ error: refuse === table ? { message: 'refused' } : null }); } };
      return builder;
    };
    return { update: values => write('update', values), insert: values => write('insert', values) };
  } };
  const c = load(vm.createContext({
    console: quiet, sb, sheet: ui.sheet, todayISO: () => '2026-12-23', renderApp() {},
    state: { active: { id: 'kid', first_name: 'Sam' }, user: { id: 'parent' } },
  }), ['cdc-stature.js', 'maturity.js']);
  c.openGrowthInputs({}, { sport_key: 'football', age_cutoff_md: null }, () => { seen.saved++; });
  const bg = ui.last(), button = bg.querySelector('#gxSave');
  return { bg, button, writes, seen,
    fill(values) { for (const [id, value] of Object.entries(values)) bg.querySelector(id).value = value; },
    save: () => button.onclick({ target: button }),
    error: () => bg.querySelector('#gxErr').textContent };
}

test('finding 12: the growth sheet says what did not save, and stays open', async () => {
  // A height that is not a number is said so before anything is written.
  const typed = growthSheet();
  typed.fill({ '#gxM': '64', '#gxF': '70', '#gxH': '4 ft 2' });
  await typed.save();
  assert.equal(typed.error(), 'Heights need to be numbers, in inches.');
  assert.equal(typed.writes.length, 0);
  assert.equal(typed.bg.removed, false);
  assert.equal(typed.seen.saved, 0);

  // A height outside the range is refused before the parents' heights are written.
  const tiny = growthSheet();
  tiny.fill({ '#gxM': '64', '#gxF': '70', '#gxH': '10' });
  await tiny.save();
  assert.match(tiny.error(), /^That height looks off/);
  assert.equal(tiny.writes.length, 0);

  // The height is refused by the database.
  const height = growthSheet({ refuse: 'measurements' });
  height.fill({ '#gxM': '64', '#gxF': '70', '#gxH': '50', '#gxC': '08-01' });
  await height.save();
  assert.equal(height.error(), 'Could not save the height. refused');
  assert.equal(height.bg.removed, false, 'the sheet stays open');
  assert.equal(height.seen.saved, 0);
  assert.equal(height.button.disabled, false);
  assert.equal(height.button.innerHTML, 'Save');

  // The cut-off is refused. The height has not been added yet, so saving again cannot add it twice.
  const cutoff = growthSheet({ refuse: 'athlete_sports' });
  cutoff.fill({ '#gxH': '50', '#gxC': '08-01' });
  await cutoff.save();
  assert.equal(cutoff.error(), 'Could not save the league cut-off. refused');
  assert.ok(!cutoff.writes.some(write => write.kind === 'insert'));
  assert.equal(cutoff.bg.removed, false);
  assert.equal(cutoff.seen.saved, 0);

  // Everything saves: the sheet closes.
  const fine = growthSheet();
  fine.fill({ '#gxM': '64', '#gxF': '70', '#gxH': '50', '#gxC': '08-01' });
  await fine.save();
  assert.equal(fine.error(), '');
  assert.equal(fine.bg.removed, true);
  assert.equal(fine.seen.saved, 1);
  assert.deepEqual(fine.writes.map(write => write.kind + ' ' + write.table), ['update athletes', 'update athlete_sports', 'insert measurements']);
  const row = fine.writes[2].values;
  assert.deepEqual([row.athlete_id, row.metric_key, row.value, row.unit, row.measured_on, row.source], ['kid', 'height', 50, 'in', '2026-12-23', 'manual']);
});

// ===================================================================
//  THE SCAN SCREEN (finding 19)
// ===================================================================

// screenScan() over an in-memory database. `fail(read)` returns an error to answer that read with, or null.
function scanScreen(tables, fail = () => null) {
  const screen = { innerHTML: '' }, nodes = {};
  const sb = { from(table) {
    const read = { table, eq: {}, within: null, empty: [] };
    const builder = {
      select: () => builder, order: () => builder, limit: () => builder,
      eq(column, value) { read.eq[column] = value; return builder; },
      in(column, values) { read.within = [column, values]; return builder; },
      is(column) { read.empty.push(column); return builder; },
      then(resolve) {
        const error = fail(read);
        if (error) return resolve({ data: null, error });
        resolve({ error: null, data: (tables[table] || []).filter(row => Object.entries(read.eq).every(([column, value]) => row[column] === value)
          && (!read.within || read.within[1].includes(row[read.within[0]])) && read.empty.every(column => row[column] == null)) });
      },
    };
    return builder;
  } };
  const c = load(vm.createContext({
    console: quiet, sb,
    state: { active: { id: 'kid', first_name: 'Sam', birthdate: '2015-05-12' }, canEdit: true },
    logUsageEvent() {}, bindTop() {}, bindPlaybookPath() {}, renderApp() {},
    ageFrom: () => 11, topBar: () => '', playbookPath: () => '', fmtDate: day => day,
    metricName: key => key, fmtMeasure: (key, value, unit) => value + ' ' + unit,
    $: selector => selector === '#screen' ? screen : (nodes[selector] ??= {}),
    document: { querySelectorAll: () => [] },
  }), ['screen-scan.js']);
  return { c, screen };
}

test('finding 19: the Scan screen offers Retry when a read fails, and still asks for a height when there is none', async () => {
  const height = byHand('h1', 'height', 56, 'in', '2026-09-01');
  const offline = new Error('Failed to fetch');

  // The height read fails. Rejecting is what makes renderApp() show Retry; nothing is painted first.
  const noHeightRead = scanScreen({ measurements: [height] }, read => read.eq.metric_key === 'height' ? offline : null);
  await assert.rejects(noHeightRead.c.screenScan(), error => error === offline);
  assert.equal(noHeightRead.screen.innerHTML, '', 'a height on file is not reported as missing');

  // The read behind "Recent scans" fails.
  const noRecentRead = scanScreen({ measurements: [height] }, read => read.table === 'measurements' && read.within ? offline : null);
  await assert.rejects(noRecentRead.c.screenScan(), error => error === offline);
  assert.equal(noRecentRead.screen.innerHTML, '');

  // Both reads work.
  const ready = scanScreen({ measurements: [height] });
  await ready.c.screenScan();
  assert.ok(shown(ready.screen.innerHTML).includes('Height on file'));

  // No height really is on file: the screen says to add one, as before.
  const none = scanScreen({ measurements: [] });
  await none.c.screenScan();
  assert.ok(shown(none.screen.innerHTML).includes('Add a measured height in Growth before scanning'));

  // A database without the scan-records table answers that one read with an error. The screen still opens.
  const older = scanScreen({ measurements: [height] }, read => read.table === 'body_scan_assessments' ? { message: 'relation does not exist' } : null);
  await older.c.screenScan();
  assert.ok(shown(older.screen.innerHTML).includes('Height on file'));
});
