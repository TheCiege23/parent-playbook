// "Could not load" is not the same answer as "there is none".
//
// Found on 2026-12-23. supabase-js does not throw when a read fails: it hands back { error } next to data that is null.
// These asked only for the data, so a read that failed came out as a fact. A child whom a co-parent, a grandparent and a
// coach can see had "Only you" on the Week. A trainer whose background check had passed was up for review with none. A
// child measured last month was to be measured again before a scan. A goal was saved for no sport.
//
// These run the whole site (tests/support/stand-in-site.cjs) and fail one table at a time.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const { signedIn, open, office, rows, SAM } = require('./support/stand-in-site.cjs');
const { noAnswer, refusal } = require('./support/stand-in-page.cjs');

const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);

// The two ways a read fails: nothing answered, and the database said no.
const FAILURES = { 'nothing answered': noAnswer, 'the database refused': () => refusal('42501', 403, 'permission denied') };
const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
const onTop = s => words(s.page.body.children.filter(el => /\bmodal-bg\b/.test(el.className)).at(-1));

// =====================================================================================================================
//  The Week, beside the week itself
// =====================================================================================================================

const SPEED = { id: 'goal-1', athlete_id: 'kid-1', key: 'speed', label: 'Get faster', type: 'physical', status: 'active', created_at: '2026-12-01T00:00:00Z' };
// Sam's household has two parents. A grandparent has been let in as well.
const household = call => {
  if (call.op !== 'select') return office(call);
  switch (call.table) {
    case 'goals': return rows([SPEED]);
    case 'family_members': return rows([{ family_id: 'fam-1', guardian_id: 'parent-1', role: 'owner' }, { family_id: 'fam-1', guardian_id: 'g2', role: 'co_parent' }]);
    case 'athlete_access': return rows([{ guardian_id: 'g3', role: 'family_view' }]);
    case 'guardians': return call.one ? null : rows([{ id: 'parent-1', display_name: 'Pat' }, { id: 'g2', display_name: 'Ben' }, { id: 'g3', display_name: 'Jo' }]);
    case 'measurements': return rows([{ value: 4.9, unit: 's', measured_on: '2026-12-10' }, { value: 5.1, unit: 's', measured_on: '2026-11-10' }]);
  }
  return office(call);
};
// The Week as it is drawn while `lost(call)` cannot be read.
const theWeek = async (lost = () => false, how = noAnswer) => {
  const s = await signedIn('week', call => (lost(call) ? how() : household(call)), { real: ['week'] });
  assert.ok(s.$('#weekRail'), 'the Week is drawn');
  return { goal: words(s.$('#railGoalNum')), who: words(s.$('#railWho')) };
};

test('the Week does not say "Only you" when it could not find out who can see the child', async () => {
  const whole = await theWeek();
  assert.match(whole.who, /Pat \(you\).*Ben.*Jo/);
  for (const [name, how] of Object.entries(FAILURES)) for (const table of ['athlete_access', 'family_members', 'athletes']) {
    // Only what the card itself asks: the same tables are read once more, for something else, before the Week is drawn.
    const asked = { athlete_access: /guardian_id/, family_members: /guardian_id/, athletes: /^family_id$/ }[table];
    const week = await theWeek(call => call.table === table && asked.test(call.columns || ''), how);
    assert.equal(week.who, 'Could not load that.', table + ', ' + name);
    assert.equal(week.goal, whole.goal, 'and the card above it is as it was');
  }
  // Only their names are missing: who they are to the child still stands.
  const unnamed = await theWeek(call => call.table === 'guardians' && !call.one);
  assert.match(unnamed.who, /You \(you\)\s*Owner.*Invited\s*Co-parent.*Invited\s*Family view/);
});

test('nor "none recorded yet" when it could not read what was recorded', async () => {
  assert.match((await theWeek()).goal, /^4\.9/);
  const none = await signedIn('week', call => (call.table === 'measurements' && call.op === 'select' ? rows([]) : household(call)), { real: ['week'] });
  assert.match(words(none.$('#railGoalNum')), /recorded yet/, 'said when it is so');
  // The readings of that one goal. The week itself reads the child's heights, and without those there is no Week.
  for (const [name, how] of Object.entries(FAILURES))
    assert.equal((await theWeek(call => call.table === 'measurements' && call.columns === 'value,unit,measured_on', how)).goal, 'Could not load that.', name);
});

// =====================================================================================================================
//  Reviewing a trainer
// =====================================================================================================================

const PASSED = { id: 'v1', trainer_id: 'trainer-1', kind: 'background_check', status: 'passed', checked_on: '2026-11-01', expires_on: '2027-11-01' };
const TRAINER = ['trainer_profiles', 'trainer_sports', 'trainer_credentials', 'trainer_verifications', 'trainer_review_actions'];

test('a trainer is not up for a decision on part of what is known about them', async () => {
  const known = call => (call.table === 'trainer_verifications' && call.op === 'select' ? rows([PASSED]) : office(call));
  for (const [name, how] of Object.entries(FAILURES)) for (const table of TRAINER) {
    let lost = false;
    const s = await signedIn('account', call => (lost && call.table === table ? how() : known(call)));
    await s.tap('#adminQueue');
    s.toasts.length = 0; lost = true;
    await s.tap('[data-id]');
    // Not "Not found", which it said without the profile, and not the review without the rest. A way to try again.
    assert.deepEqual([s.toasts, s.$('#approve'), s.$('#reject')], [[], null, null], table + ', ' + name);
    assert.match(s.says(), /Couldn't load\. Check your connection and retry\./, table + ', ' + name);
    lost = false;
    await s.tap('#adminRetry');
    assert.match(s.says(), /Background check/, table + ': and then the review');
  }
});

test('a review that cannot be read does not come back over the page the parent went on to', async () => {
  const s = await signedIn('account');
  await s.tap('#adminQueue');
  const answer = await s.unanswered(() => s.tap('[data-id]'));
  s.ctx.renderApp('week'); await s.rest();
  const page = s.$('#root').firstElementChild;
  await answer(false);
  assert.deepEqual([s.$('#root').firstElementChild === page, s.hash(), s.toasts], [true, '#week', []]);
});

// =====================================================================================================================
//  A body scan
// =====================================================================================================================

test('a scan does not ask for a height it could not read', async () => {
  const scan = async height => {
    const s = await signedIn('week', call => (call.table === 'measurements' && call.op === 'select' ? height() : office(call)));
    s.ctx.openBodyScan(SAM); await s.rest();
    return onTop(s);
  };
  assert.match(await scan(() => rows([])), /^Measure Sam first/, 'none on record: it asks for one');
  for (const [name, how] of Object.entries(FAILURES)) {
    const said = await scan(how);
    assert.match(said, /^Could not read the last height\. Check your connection, then try again\. Nothing was measured\./, name);
    assert.doesNotMatch(said, /Measure Sam first|door frame/, name);
  }
});

test('the growth card under a scan result is whole or not there', async () => {
  const card = async lost => {
    const s = await signedIn('week', call => {
      if (call.op !== 'select') return null;
      if (call.table === lost) return noAnswer();
      switch (call.table) {
        case 'athletes': return call.one ? rows({ sex_at_birth: 'male', mother_height_in: 65, father_height_in: 71, birthdate: '2015-03-01' }) : office(call);
        case 'measurements': return rows([{ metric_key: 'height', value: 56, measured_on: '2026-12-01' }, { metric_key: 'height', value: 53.5, measured_on: '2025-12-01' }]);
        case 'athlete_sports': return call.one ? rows({ sport_key: 'football', age_cutoff_md: '08-01' }) : office(call);
      }
      return office(call);
    });
    const bg = s.ctx.sheet('<div id="bsMaturity"></div>');
    await s.ctx.bsAppendMaturity(bg, SAM); await s.rest();
    return words(s.$('#bsMaturity'));
  };
  assert.match(await card(null), /Sam/);
  for (const table of ['athletes', 'measurements', 'athlete_sports']) assert.equal(await card(table), '', table);
});

// =====================================================================================================================
//  What is shared, what is saved, and what is listed again
// =====================================================================================================================

test('imported measurements are not offered as "on no roster" when the roster could not be read', async () => {
  const card = async answer => {
    const teams = [];
    const s = await signedIn('week', call => (call.table === 'team_memberships' ? answer() : office(call)), { real: ['insights'] });
    s.ctx.renderCompositionSharing = async (slot, { team }) => { teams.push(team); slot.textContent = 'the readings'; };
    s.ctx.renderApp('insights'); await s.rest(); await s.rest();
    assert.ok(s.$('#biImported'), 'Body Insights is drawn');
    return { teams, says: words(s.$('#biImported')) };
  };
  assert.deepEqual(await card(() => rows([{ team_id: 't1', teams: { id: 't1', name: 'Bears' } }])), { teams: [{ id: 't1', name: 'Bears' }], says: 'the readings' });
  assert.deepEqual(await card(() => rows([])), { teams: [null], says: 'the readings' });
  for (const [name, how] of Object.entries(FAILURES)) {
    const lost = await card(how);
    assert.deepEqual(lost.teams, [], name);
    assert.match(lost.says, /Could not load your imported measurements/, name);
  }
});

test('a goal is not saved for no sport because the sport could not be read', async () => {
  const saving = async sport => {
    const s = await signedIn('growth', call => (call.table === 'athlete_sports' && call.one ? sport() : office(call)));
    s.ctx.openAddGoal([]); await s.rest();
    await s.tap('#gs [data-k]'); await s.tap('#save');
    return { saved: s.db.of('goals', 'insert').flatMap(call => call.args.map(goal => goal.sport_key)), toasts: s.toasts, open: open(s) };
  };
  assert.deepEqual(await saving(() => rows({ sport_key: 'football' })), { saved: ['football'], toasts: ['Goal added'], open: 0 });
  assert.deepEqual(await saving(() => rows(null)), { saved: [null], toasts: ['Goal added'], open: 0 }, 'a child with no main sport');
  for (const [name, how] of Object.entries(FAILURES))
    assert.deepEqual(await saving(how), { saved: [], toasts: ['Could not save'], open: 1 }, name);
});

test('the lists of what a parent recorded say "not here yet" only when that is so', async () => {
  // The record is new, and an account it has not reached is told so. With no signal a parent was told the same.
  const lists = {
    'Readings you typed in': { go: s => s.ctx.openAdultTypedReadings(), table: 'adult_health_records', notYet: /aren.t available on this account yet/ },
    'Days you logged': { go: s => s.ctx.openAdultLoggedDays(), table: 'adult_nutrition_days', notYet: /aren.t available on this account yet/ },
    'Delete your training record?': { go: s => s.ctx.openAdultDeleteRecord(), table: 'adult_goals', notYet: /isn.t available on this account yet/ },
  };
  const counted = call => office(call) || (call.columns === 'guardian_id' ? { ...rows(null), count: 0 } : null);
  const whole = await signedIn('adult', counted);
  whole.ctx.openAdultDeleteRecord(); await whole.rest();
  assert.match(onTop(whole), /There's nothing in your training record to delete\./);
  for (const [title, { go, table, notYet }] of Object.entries(lists)) for (const [name, how] of Object.entries(FAILURES)) {
    let lost = false;
    const s = await signedIn('adult', call => (lost && call.table === table ? how() : counted(call)));
    lost = true;
    go(s); await s.rest();
    const said = onTop(s);
    assert.ok(said.startsWith(title), title + ': ' + said);
    if (how === noAnswer) { assert.match(said, /This could not load\. Check your connection and try again\./, title); assert.doesNotMatch(said, notYet, title); }
    else assert.match(said, notYet, title + ', ' + name);
  }
});

test('an exercise that was added does not bring the workout back with an empty list', async () => {
  const ITEM = { id: 'item-1', weekday: 1, title: 'Upper body', kind: 'strength' }, SQUAT = { id: 'ex-1', item_id: 'item-1', name: 'Goblet squat', position: 0 };
  const adding = async lost => {
    let saved = false;
    const s = await signedIn('adult', call => {
      if (call.table !== 'adult_schedule_exercises') return office(call);
      if (call.op === 'insert') { saved = true; return null; }
      return !saved ? rows([]) : lost ? noAnswer() : rows([SQUAT]);
    });
    s.ctx.openAdultItem(ITEM, []); s.type('#adExName', 'Goblet squat');
    await s.tap('#adExAdd');
    return s;
  };
  const listed = await adding(false);
  assert.match(onTop(listed), /Edit workout.*Goblet squat/);
  assert.equal(open(await adding(true)), 0, 'it used to say "No exercises yet."');
});
