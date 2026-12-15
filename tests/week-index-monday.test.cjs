// The week index drives which sessions the plan shows, the "Week N" header and the goal alternation.
// It used to count seven-day blocks from the profile's creation date, so a profile made on a Wednesday
// rotated its plan every Wednesday: Monday's card changed title mid-week, the tick the parent had made
// (keyed on date and title) no longer matched, and "1 of 4 done" fell back to zero.
// The index may only change when a Monday starts.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const base = path.resolve(__dirname, '..');
const RealDate = Date;

// A context whose "now" is pinned to a local calendar day.
function contextAt(y, m, d, h = 12) {
  const now = new RealDate(y, m - 1, d, h, 0, 0).getTime();
  class FakeDate extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(now); }
    static now() { return now; }
  }
  const ctx = vm.createContext({ console, Number, Math, String, Date: FakeDate, JSON, Set, Map, Array, Object, isNaN, parseInt, parseFloat });
  vm.runInContext("function esc(v){return String(v??'');}", ctx);
  vm.runInContext(fs.readFileSync(path.join(base, 'js', 'dates.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(base, 'js', 'program.js'), 'utf8'), ctx);
  return ctx;
}

// A profile created on Wednesday 4 November 2026, local time.
const CREATED = new RealDate(2026, 10, 4, 15, 30).toISOString();

test('the index holds from Monday to Sunday for a profile created mid-week', () => {
  // Week of Monday 7 December 2026.
  const seen = [];
  for (let day = 7; day <= 13; day++) seen.push(contextAt(2026, 12, day).weeksSince(CREATED));
  assert.deepEqual(seen, [5, 5, 5, 5, 5, 5, 5]);
});

test('the index moves on Monday, not on the weekday the profile was created', () => {
  assert.equal(contextAt(2026, 12, 13, 23).weeksSince(CREATED), 5);   // Sunday night
  assert.equal(contextAt(2026, 12, 14, 0).weeksSince(CREATED), 6);    // Monday, just after midnight
  assert.equal(contextAt(2026, 12, 16).weeksSince(CREATED), 6);       // the Wednesday that used to flip it
});

test('the creation week is week zero whatever day it started on', () => {
  for (let day = 4; day <= 8; day++) assert.equal(contextAt(2026, 11, day).weeksSince(CREATED), 0);
  assert.equal(contextAt(2026, 11, 9).weeksSince(CREATED), 1);
});

test('a plan built from the index shows the same sessions all week', () => {
  // Age 7 basketball, no schedule entered: the configuration whose Monday card alternates week to week.
  const titles = day => {
    const ctx = contextAt(2026, 12, day);
    const prog = ctx.buildProgram(7, [], 'basketball', [], ctx.weeksSince(CREATED), {});
    return JSON.stringify(prog.days.map(s => s && s.title));
  };
  const monday = titles(7);
  for (let day = 8; day <= 13; day++) assert.equal(titles(day), monday, 'day ' + day);
});

test('a bare season date is read as that local day, and counts by Monday too', () => {
  // Season starts Sunday 15 November 2026: the following Monday is already the next calendar week.
  assert.equal(contextAt(2026, 11, 15).weeksSince('2026-11-15'), 0);
  assert.equal(contextAt(2026, 11, 16).weeksSince('2026-11-15'), 1);
  assert.equal(contextAt(2026, 11, 22).weeksSince('2026-11-15'), 1);
});

test('a week holding a clock change is still one week', () => {
  // US clocks go back on Sunday 1 November 2026 and forward on Sunday 14 March 2027.
  const made = new RealDate(2026, 9, 28, 9).toISOString();              // Wednesday 28 October 2026
  assert.equal(contextAt(2026, 11, 1).weeksSince(made), 0);
  assert.equal(contextAt(2026, 11, 2).weeksSince(made), 1);
  const spring = new RealDate(2027, 2, 10, 9).toISOString();            // Wednesday 10 March 2027
  assert.equal(contextAt(2027, 3, 14).weeksSince(spring), 0);
  assert.equal(contextAt(2027, 3, 15).weeksSince(spring), 1);
});

test('a missing, unreadable or future date is week zero', () => {
  const ctx = contextAt(2026, 12, 9);
  assert.equal(ctx.weeksSince(null), 0);
  assert.equal(ctx.weeksSince('not a date'), 0);
  assert.equal(ctx.weeksSince('2027-06-01'), 0);
});
