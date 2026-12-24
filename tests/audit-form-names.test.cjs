// What a form says to somebody who cannot see it.
//
// Found on 2026-12-23. Which chip of a group is chosen (won or lost, home or away, the sport, the goals) was only a
// colour in about twenty places. The four score buttons were called "Fewer", "More", "Fewer", "More", without the team.
// The ages and dates of the camp form had a label beside them that was not tied to them. js/core.js now adds what the
// templates leave out as each page is drawn, and these open the forms and look for anything it does not cover.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const { site, signedIn, office, open, rows } = require('./support/stand-in-site.cjs');

const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);
const ALL = { real: ['week', 'growth', 'scan', 'journey', 'profile'] };
const GAME = { id: 'game-1', athlete_id: 'kid-1', sport_key: 'football', game_date: '2026-12-01', opponent: 'Hawks', our_score: 3, their_score: 1, result: 'win', stats: { Hops: 3 }, created_at: '2026-12-01T00:00:00Z' };
const SPORT = { id: 'sport-1', athlete_id: 'kid-1', sport_key: 'football', positions: ['RB'], level: 'Rec', is_primary: true, season_state: 'in_season', practice_days: [1, 3] };
// Sam plays football and has one game behind them, so everything the sections offer is there.
const answers = call => (call.op !== 'select' ? office(call) : call.table === 'games' ? rows([GAME]) : call.table === 'athlete_sports' ? rows([SPORT]) : office(call));

// The page's own watcher (js/core.js), told what a browser tells it: something was drawn, or an element's class changed.
// It hears of a class only when it asked for that.
const tell = (s, ...records) => {
  const { fn, options } = s.page.document.documentElement.watchers[0];
  fn(records.filter(r => r.type !== 'attributes' || (options.attributes && (options.attributeFilter || ['class']).includes('class'))));
};
const drawn = s => tell(s, { type: 'childList', addedNodes: [s.page.body] });
const words = el => el.textContent.replace(/\s+/g, ' ').trim();
const STATE = ['aria-pressed', 'aria-checked', 'aria-selected', 'aria-current'];

// What is wrong with the page or sheet in front, in words.
function unsaid(s) {
  const page = s.page.body.children.filter(el => /\bmodal-bg\b/.test(el.className)).at(-1) || s.$('#root'), out = [];
  const has = (el, attribute) => attribute in el.attrs && el.attrs[attribute] !== '';
  const named = el => has(el, 'aria-label') || (has(el, 'aria-labelledby') && s.$('#' + el.attrs['aria-labelledby']))
    || (el.id && s.page.body.querySelectorAll('label').some(l => l.attrs.for === el.id && words(l))) || (el.closest('label') && words(el.closest('label')));
  const fields = page.querySelectorAll('input,select,textarea').filter(el => !['hidden', 'file'].includes(el.attrs.type));
  for (const el of fields) if (!named(el)) out.push('no name: ' + (el.id || el.outerHTML));
  for (const el of page.querySelectorAll('button,[role=button]')) {
    if (el.classList.contains('on') && !STATE.some(a => a in el.attrs)) out.push('chosen by its look only: ' + words(el));
    if (el.classList.contains('chip') && 'aria-pressed' in el.attrs && el.attrs['aria-pressed'] !== String(el.classList.contains('on'))) out.push('says the opposite: ' + words(el));
  }
  for (const el of page.querySelectorAll('.chipgrid')) if (el.querySelector('.chip[aria-pressed]') && !named(el)) out.push('a group without a name: ' + (el.id || words(el)));
  return { out, count: fields.length + page.querySelectorAll('.chip').length };
}

const FORMS = [
  ['journey', '#logGame'], ['journey', '#logGame', '#lgSave'], ['journey', '[data-editgame]'], ['journey', '#addMile'], ['journey', '#addMedia'],
  ['growth', '#addMeas'], ['growth', '#addGoal'], ['growth', '#phvEstimate'], ['week', '#editWeekSchedule'],
  ['profile'], ['profile', '#addSport'], ['profile', '#addSport', '#spk .chip'], ['profile', '#profileInvite'], ['profile', '#editAthlete'],
  ['account', '#editName'], ['account', '#renameFam'], ['account', '#browseCamps', '#cpSubmit'],
  ['account', '#adminQueue'], ['account', '#adminQueue', '[data-id]'], ['account', '#adminDrills'], ['account', '#adminDrills', '#adNew'],
  ['account', '#toAdult', '#adultAddGoal'],
];
test('every field has a name, and every choice says whether it is chosen', async () => {
  for (const [section, ...taps] of FORMS) {
    const s = await signedIn(section, answers, ALL), label = [section, ...taps].join(' ');
    for (const what of taps) await s.tap(what);
    drawn(s);
    const { out, count } = unsaid(s);
    assert.ok(count > 0, 'a form is open: ' + label);
    assert.deepEqual(out, [], label);
  }
});

test('the same for the questions a new parent answers', async () => {
  const s = await site();
  await s.tap('[data-start]');
  const seen = [];
  for (let i = 0; i < s.ctx.obSteps().length; i++) {
    // Straight to each question, with enough answered that every part of it is drawn.
    s.run(`ob.i=${i}; ob.sport='football'; ob.positions=['RB']; ob.seasonState='in_season'; ob.practiceDays=[1]; obStep()`);
    drawn(s);
    const { out, count } = unsaid(s);
    assert.deepEqual(out, [], s.ctx.obSteps()[i]);
    if (count) seen.push(s.ctx.obSteps()[i]);
  }
  assert.deepEqual(seen, ['child', 'sport', 'goals', 'account'], 'the questions with something to fill in');
});

test('a choice says so the moment it is tapped, and the one before it no longer does', async () => {
  const s = await signedIn('journey', office, ALL);
  await s.tap('#logGame'); drawn(s);
  const chip = r => s.$(`#lgRes [data-r="${r}"]`), says = () => ['win', 'loss', 'na'].map(r => chip(r).getAttribute('aria-pressed'));
  assert.deepEqual(says(), ['false', 'false', 'true'], 'Skip, before a score is known');
  for (const r of ['win', 'loss']) {
    await s.tap(chip(r));
    tell(s, ...s.page.body.querySelectorAll('.chip').map(target => ({ type: 'attributes', target, addedNodes: [] })));
    assert.deepEqual(says(), [String(r === 'win'), String(r === 'loss'), 'false'], r);
  }
  // Only a choice is told. An action, or anything else whose class changes, is left as it is.
  const save = s.$('#lgSave');
  save.classList.add('on');
  tell(s, { type: 'attributes', target: save, addedNodes: [] });
  assert.equal(save.hasAttribute('aria-pressed'), false);
});

test('the score buttons say whose score they change', async () => {
  const s = await signedIn('journey', office, ALL);
  await s.tap('#logGame');
  const names = () => s.$('.lg-scores').querySelectorAll('button,input').map(el => el.getAttribute('aria-label'));
  assert.deepEqual(names(), ['Sam: one fewer', 'Sam: score', 'Sam: one more', 'Their team: one fewer', 'Their team: score', 'Their team: one more']);
  assert.equal(s.$('#lgResultLine').getAttribute('role'), 'status', 'and the line under them is read out when it changes');
  await s.back();
  s.ctx.openLogGame({ opponent: 'Bells "&" <Co>' }); await s.rest();
  assert.equal(s.$('.lg-scores').querySelectorAll('button').at(-1).getAttribute('aria-label'), 'Bells "&" <Co>: one more');
});

test('goals that cannot be added any more do not look as if they could', async () => {
  const goal = n => ({ id: 'goal-' + n, athlete_id: 'kid-1', key: ['speed', 'strength', 'agility'][n], label: 'Goal ' + n, type: 'physical', status: 'active' });
  for (const count of [0, 3]) {
    const s = await signedIn('growth', call => (/goals/.test(call.table) && call.op === 'select' ? { data: [0, 1, 2].slice(0, count).map(goal), error: null } : office(call)), ALL);
    await s.tap('#addGoal');
    const chips = s.$('.modal-bg').querySelectorAll('.chip'), offered = chips.filter(c => c.getAttribute('role') === 'button');
    assert.ok(chips.length > 5);
    assert.equal(offered.length, count ? 0 : chips.length, count + ' goals already');
    assert.equal(chips.every(c => c.getAttribute('aria-disabled') === 'true'), !!count);
    assert.equal(!!s.$('#save'), !count);
  }
});

test('the list of children says which one is open', async () => {
  const kids = [{ id: 'kid-1', first_name: 'Sam' }, { id: 'kid-2', first_name: 'Ana' }].map(k => ({ family_id: 'fam-1', birthdate: '2015-03-01', ...k }));
  const s = await signedIn('week', office, { ...ALL, children: kids });
  const name = button => {
    assert.equal(button.querySelector('.avatar').getAttribute('aria-hidden'), 'true', 'the letter is not read out before the name');
    return words(button.querySelector('.kidname'));
  };
  const marked = () => s.$('.modal-bg').querySelectorAll('[data-id]').filter(b => b.getAttribute('aria-current') === 'true').map(name);
  await s.tap('#switch');
  const first = marked();
  assert.equal(first.length, 1);
  assert.equal(s.state.active.first_name, first[0]);
  const other = s.$('.modal-bg').querySelectorAll('[data-id]').find(b => b.getAttribute('aria-current') !== 'true');
  const chosen = name(other);
  await s.tap(other);
  assert.equal(s.state.active.first_name, chosen);
  await s.tap('#switch');
  assert.deepEqual(marked(), [chosen]);
});

test('Body Insights writes a day like the rest of the app, and a list that was used keeps the focus', async () => {
  // It said 2026-12-18 where the Journey and Growth say Dec 18, 2026.
  const height = (day, value) => ({ id: day, athlete_id: 'kid-1', metric_key: 'height', value, unit: 'in', source: 'manual', measured_on: day, created_at: day + 'T12:00:00Z' });
  const s = await signedIn('week', call => (call.op === 'select' && call.table === 'measurements' ? rows([height('2026-12-18', 60), height('2026-11-02', 59.5), height('2026-08-01', 59)]) : answers(call)), { real: ['insights'] });
  await s.run("renderApp('insights')"); await s.rest();
  const said = day => s.run(`fmtDate('${day}')`), list = id => s.$(id).querySelectorAll('option').map(o => [o.getAttribute('value'), words(o)]);
  assert.deepEqual(list('#biDate'), ['2026-12-18', '2026-11-02', '2026-08-01'].map(day => [day, said(day)]));
  assert.deepEqual(list('#biBaseline'), [['', 'No comparison'], ...['2026-11-02', '2026-08-01'].map(day => [day, said(day)])]);
  assert.doesNotMatch(words(s.$('.bi-page')), /\d{4}-\d{2}-\d{2}/, 'nowhere on the page');
  for (const [id, day] of [['#biDate', '2026-11-02'], ['#biBaseline', '2026-08-01']]) {
    const before = s.$(id); before.focus(); before.value = day; before.onchange({ target: before }); await s.rest();
    assert.notEqual(s.$(id), before, 'the page is drawn again');
    assert.equal(s.page.document.activeElement, s.$(id), id);
  }
  assert.match(words(s.$('.bi-page')), new RegExp('entries through ' + said('2026-11-02')));
});

test('a score has room for its number on every phone', () => {
  // Two 44 px buttons stand beside each number. Next to each other the two scores left 11 px for it on a 320 px phone,
  // and two digits need 30. A sheet has 18 px of padding on each side.
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'css', 'app.css'), 'utf8').replace(/\r\n/g, '\n');
  const small = css.match(/@media \(max-width:(\d+)px\)\{\n\s*\.lg-scores\{flex-direction:column/);
  assert.ok(small, 'under each other on a small phone');
  const px = (rule, what) => Number(css.match(new RegExp('\\n\\s*' + rule + '\\{[^}]*?' + what + '(\\d+)px'))[1]);
  const button = px('\\.stepper button', 'flex:0 0 '), gap = px('\\.stepper', 'gap:'), pad = px('\\.stepper', 'padding:');
  assert.doesNotMatch(css.match(/\.stepper input\{[^}]*\}/)[0], /margin/, 'nothing else beside it');
  const number = stepper => stepper - 2 * (button + gap + pad);
  assert.ok(number(px('\\.lg-side \\.stepper', 'flex:0 0 ')) >= 45, 'three digits, under each other');
  // Side by side from the next width up: 10 px of dash and two gaps between them.
  assert.ok(number((Number(small[1]) + 1 - 36 - 10 - 2 * px('\\.lg-scores', 'gap:')) / 2) >= 45, 'three digits, side by side');
});

test('the arrow of a row that opens something is there for the eye only', async () => {
  // Read out, each row of Account ended in "single right-pointing angle quotation mark".
  const drill = { id: 'drill-1', title: 'Cone weave', sport_key: 'football', band: 'mid', status: 'draft', position_codes: ['RB'] };
  const s = await signedIn('account', call => (call.op === 'select' && call.table === 'drills' ? rows([drill]) : answers(call)), { real: ['account'] });
  const arrows = () => { drawn(s); return s.page.body.querySelectorAll('i').filter(i => words(i) === '›'); };
  assert.ok(arrows().length > 8, 'the rows of Account');
  assert.deepEqual(arrows().filter(i => i.getAttribute('aria-hidden') !== 'true').map(i => words(i.parentElement)), []);
  // The rosters of a club, and the athletes on one, opened something without showing it.
  await s.tap('#myOrg'); assert.deepEqual(s.page.body.querySelectorAll('[data-t]').map(row => row.querySelectorAll('i').length), [1]); assert.equal(arrows().length, 1);
  assert.equal(arrows()[0].getAttribute('aria-hidden'), 'true');
  for (const [list, row] of [['#adminDrills', '[data-ed]'], ['#adminQueue', '[data-id]']]) {
    await s.go('account'); await s.tap(list);
    const cards = s.page.body.querySelectorAll(row); assert.ok(cards.length, list);
    assert.ok(cards.every(card => words(card).endsWith('›')), list);
  }
});

test('no field makes an iPhone zoom the page', () => {
  // It does so for any field whose text is smaller than 16 px, and does not go back when the field is left.
  const fs = require('node:fs'), path = require('node:path'), root = path.join(__dirname, '..'), small = [];
  for (const name of fs.readdirSync(path.join(root, 'css'))) {
    const css = fs.readFileSync(path.join(root, 'css', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, selector, rule] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(^|[\s>+~,(])(input|select|textarea)\b/.test(selector) || /::(file-selector-button|placeholder)/.test(selector)) continue;
      const size = /font-size:\s*([\d.]+)px/.exec(rule);
      if ((size && Number(size[1]) < 16) || /(^|;)\s*font:/.test(rule)) small.push(name + ': ' + selector.trim());
    }
  }
  for (const name of fs.readdirSync(path.join(root, 'js'))) {
    for (const [tag] of fs.readFileSync(path.join(root, 'js', name), 'utf8').matchAll(/<(?:input|select|textarea)\b[^>]*style="[^"]*font(?:-size)?:[^>]*>/g)) small.push(name + ': ' + tag);
  }
  assert.deepEqual(small, []);
});

test('two boxes side by side stay inside the sheet', () => {
  // A date box does not shrink below its own width in a plain 1fr column. Two of them ran 17 px past the edge of the
  // practice schedule on a 375 px phone.
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'css', 'app.css'), 'utf8');
  assert.match(css, /\.row2\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  // Half of a 320 px phone cut off the end of the year, so there a date has a line of its own.
  assert.match(css, /@media \(max-width:359\.98px\)\{ \.row2:has\(input\[type=date\]\)\{grid-template-columns:minmax\(0,1fr\)/);
  // No form lays its pairs out by hand. The dates of "List a camp or program" ran 72 px off a 320 px phone.
  const js = require('node:path').join(__dirname, '..', 'js');
  for (const file of require('node:fs').readdirSync(js)) {
    assert.doesNotMatch(require('node:fs').readFileSync(require('node:path').join(js, file), 'utf8'), /class="field" style="display:flex/, file);
  }
});

test('the words of every choice fit its button on the smallest phone, whatever the sport', async () => {
  // Measured in a browser at 320 px on 2026-12-24: "Workout consistency" ran 18 px over the margin of its sheet to the
  // edge of the screen, "Basketball, Gymnastics, General Athleticism" 33 px, and a session's title stood one word to a
  // line beside an empty column. Only one sport had been looked at until then.
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'css', 'app.css'), 'utf8').replace(/\r\n/g, '\n');
  const count = columns => (/repeat\((\d)/.exec(columns) ? Number(/repeat\((\d)/.exec(columns)[1]) : columns.trim().split(/\s+/).length);
  const usual = count(/\n  @media \(max-width:359\.98px\)\{ \.chipgrid\{grid-template-columns:([^}]+)\}/.exec(css)[1]);
  const SPORTS = ['Football', 'Soccer', 'Basketball', 'Volleyball', 'Track & Field', 'Wrestling', 'Gymnastics', 'General Athleticism'];
  const sports = rows(SPORTS.map((name, i) => ({ key: i ? name.toLowerCase().split(' ')[0] : 'football', name, selectable: true, sort: i })));
  const db = call => (call.op === 'select' && call.table === 'sports' ? sports : answers(call));
  let words320 = 0;
  const tooLong = (s, label) => s.page.body.querySelectorAll('.chipgrid').flatMap(grid => {
    const own = /grid-template-columns:([^;"]+)/.exec(grid.getAttribute('style') || ''), n = own ? count(own[1]) : grid.classList.contains('two') ? 2 : usual;
    // A column is never narrower than the longest word in it, so a row is as wide as those together. A button spends 27 px
    // on its border and padding, a gap is 8, and a letter is up to 7.8 wide.
    const longest = Array.from({ length: n }, (_, c) => grid.querySelectorAll('.chip').filter((chip, i) => i % n === c)
      .flatMap(chip => words(chip).split(/[\s/-]+/)).reduce((a, b) => { words320++; return b.length > a.length ? b : a; }, ''));
    const wide = longest.reduce((sum, word) => sum + (word ? word.length * 7.8 + 27 : 0), 8 * (n - 1));
    return wide > (grid.closest('.card') ? 246 : 284) ? [label + ': ' + longest.join(' | ')] : [];
  });
  const found = [];
  for (const [section, ...taps] of [['journey', '#logGame'], ['growth', '#addGoal'], ['profile', '#addSport'], ['profile', '#profileInvite'], ['profile', '#editAthlete'], ['account', '#toAdult', '#adultAddGoal']]) {
    const s = await signedIn(section, db, ALL), label = [section, ...taps].join(' ');
    for (const what of taps) await s.tap(what);
    assert.ok(s.page.body.querySelector('.chipgrid'), label);
    found.push(...tooLong(s, label));
  }
  // The sessions a day can be swapped for, of every sport the plan knows, for a small child and a big one.
  const s = await signedIn('week', db, ALL), pools = new Set();
  for (const age of [7, 16]) for (const sport of s.run('Object.keys(SKILLS)')) for (const kind of ['gym', 'train']) {
    const titles = s.run(`weekChangePool(buildProgram(${age}, [], '${sport}', [], 1, { practice_days:[2,4], game_days:[6] }), '${kind}').map(a => a.title)`);
    if (titles.length > 1) pools.add(JSON.stringify(titles));
  }
  assert.ok(pools.size > 12, 'the sports differ');
  for (const pool of pools) {
    s.run(`openWeekChange({ weekStart:'2026-12-20', changeOptions:{ day:2, title:'Today', moveTo:[4,5,0], swapFor:${pool} } })`);
    found.push(...tooLong(s, 'swap'));
    assert.equal(count(/columns:([^;]+)/.exec(s.$('[data-change-swap]').parentElement.getAttribute('style'))[1]), 1, 'a title has a line of its own');
    s.$('.modal-bg').remove();
  }
  assert.ok(words320 > 200);
  assert.deepEqual([...new Set(found)], []);
});

test('on a small phone the badge of a day stands under its words, not beside them', () => {
  // Beside them it left 70 px at 320: "Gymnasti-cs practice", and one line of text over six.
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'css', 'app.css'), 'utf8').replace(/\r\n/g, '\n');
  const small = /@media \(max-width:374\.98px\)\{\n    \.day\{flex-wrap:wrap\}\n    \.day > \.d ~ \.body\{flex:1 1 calc\(100% - (\d+)px\)\}\n    \.day > \.d ~ \.tag\{margin:-?\d+px 0 0 (\d+)px\}/.exec(css);
  assert.ok(small);
  // Both start where the words start: after the ring, the day and the two gaps.
  const px = pattern => Number(pattern.exec(css)[1]), start = px(/\n  \.chk\{[^}]*?width:(\d+)px/) + px(/\n  \.day \.d\{[^}]*?width:(\d+)px/) + 2 * px(/\n  \.day\{display:flex;gap:(\d+)px/);
  assert.deepEqual([Number(small[1]), Number(small[2])], [start, start]);
});

test('on a small phone a workout in Your training has the width of its card, with Edit under it', () => {
  // Beside the button the exercises had 108 px at 320, in letters larger than the name of the workout over them.
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'css', 'app.css'), 'utf8').replace(/\r\n/g, '\n');
  const small = /@media \(max-width:374\.98px\)\{\n    \.day\{flex-wrap:wrap\}\n(?:    \.day[^\n]*\n)*    \.adult-item > \.body\{flex:1 1 calc\(100% - (\d+)px\)\}\n    \.adult-item > \.btn\{margin:-?\d+px 0 0 (\d+)px\}\n  \}/.exec(css);
  assert.ok(small);
  const px = pattern => Number(pattern.exec(css)[1]), start = px(/\n  \.chk\{[^}]*?width:(\d+)px/) + px(/\n  \.day\{display:flex;gap:(\d+)px/);
  assert.deepEqual([Number(small[1]), Number(small[2])], [start, start]);
  const list = px(/\n  \.adult-exercises\{[^}]*?font-size:(\d+)px/), name = px(/\n  \.day \.body h4\{font-size:(\d+)px/);
  assert.ok(list < name, list + ' px under a name of ' + name);
});

test('a long name or link stays inside its card, and the button beside it keeps its words whole', async () => {
  // Measured in a browser at 320 px, with a link in every text that takes one: a camp's web address made the page 408 px
  // wide, a milestone 462. The label and the button beside a long name were cut to "Househo-ld" and "Rena-me".
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'css', 'app.css'), 'utf8');
  assert.match(css, /\n  body\{[^}]*overflow-wrap:break-word;/);
  assert.match(css, /\.mcard>div:not\(\.mi\)\{min-width:0\}/);
  assert.match(css, /\.mrow\{display:grid;grid-auto-flow:column;grid-auto-columns:minmax\(0,auto\);justify-content:space-between;/);
  assert.match(css, /\.mrow \.btn\{overflow-wrap:normal\}/);
  assert.match(css, /\n  \.btn\.sm\{[^}]*flex-shrink:0\}/);
  assert.match(css, /\n  \.cp-head \.pill\{[^}]*white-space:nowrap;flex:0 0 auto\}/);
  // "Log out", "Add your child" and "← Back" at the top of a page, and a reading beside a long name ("13.4" over "in").
  assert.match(css, /\n  \.top>\.pill\{white-space:nowrap;flex:0 0 auto\}/);
  assert.match(css, /\n  \.mt-n\{display:flex;flex-wrap:wrap;[^}]*min-width:0;/);
  assert.match(css, /\n  \.mt-v\{margin-left:auto;white-space:nowrap;/);
  // Half of a 320 px phone is too little for "Up to 30 min".
  assert.match(css, /@media \(max-width:359\.98px\)\{[^\n]*\.row2:has\(#anCook\)\{grid-template-columns:minmax\(0,1fr\);/);
  assert.match(css, /@media \(max-width:389\.98px\)\{\s+\.grow:has\(> \[data-revoke-access\]\)\{flex-wrap:wrap;/);
  // On Account a value has the row to itself, under its name, and its button stands beside both.
  const s = await signedIn('account', office, { real: ['account'] });
  for (const id of ['#renameFam', '#editName', '#changePw']) {
    const row = s.$(id).parentElement;
    assert.equal(row.className, 'mrow said', id);
    assert.equal(row.querySelector('span').querySelectorAll('button').length, 0, id);
  }
  assert.deepEqual(['#editName', '#changePw'].map(id => s.$(id).getAttribute('aria-label')), ['Change your name', 'Change password']);
  assert.match(await s.run('$("#screen").innerHTML'), /<small>Email<\/small><b>[^<@]+<wbr>@[^<@]+<\/b>/, 'an address that is too long ends its line before the @');
});

test('every sheet can be left by a button in its corner, which does what a tap outside does', async () => {
  // Half of them had only that tap and Escape, and nobody using a screen reader on a phone finds either.
  const sheets = [['journey', '#addMile'], ['journey', '#addMedia'], ['journey', '#athleteStory'], ['growth', '#addMeas'], ['growth', '#addGoal'], ['growth', '#phvEstimate'],
    ['week', '#editWeekSchedule'], ['week', '#switch'], ['profile', '#addSport'], ['profile', '#profileInvite'], ['account', '#editName'], ['account', '#changePw']];
  const children = ['Sam', 'Ana'].map((first_name, i) => ({ id: 'kid-' + (i + 1), family_id: 'fam-1', birthdate: '2015-03-01', first_name }));
  for (const [section, opener] of sheets) {
    const s = await signedIn(section, answers, { ...ALL, children }), label = section + ' ' + opener;
    assert.ok(s.$(opener), label);
    s.$(opener).focus(); await s.tap(opener);
    const sheet = s.$('.modal-bg .sheet'), out = sheet.firstElementChild;
    assert.deepEqual([out.tagName, out.className, out.getAttribute('type'), out.getAttribute('aria-label'), words(out)], ['button', 'sheet-x', 'button', 'Close', ''], label);
    assert.equal(sheet.querySelectorAll('.sheet-x').length, 1, label);
    await s.tap(out);
    assert.equal(s.$('.modal-bg'), null, label);
    assert.equal(s.page.document.activeElement, s.$(opener), label + ': back at the button it was opened with');
  }
});

test('a sheet that draws its next step keeps its way out, and a step with its own button there has only that one', async () => {
  const s = await signedIn('week', answers, ALL), bg = s.ctx.sheet('<h3>One</h3>'), card = bg.querySelector('.sheet');
  const corner = async html => { card.innerHTML = html; await s.rest(); return [card.firstElementChild.className, card.querySelectorAll('.sheet-x').length]; };
  // As the scans do, to throw away what was measured: whoever leaves, by whichever way, goes through this.
  let left = 0; const close = bg.remove; bg.remove = () => { left++; close(); };
  assert.deepEqual(await corner('<h3>Two</h3>'), ['sheet-x', 1]);
  assert.deepEqual(await corner('<div class="lg-head"><button class="iconbtn" aria-label="Back">←</button></div>'), ['lg-head', 0]);
  assert.deepEqual(await corner('<h3>Three</h3>'), ['sheet-x', 1]);
  await s.tap(card.firstElementChild);
  assert.deepEqual([left, s.$('.modal-bg')], [1, null]);

  const game = await signedIn('journey', answers, ALL);
  await game.tap('#logGame');
  assert.deepEqual([game.$('.sheet-x'), game.$('#lgClose').getAttribute('aria-label')], [null, 'Close']);
});

test('the button that closes a sheet is big enough to hit, stays in view, and covers no words', () => {
  const fs = require('node:fs'), path = require('node:path'), root = path.join(__dirname, '..');
  const css = fs.readFileSync(path.join(root, 'css', 'app.css'), 'utf8');
  const rule = css.match(/\n\s*\.sheet-x\{([^}]*)\}/)[1], px = what => Number(rule.match(new RegExp('(?:^|[;\\s])' + what + ':(-?\\d+)px'))[1]);
  const more = Number(css.match(/\.sheet-x::after\{[^}]*inset:-(\d+)px/)[1]);
  assert.ok(px('width') + 2 * more >= 44 && px('height') + 2 * more >= 44, 'a finger is 44 px');
  assert.match(rule, /float:right;position:sticky/);
  // A browser counts `top` from inside the sheet's padding. With 10px it stood 18px lower than drawn, over the end of the
  // first line under the title. The same as the margin: it rests where it is drawn and stays there.
  assert.equal(px('top'), px('margin'));
  // The handle that was there looked as if a sheet could be swiped away. Nothing listens for that.
  for (const file of fs.readdirSync(path.join(root, 'js')).filter(f => f.endsWith('.js'))) assert.doesNotMatch(fs.readFileSync(path.join(root, 'js', file), 'utf8'), /class="grab"/, file);
});

test('choosing the sport to add keeps the focus on that sport, though the sheet is drawn again', async () => {
  const s = await signedIn('profile', office, ALL);
  await s.tap('#addSport');
  const soccer = s.$('#spk [data-k="soccer"]');
  soccer.focus(); await s.tap(soccer);
  assert.notEqual(s.$('#spk [data-k="soccer"]'), soccer, 'drawn again');
  assert.equal(open(s), 1);
  assert.equal(s.page.document.activeElement, s.$('#spk [data-k="soccer"]'));
});
