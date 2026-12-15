// A roster owner may read every child on a roster they run (ath_select_org), so the athletes query returns
// other families' children alongside their own. loadAthletes() used to keep them all: they appeared in the
// Switch list and opened in the parent shell as "owner". The list must hold only children this account
// belongs to (household) or was invited to (athlete_access, any role).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../js/auth.js'), 'utf8').replace(/\r\n/g, '\n');
const start = source.indexOf('async function loadAthletes(){');
const end = source.indexOf('\n}\n', start);
assert.ok(start > 0 && end > start, 'loadAthletes not found');
const fn = source.slice(start, end + 3);

const ME = 'coach-dad';
const ATHLETES = [
  { id: 'my-son', first_name: 'Sam', family_id: 'fam-mine', created_at: '2026-09-01' },
  { id: 'roster-kid-1', first_name: 'Ava', family_id: 'fam-other-1', created_at: '2026-09-02' },
  { id: 'roster-kid-2', first_name: 'Ben', family_id: 'fam-other-2', created_at: '2026-09-03' },
  { id: 'invited-coach', first_name: 'Cy', family_id: 'fam-other-3', created_at: '2026-09-04' },
  { id: 'revoked', first_name: 'Di', family_id: 'fam-other-4', created_at: '2026-09-05' },
];

// A query builder that records its filters and resolves from `tables`, the way RLS would answer this user.
function load({ user = { id: ME }, families = [], access = [], fail = null } = {}) {
  const seen = [];
  const sb = { from(table) {
    const q = { table, filters: [] };
    const builder = {
      select() { return builder; }, order() { return builder; },
      eq(f, v) { q.filters.push(['eq', f, v]); return builder; },
      is(f, v) { q.filters.push(['is', f, v]); return builder; },
      then(resolve, reject) {
        seen.push(q);
        if (fail === table) return Promise.resolve({ data: null, error: { message: 'boom:' + table } }).then(resolve, reject);
        let data = [];
        if (table === 'athletes') data = ATHLETES;
        if (table === 'family_members') data = families.map(family_id => ({ family_id }));
        if (table === 'athlete_access') data = access.map(athlete_id => ({ athlete_id }));
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return builder;
  } };
  const state = { user, athletes: null };
  const ctx = vm.createContext({ sb, state, console: { error() {} }, Promise, Set });
  vm.runInContext(fn, ctx);
  return { ctx, state, seen };
}

test('a dad who coaches sees his own child, not the roster', async () => {
  const { ctx, state } = load({ families: ['fam-mine'] });
  await ctx.loadAthletes();
  assert.deepEqual(state.athletes.map(a => a.id), ['my-son']);
});

test('a coach with no child of their own has an empty list, so login routes to rosters', async () => {
  const { ctx, state } = load();
  await ctx.loadAthletes();
  assert.deepEqual(state.athletes, []);
});

test('an invited athlete stays, whatever household they are in', async () => {
  const { ctx, state } = load({ families: ['fam-mine'], access: ['invited-coach'] });
  await ctx.loadAthletes();
  assert.deepEqual(state.athletes.map(a => a.id), ['my-son', 'invited-coach']);
});

test('the lookups are scoped to this account and skip revoked access', async () => {
  const { ctx, seen } = load({ families: ['fam-mine'] });
  await ctx.loadAthletes();
  const fam = seen.find(q => q.table === 'family_members'), acc = seen.find(q => q.table === 'athlete_access');
  assert.deepEqual(fam.filters, [['eq', 'guardian_id', ME]]);
  assert.deepEqual(acc.filters, [['eq', 'guardian_id', ME], ['is', 'revoked_at', null]]);
});

test('a failed lookup throws instead of guessing', async () => {
  for (const table of ['athletes', 'family_members', 'athlete_access']) {
    const { ctx, state } = load({ families: ['fam-mine'], fail: table });
    await assert.rejects(() => ctx.loadAthletes(), e => /boom/.test(e.message));
    assert.equal(state.athletes, null, table);
  }
});

test('the roster screens do not depend on state.athletes', () => {
  for (const file of ['org.js', 'org-insights.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../js', file), 'utf8'), /state\.athletes/, file);
  }
});
