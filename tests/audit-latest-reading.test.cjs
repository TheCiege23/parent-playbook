// "The latest" is a day in this app, and a day can hold two: a height typed again to correct it, three games of one
// tournament. Several screens asked the database for the newest day and took whichever row came back first, so a
// mistyped height could go on being shown, and could scale a body scan, after the parent had put it right.
//
// These run the site's own scripts over a stand-in database that gives rows back the way they are asked for, and, where
// the request does not say, with the older entry first. Nothing here opens a browser or a real database.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { signedIn, rows, SAM, office } = require('./support/stand-in-site.cjs');

// A test that waits for something that never comes ends as a failure, and does not hold up the run.
const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);
const JS = path.resolve(__dirname, '../js');
const source = name => fs.readFileSync(path.join(JS, name), 'utf8').replace(/\r\n/g, '\n');

// The rows as the request asked for them. A tie the request leaves open stays as the list has it: oldest entry first.
const asAsked = (call, list) => {
  const kept = list.filter(row => call.filters.every(([kind, column, value]) => kind !== 'eq' || !(column in row) || row[column] === value));
  for (const [column, ascending] of (call.order || []).slice().reverse())
    kept.sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * (ascending ? 1 : -1));
  return rows(call.limit ? kept.slice(0, call.limit) : kept);
};
const reading = (id, value, at, day = '2026-12-23') => ({ id, athlete_id: SAM.id, metric_key: 'height', value, unit: 'in', source: 'manual', measured_on: day, created_at: at });
// 95 inches is a slip for 59. It was put right a minute later.
const HEIGHTS = [reading('old', 56, '2026-05-01T10:00:00Z', '2026-05-01'), reading('slip', 95, '2026-12-23T10:00:00Z'), reading('right', 59, '2026-12-23T10:01:00Z')];
const game = (id, opponent, at, more = {}) => ({ id, athlete_id: SAM.id, sport_key: 'football', game_date: '2026-12-19', opponent, home_away: 'home', our_score: 7, their_score: 0, season: null, created_at: at, ...more });

test('a height put right the same day is the one a scan is scaled by, and the one the Journey shows', async () => {
  const played = [game('g1', 'Mill Creek', '2026-12-19T15:00:00Z')];
  const s = await signedIn('profile', call => (call.table === 'measurements' ? asAsked(call, HEIGHTS) : call.table === 'games' ? asAsked(call, played) : null), { real: ['journey'] });
  assert.equal((await s.ctx.latestHeightIn(SAM.id)).value, 59);
  await s.go('journey');
  assert.match(s.$('.journey-bridge').textContent, /4′ 11″/);
  assert.deepEqual(s.db.of('measurements').at(-1).order, [['measured_on', false], ['created_at', false]]);
});

// A fast-growing child's week is made lighter, from these readings and nothing else (growthSignal, js/program.js).
// By the calendar. Counted in milliseconds, 240 days before eleven in the evening in winter is a day of 239 in summer time.
const ago = (s, days) => s.run(`isoDay((d => (d.setDate(d.getDate()-${days}), d))(new Date()))`);
test('the week goes by a height as it was put right, and not by the slip before it', async () => {
  const s = await signedIn('profile');
  const height = (value, days) => ({ metric_key: 'height', value, measured_on: ago(s, days) });
  const signal = (...list) => s.ctx.growthSignal(list);
  // Handed over as the week asks for them: the newest day first, and on one day the entry made last first.
  assert.equal(signal(height(59, 0), height(95, 0), height(57, 240)).gainIn, 2, 'a slip of 95 for 59 is not a spurt of 38 inches');
  assert.equal(signal(height(59, 0), height(49, 0), height(57, 240)).gainIn, 2, 'a slip of 49 does not hide a real one');
  assert.equal(signal(height(59, 0), height(57, 240), height(75, 240)).gainIn, 2, 'nor does one made on the earlier day');
});

test('on the Week itself: a corrected height gives the true growth, whichever entry the database returns first', async () => {
  for (const turned of [false, true]) {
    const list = s => [reading('may', 57, '2026-05-01T10:00:00Z', ago(s, 240)), reading('slip', 95, '2026-12-23T10:00:00Z', ago(s, 0)), reading('right', 59, '2026-12-23T10:01:00Z', ago(s, 0))];
    let s = null;
    s = await signedIn('profile', call => (call.table === 'measurements' && s ? asAsked(call, turned ? list(s).reverse() : list(s)) : null), { real: ['week'] });
    await s.go('week');
    assert.match(s.says(), /Sam is growing fast right now/);
    assert.match(s.says(), /2" in the last 8 months — about 3" a year/, s.says().slice(0, 1500));
  }
});

test('a child who is measured twice a week is still seen to be growing fast', async () => {
  let s = null;
  // Forty weeks of it: 4 inches in 280 days. The twelve newest reach back only six weeks.
  const often = () => Array.from({ length: 80 }, (_, i) => reading('r' + i, 59 - i * 0.05, '2026-12-23T10:00:00Z', ago(s, Math.round(i * 3.5))));
  s = await signedIn('profile', call => (call.table === 'measurements' && s ? asAsked(call, often()) : null), { real: ['week'] });
  await s.go('week');
  assert.match(s.says(), /Sam is growing fast right now/);
});

// Two to two and a half inches a year is what a child grows before a spurt. A reading is to the half inch at best, and it
// used to take only sixty days between two of them: one step of the ruler was a spurt, on the Week, nearly half the time.
test('an ordinary child is never "growing fast right now", however often and however roughly they are measured', async () => {
  const s = await signedIn('profile');
  const days = Array.from({ length: 760 }, (_, i) => ago(s, i));
  const alarms = [];
  for (const rate of [2, 2.4]) for (const step of [0.25, 0.5]) for (const every of [3.5, 7, 14, 30]) for (let start = 0; start < 40; start++) {
    const list = [];
    for (let i = 0; i * every < 700; i++) {
      const back = Math.round(i * every);
      list.push({ metric_key: 'height', measured_on: days[back], value: Math.round((57 + start / 40 - rate * back / 365) / step) * step });
    }
    const signal = s.ctx.growthSignal(list);
    if (signal) alarms.push([rate, step, every, start, signal.inPerYear]);
  }
  assert.deepEqual(alarms, []);
  // One who grows four and a half inches a year still is.
  const spurt = Array.from({ length: 12 }, (_, i) => ({ metric_key: 'height', measured_on: days[i * 30], value: Math.round((60 - 4.5 * i * 30 / 365) * 2) / 2 }));
  assert.ok(s.ctx.growthSignal(spurt).inPerYear >= 3);
});

test('games of one day are listed with the one entered last first, whatever order the database holds them in', async () => {
  const played = [game('g1', 'First', '2026-12-19T15:00:00Z'), game('g2', 'Second', '2026-12-19T17:00:00Z'), game('g3', 'Third', '2026-12-19T19:00:00Z')];
  const s = await signedIn('profile', call => (call.table === 'games' ? asAsked(call, played) : null), { real: ['journey'] });
  await s.go('journey');
  const words = s.$('.jrn-grid').textContent;
  assert.ok(words.indexOf('Third') < words.indexOf('Second') && words.indexOf('Second') < words.indexOf('First'), words);
});

test('source: every read of the newest day also says which of two on that day comes first', () => {
  const open = [];
  for (const name of fs.readdirSync(JS).filter(file => file.endsWith('.js'))) {
    const text = source(name).replace(/\/\/[^\n]*\n/g, '\n').replace(/\s+/g, '');
    for (const [found, , next = ''] of text.matchAll(/\.order\('(measured_on|game_date|milestone_date|taken_on)',\{ascending:false\}\)(\.order\('[a-z_]+'[^)]*\))?/g))
      if (!next.startsWith(".order('created_at',{ascending:false}")) open.push(name + ': ' + found);
  }
  assert.deepEqual(open, []);
});

test('games with no season are not called undated, and are not counted as a season', async () => {
  const played = [game('g1', 'Mill Creek', '2026-12-19T15:00:00Z')];
  const s = await signedIn('profile', call => (call.table === 'games' ? asAsked(call, played) : office(call)), { real: ['journey'] });
  await s.go('journey');
  assert.equal(s.$('.jrn-season .sec-title').textContent, 'Season not set');
  assert.equal(s.$('.jhero h2').textContent, '1 game');
  assert.equal(s.state.jrnSeason, '', 'and it is not offered as the season of the next game');
  assert.doesNotMatch(s.says(), /undated/i);

  // Next to a named one, only that is a season.
  played.push(game('g2', 'Harbor', '2026-12-12T15:00:00Z', { game_date: '2026-12-12', season: 'Fall 2026' }));
  await s.go('profile'); await s.go('journey');
  assert.equal(s.$('.jhero h2').textContent, '2 games. 1 season.');
  assert.equal(s.state.jrnSeason, 'Fall 2026');
});

test('the résumé counts one game in the singular, and names what has no season', async () => {
  const s = await signedIn('profile');
  const text = data => s.ctx.storyResumeHTML({ first_name: 'Sam' }, { sports: [], achievements: [], ...data }).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const one = text({ games: [{ season: null }] });
  assert.match(one, /Family-recorded sports history · 1 game logged /);
  assert.match(one, /Season not set · 1 game logged /);
  const three = text({ games: [{ season: 'Fall 2026' }, { season: 'Fall 2026' }, { season: null }] });
  assert.match(three, /· 3 games logged .*Fall 2026 · 2 games logged .*Season not set · 1 game logged /);
});
