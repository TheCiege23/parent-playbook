// Run a practice: a roster owner's plan for a group of young children. The content rules in the header of
// js/coach-practice.js are product commitments, so they are held here rather than left to review.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const base = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(base, f), 'utf8');

function context(extra = {}) {
  const ctx = vm.createContext({ console, Number, Math, String, Date, JSON, Set, Map, Array, Object, isNaN, parseInt, parseFloat,
    H: (s, ...v) => s.reduce((a, x, i) => a + x + (v[i] ?? ''), ''),
    esc: v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    DAY_LABELS: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], ...extra });
  vm.runInContext(read('js/coach-practice.js'), ctx);
  // const declarations are not properties of the context object; read them through the script scope.
  ctx.get = name => vm.runInContext(name, ctx);
  return ctx;
}

const ctx = context();
const DRILLS = ctx.get('CP_DRILLS'), SKILLS = ctx.get('CP_SKILLS'), NOTES = ctx.get('CP_NOTES'), EQUIPMENT = ctx.get('CP_EQUIPMENT');

test('every drill is written for a group and is complete', () => {
  const ids = new Set();
  for (const d of DRILLS) {
    assert.ok(!ids.has(d.id), 'duplicate id ' + d.id); ids.add(d.id);
    for (const field of ['title', 'kids', 'need', 'say', 'watch', 'easier', 'harder']) assert.ok(String(d[field] || '').trim().length > 2, d.id + ' ' + field);
    assert.ok(Array.isArray(d.how) && d.how.length >= 2 && d.how.length <= 5, d.id + ' steps');
    assert.ok(d.minutes >= 3 && d.minutes <= 13, d.id + ' minutes');
    assert.ok(d.say.length <= 60, d.id + ' cue is one short line');
  }
});

test('basketball has a warm-up and at least four drills for each skill the coach asked for', () => {
  assert.deepEqual([...SKILLS], ['dribbling', 'passing', 'shooting', 'defense']);
  for (const cat of SKILLS) assert.ok(ctx.cpDrillsFor('basketball', cat).length >= 4, cat);
  assert.ok(ctx.cpDrillsFor('basketball', 'warmup').length >= 4);
  assert.ok(ctx.cpDrillsFor('basketball', 'game').length >= 3);
  assert.ok(ctx.cpDrillsFor('basketball', 'cooldown').length >= 2);
});

test('nobody sits out and nothing is a punishment', () => {
  // What a coach is told to DO: the steps, the cue and both variations. The "watch for" line is where a drill
  // warns against these things, and the notes state the rule, so neither is searched for the instruction.
  for (const d of DRILLS) {
    const doing = [...d.how, d.say, d.easier, d.harder].join(' ');
    assert.doesNotMatch(doing, /\b(sits?|sitting) (out|down)\b|\bis out\b(?!\.)|\beliminated\b|\blast one standing\b/i, d.id);
    assert.doesNotMatch(doing, /\blaps?\b/i, d.id);
  }
  // Never, anywhere: conditioning as a consequence, loading, or anything about a child's body or food.
  const all = JSON.stringify(Array.from(DRILLS)) + JSON.stringify(Array.from(NOTES));
  assert.doesNotMatch(all, /push-?ups?|sit-?ups?|burpees?|suicides?|sprints?|\bloser|\bweights?\b|\bdiet|\bcalories|\bfat\b/i);
  assert.match(all, /Nobody is out/);
  assert.match(all, /No elimination games and no laps/);
});

test('a 45 minute practice is warm-up, two skills, water, a game and a cool-down', () => {
  const p = ctx.cpBuildPractice({ sportKey: 'basketball', number: 0, minutes: 45 });
  assert.deepEqual(Array.from(p.blocks, b => b.cat), ['warmup', 'dribbling', 'passing', 'water', 'game', 'cooldown']);
  assert.equal(p.total, 45);
  assert.equal(p.blocks.find(b => b.cat === 'water').drill, null);
});

test('a 60 minute practice adds a third skill and still adds up', () => {
  for (let n = 0; n < 12; n++) {
    const p = ctx.cpBuildPractice({ sportKey: 'basketball', number: n, minutes: 60 });
    assert.equal(p.total, 60, 'practice ' + n);
    const skills = p.blocks.filter(b => SKILLS.includes(b.cat)).map(b => b.cat);
    assert.equal(skills.length, 3); assert.equal(new Set(skills).size, 3, 'practice ' + n);
  }
});

test('the same practice number always gives the same plan, and no drill repeats inside one', () => {
  for (let n = 0; n < 16; n++) for (const minutes of [45, 60]) {
    const a = ctx.cpBuildPractice({ sportKey: 'basketball', number: n, minutes }), b = ctx.cpBuildPractice({ sportKey: 'basketball', number: n, minutes });
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    const ids = a.blocks.filter(x => x.drill).map(x => x.drill.id);
    assert.equal(new Set(ids).size, ids.length, 'practice ' + n);
  }
});

test('four practices in a row cover all four skills twice, with fresh drills the next time round', () => {
  const seen = {};
  for (let n = 0; n < 4; n++) for (const b of ctx.cpBuildPractice({ sportKey: 'basketball', number: n, minutes: 45 }).blocks) if (SKILLS.includes(b.cat)) seen[b.cat] = (seen[b.cat] || 0) + 1;
  assert.deepEqual(seen, { dribbling: 2, passing: 2, shooting: 2, defense: 2 });
  const first = ctx.cpBuildPractice({ sportKey: 'basketball', number: 0, minutes: 45 }), again = ctx.cpBuildPractice({ sportKey: 'basketball', number: 4, minutes: 45 });
  assert.deepEqual(first.blocks.map(b => b.cat), again.blocks.map(b => b.cat));
  assert.notEqual(first.blocks[1].drill.id, again.blocks[1].drill.id);
});

test('a focus takes the first skill slot without repeating itself', () => {
  for (const focus of SKILLS) for (let n = 0; n < 8; n++) {
    const p = ctx.cpBuildPractice({ sportKey: 'basketball', number: n, minutes: 60, focus });
    const skills = p.blocks.filter(b => SKILLS.includes(b.cat)).map(b => b.cat);
    assert.equal(skills[0], focus); assert.equal(new Set(skills).size, 3);
    assert.equal(p.total, 60);
  }
  assert.equal(ctx.cpBuildPractice({ sportKey: 'basketball', number: 0, focus: 'tackling' }).focus, null);
});

test('a sport with no skill drills still gets a full plan, and says so', () => {
  for (const minutes of [45, 60]) {
    const p = ctx.cpBuildPractice({ sportKey: 'soccer', number: 3, minutes });
    assert.equal(p.hasSkills, false);
    assert.equal(p.total, minutes);
    assert.ok(p.blocks.every(b => !b.drill || b.drill.sport === null), 'no basketball drill on a soccer plan');
    const ids = p.blocks.filter(b => b.drill).map(b => b.drill.id);
    assert.equal(new Set(ids).size, ids.length);
  }
});

test('the practice number follows the roster week and its practice days', () => {
  const at = (y, m, d) => new Date(y, m - 1, d, 12);
  const team = { practice_days: [1, 3], created_at: 'x' };               // Tuesday and Thursday
  const c = context({ weeksSince: () => 2 });
  assert.equal(c.cpPracticeNumber(team, at(2026, 12, 14)), 4);           // Monday: Tuesday's is coming up
  assert.equal(c.cpPracticeNumber(team, at(2026, 12, 15)), 4);           // Tuesday
  assert.equal(c.cpPracticeNumber(team, at(2026, 12, 16)), 4);           // Wednesday: still Tuesday's
  assert.equal(c.cpPracticeNumber(team, at(2026, 12, 17)), 5);           // Thursday
  assert.equal(c.cpPracticeNumber(team, at(2026, 12, 20)), 5);           // Sunday
  assert.equal(c.cpPracticeNumber({ practice_days: null }, at(2026, 12, 16)), 2);   // no days set: one a week
});

test('nothing claims a source it does not have', () => {
  for (const d of DRILLS) for (const key of Object.keys(d)) assert.doesNotMatch(key, /source/i, d.id);
  assert.match(ctx.get('CP_LIBRARY_NOTE'), /not attributed to an outside source/);
  assert.equal(EQUIPMENT.sport, 'basketball');
  assert.match(EQUIPMENT.source_name, /USA Basketball/);
  assert.match(EQUIPMENT.source_url, /^https:\/\/www\.nba\.com\//);
  assert.match(EQUIPMENT.note, /Recommendations, not rules/);
  assert.equal(ctx.cpEquipmentHTML('soccer'), '');
  assert.match(ctx.cpEquipmentHTML('basketball'), /rel="noopener noreferrer"/);
});

test('drill text is escaped when rendered', () => {
  const html = ctx.cpDrillHTML({ id: 'x', cat: 'game', title: '<b>x</b>', minutes: 5, kids: 'a', need: 'b', how: ['<i>'], say: 's', watch: 'w', easier: 'e', harder: 'h' }, false);
  assert.doesNotMatch(html, /<b>x<\/b>|<i>/);
  assert.match(html, /&lt;b&gt;x/);
});

// ---- the kids who came and the balls in the bag ----
const SETUP = ctx.get('CP_SETUP');
const drill = id => Array.from(DRILLS).find(d => d.id === id);
const line = (id, kids, balls) => ctx.cpTodayLine(drill(id), kids, balls);

test('every drill has a setup, and every setup belongs to a drill', () => {
  assert.deepEqual(Object.keys(SETUP).sort(), Array.from(DRILLS, d => d.id).sort());
  for (const d of DRILLS) if (SETUP[d.id].use === 'each') assert.ok(SETUP[d.id].share.length > 20, d.id + ' says what the waiting child does');
});

test('fourteen kids and six balls: the case that started this', () => {
  assert.equal(line('wu-animals', 14, 6), 'No ball needed. All 14 go at once.');
  assert.match(line('dr-everybody', 14, 6), /^4 pairs and 2 threes, one ball per group\. Whoever is waiting holds up fingers/);
  assert.match(line('pa-partner', 14, 6), /^4 pairs and 2 threes, one ball each\. In a three, pass around the triangle\.$/);
  assert.equal(line('de-mirror', 14, 6), 'No ball needed. 7 pairs.');
  assert.equal(line('ga-three', 14, 6), '2 games at once: 2 teams of 3 and 2 teams of 4. Everyone plays.');
  assert.match(line('dr-sharks', 14, 6), /^2 sharks\. The other 12 are minnows and cross in waves of 6/);
  assert.match(line('dr-tag', 14, 6), /^Two halves of 7\. One half plays in the box, 5 dribblers and 2 taggers, while the other half does Stance and slide/);
  assert.equal(line('ga-numbers', 14, 6), 'Two teams, 7 and 7, with one ball.');
});

test('a split always accounts for every child', () => {
  for (let kids = 1; kids <= 30; kids++) for (let groups = 1; groups <= 12; groups++) {
    const text = ctx.cpSplit(kids, groups);
    const total = text.split(' and ').reduce((sum, part) => {
      const count = Number(part.match(/^(\d+)/)[1]);
      const size = /alone/.test(part) ? 1 : /pair/.test(part) ? 2 : /three/.test(part) ? 3 : Number(part.match(/of (\d+)/)[1]);
      return sum + count * size;
    }, 0);
    assert.equal(total, kids, kids + ' into ' + groups + ': ' + text);
  }
  assert.equal(ctx.cpSplit(14, 6), '4 pairs and 2 threes');
  assert.equal(ctx.cpSplit(18, 6), '6 threes');
  assert.equal(ctx.cpSplit(14, 4, true), '2 teams of 3 and 2 teams of 4');
});

test('every drill gives a usable line for any turnout and any number of balls', () => {
  for (const d of DRILLS) for (let kids = 1; kids <= 24; kids++) for (const balls of [null, 0, 1, 2, 3, 6, 12, 24]) {
    const text = ctx.cpTodayLine(d, kids, balls);
    assert.ok(text.length > 10, d.id + ' ' + kids + '/' + balls);
    assert.doesNotMatch(text, /undefined|NaN|null|Infinity|\b0 (pairs|threes|groups|teams|dribblers|taggers|minnows)|-\d/, d.id + ' ' + kids + '/' + balls + ': ' + text);
    assert.doesNotMatch(text, /\b1 (pairs|threes|groups|teams|dribblers|taggers|games|balls)\b/, d.id + ' ' + kids + '/' + balls + ': ' + text);
    // Nobody is left standing around: no line parks children on the side for the length of a drill.
    assert.doesNotMatch(text, /sit|watch(?!ing)|wait on the side|the rest wait/i, text);
  }
});

test('with enough balls, or none said, a ball-each drill stays a ball each', () => {
  assert.equal(line('dr-everybody', 14, 14), 'A ball each. All 14 go at once.');
  assert.equal(line('dr-everybody', 14, null), 'A ball each. All 14 go at once.');
  assert.equal(line('dr-everybody', 14, ''), 'A ball each. All 14 go at once.');
  assert.equal(line('ga-treasure', 14, null), '2 teams of 3 and 2 teams of 4, with every ball you have in the middle.');
});

test('with no balls, ball drills say so and no-ball drills carry on', () => {
  assert.match(line('pa-partner', 14, 0), /needs a ball/);
  assert.equal(line('de-stance', 14, 0), 'No ball needed. All 14 go at once.');
  assert.match(line('ga-treasure', 12, 2), /Too few balls/);
  assert.match(line('dr-sharks', 12, 2), /Too few balls/);
});

test('there is no line until the coach says how many came, and odd input is ignored', () => {
  for (const kids of [null, '', 0, -3, 'lots', undefined]) assert.equal(line('pa-partner', kids, 6), '');
  assert.equal(ctx.cpCount('14', 60), 14);
  assert.equal(ctx.cpCount('14.9', 60), 14);
  assert.equal(ctx.cpCount(500, 60), 60);
  assert.equal(ctx.cpCount(-1, 60), null);
  assert.equal(ctx.cpCount('', 60), null);
});

test('the counts are remembered per roster on the device, and a broken store is survived', () => {
  const store = new Map();
  const c = context({ localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, v) } });
  assert.deepEqual({ ...c.cpRecall('t1') }, { kids: null, balls: null });
  c.cpRemember('t1', 14, 6);
  assert.deepEqual({ ...c.cpRecall('t1') }, { kids: 14, balls: 6 });
  assert.deepEqual({ ...c.cpRecall('t2') }, { kids: null, balls: null });
  assert.deepEqual([...store.keys()], ['pp_cp_t1']);
  store.set('pp_cp_t3', '{not json');
  assert.deepEqual({ ...c.cpRecall('t3') }, { kids: null, balls: null });
  const blocked = context({ localStorage: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } } });
  assert.deepEqual({ ...blocked.cpRecall('t1') }, { kids: null, balls: null });
  blocked.cpRemember('t1', 1, 1);
});

// ---- the screen ----
// The screen asks the clock which practice of the week this is, so these tests need a day of their own. They used
// the real one: with practice on Tuesday and Thursday the screen says "Practice 1" until Wednesday and "Practice 2"
// from Thursday, so two tests passed Monday to Wednesday and failed Thursday to Sunday, on every branch. The day is
// now Wednesday 2 December 2026, the day after the roster in these tests was made, unless a test names another.
function clockOn(y, m, d) {
  return class Pinned extends Date {
    constructor(...args) { if (args.length) super(...args); else super(y, m - 1, d, 12); }
    static now() { return new Date(y, m - 1, d, 12).getTime(); }
  };
}
function screen({ team, user = { id: 'coach' }, extra = {}, today = [2026, 12, 2] }) {
  const calls = [];
  const els = new Map();
  const host = { className: '', style: {}, innerHTML: '',
    querySelector: s => { if (!els.has(s)) els.set(s, { onclick: null }); return els.get(s); },
    querySelectorAll: () => [] };
  const root = { replaceChildren(h) { this.child = h; }, contains(h) { return this.child === h; } };
  const sb = { from(table) { calls.push(table); const q = { select() { return q; }, eq() { return q; },
    maybeSingle: async () => team instanceof Error ? { data: null, error: team } : { data: team, error: null } }; return q; } };
  const c = context({ sb, root, state: { user }, document: { createElement: () => host }, toast: m => calls.push('toast:' + m),
    renderApp: v => calls.push('render:' + v), openOrgRoster: id => calls.push('roster:' + id), sportName: k => k === 'basketball' ? 'Basketball' : k,
    weeksSince: () => 0, console: { error() {} }, Date: clockOn(...today), ...extra });
  return { c, host, calls, els };
}

test('the roster owner gets the plan for their team', async () => {
  const { c, host, calls } = screen({ team: { id: 't1', name: 'Hoop <Stars>', sport_key: 'basketball', practice_days: [1, 3], created_by: 'coach', created_at: '2026-12-01' } });
  await c.openTeamPractice('t1');
  assert.deepEqual(calls, ['teams']);
  assert.match(host.innerHTML, /Run a practice/);
  assert.match(host.innerHTML, /<label for="cpKids">Kids here today<\/label>/);
  assert.match(host.innerHTML, /<label for="cpBalls">Balls<\/label>/);
  assert.doesNotMatch(host.innerHTML, /cp-today-out/);
  assert.match(host.innerHTML, /Hoop &lt;Stars&gt; · Basketball · practices Tue, Thu · Written for ages 5 to 8/);
  assert.match(host.innerHTML, /Practice 1 · this one/);
  assert.match(host.innerHTML, /not attributed to an outside source/);
  assert.doesNotMatch(host.innerHTML, /undefined|null|NaN/);
});

test('the plan on screen moves to the next practice on the week\'s second practice day, whatever day the tests run', async () => {
  const team = { id: 't1', name: 'Hoops', sport_key: 'basketball', practice_days: [1, 3], created_by: 'coach', created_at: '2026-12-01' };
  const shown = async today => {
    const { c, host } = screen({ team, today });
    await c.openTeamPractice('t1');
    return /<b>(Practice \d+[^<]*)<\/b>/.exec(host.innerHTML)[1];
  };
  // Tuesday 1 to Sunday 6 December 2026: the first practice until Thursday's, then the second for the rest of the week.
  assert.deepEqual(await Promise.all([1, 2, 3, 4, 5, 6].map(day => shown([2026, 12, day]))),
    ['Practice 1 · this one', 'Practice 1 · this one', 'Practice 2 · this one', 'Practice 2 · this one', 'Practice 2 · this one', 'Practice 2 · this one']);
});

test('remembered counts put a line for today on every block of the plan', async () => {
  const store = new Map([['pp_cp_t1', '{"kids":14,"balls":6}']]);
  const { c, host } = screen({ team: { id: 't1', name: 'Hoops', sport_key: 'basketball', practice_days: [1, 3], created_by: 'coach', created_at: '2026-12-01' },
    extra: { localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) } } });
  await c.openTeamPractice('t1');
  assert.match(host.innerHTML, /id="cpKids"[^>]*value="14"/);
  assert.match(host.innerHTML, /id="cpBalls"[^>]*value="6"/);
  assert.match(host.innerHTML, /how to split 14 kids with 6 balls/);
  assert.equal((host.innerHTML.match(/cp-today-out/g) || []).length, 5);
  assert.match(host.innerHTML, /4 pairs and 2 threes/);
});

test('someone who does not run the roster is turned away without a plan', async () => {
  for (const team of [null, { id: 't1', name: 'Other', sport_key: 'basketball', created_by: 'someone-else' }]) {
    const { c, host, calls } = screen({ team });
    await c.openTeamPractice('t1');
    assert.deepEqual(calls, ['teams', 'toast:Roster not found', 'render:account']);
    assert.doesNotMatch(host.innerHTML, /Run a practice/);
  }
});

test('a failed load offers a retry instead of a blank screen', async () => {
  const { c, host } = screen({ team: new Error('offline') });
  await c.openTeamPractice('t1');
  assert.match(host.innerHTML, /Could not load this roster/);
  assert.match(host.innerHTML, /Try again/);
});

test('the screen reads only the team row and never the children on it', () => {
  const source = read('js/coach-practice.js');
  assert.deepEqual([...source.matchAll(/sb\.from\('([a-z_]+)'\)/g)].map(m => m[1]), ['teams']);
  const code = source.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /state\.active|state\.athletes/);
  // The only thing kept on the device is the two counts for a roster.
  assert.deepEqual([...code.matchAll(/localStorage\.(?:get|set)Item\('([^']+)'/g)].map(m => m[1]), ['pp_cp_', 'pp_cp_']);
});

test('the module is wired in: page, service worker, roster button and harness', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('/js/org.js') < html.indexOf('/js/coach-practice.js'));
  assert.ok(html.indexOf('/js/coach-practice.js') < html.indexOf('/js/init.js'));
  assert.match(read('sw.js'), /'\/js\/coach-practice\.js'/);
  const org = read('js/org.js');
  assert.match(org, /id="orgPractice"[^>]*>Run a practice</);
  assert.match(org, /typeof openTeamPractice==='function'/);
  assert.match(read('tools/adult-harness/index.html'), /\/js\/coach-practice\.js/);
  assert.match(read('css/app.css'), /\.cp-drill\{/);
});
