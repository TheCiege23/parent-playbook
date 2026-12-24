// A save that finishes after the parent has gone on to something else.
//
// Found on 2026-12-23. Every save ended the same way: close the sheet, say so, open the section that shows it. A clip can
// take minutes to go up. Closing its sheet and going on with the Week ended with the Journey opening by itself. A save
// that failed said why in the sheet, which nobody was looking at any more. And a clip that had not gone up yet was put
// with whichever game was open by the time it did.
//
// These run the whole site (tests/support/stand-in-site.cjs). The database answers when the test lets it.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const { site, signedIn, open, shown, office, gate, rows } = require('./support/stand-in-site.cjs');
const { El } = require('./support/stand-in-page.cjs');

const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);

const GONE = "No answer: We can't reach Parent Playbook. Check your connection, or try again in a minute.";
const CLIP = { name: 'catch.mp4', type: 'video/mp4', size: 5e6 };
const SPORT = { id: 'sport-1', athlete_id: 'kid-1', sport_key: 'football', positions: ['RB'], level: 'Rec', is_primary: true, season_state: 'in_season', practice_days: [] };
const GRANT = { id: 'grant-1', athlete_id: 'kid-1', guardian_id: 'coach-1', role: 'coach' };
const answers = call => (call.table === 'athlete_access' && call.op === 'update' ? rows([{ id: GRANT.id }]) : office(call));
const focused = s => s.page.document.activeElement;

// What can be saved from a sheet: the section it is opened from, how, the section that shows it afterwards, and what is
// said when it worked and when it did not.
const SHEETS = {
  'a measurement': { from: 'growth', go: s => s.ctx.openAddMeasure('vertical_jump'), fill: { '#mv': '21' }, save: '#save', to: 'growth', done: ['Recorded'], failed: ['Could not save. ' + GONE] },
  'a goal': { from: 'growth', go: s => s.ctx.openAddGoal([]), pick: '#gs [data-k]', save: '#save', to: 'growth', done: ['Goal added'], failed: ['Could not save'] },
  'a milestone': { from: 'journey', go: s => s.ctx.openAddMilestone(), fill: { '#mt': 'First catch' }, save: '#save', to: 'journey', done: ['Milestone added ⭐'], failed: ['Could not save. ' + GONE] },
  'a clip': { from: 'journey', go: s => { s.ctx.openAddMedia([]); s.$('#mf').files = [CLIP]; }, save: '#save', to: 'journey', done: ['Added to the gallery 📸'], failed: ['Upload failed. ' + GONE] },
  'the season': { from: 'week', go: s => s.ctx.openSeasonState(SPORT), pick: '.pickcard', save: '#ssSave', to: 'week', done: ['Season updated'], failed: ['Could not save. ' + GONE] },
  'practice days': { from: 'week', go: s => s.ctx.openPracticeSchedule('football', {}), save: '#save', to: 'week', done: ['Schedule saved 📅'], failed: ['Could not save. ' + GONE] },
  'a sport': { from: 'profile', go: s => s.ctx.openSportEditor(SPORT, () => s.ctx.renderApp('profile')), save: '#spsave', to: 'profile', done: ['Saved'], failed: ['Could not save. ' + GONE] },
  'who can see the child': { from: 'profile', go: s => s.ctx.confirmRemoveAthleteAccess(GRANT), save: '#accessRemoveYes', to: 'profile', done: ['Access removed'],
    failed: ['Could not remove access. Reload Profile or check your connection, then retry.'] },
  'the parent\'s name': { from: 'account', go: s => s.ctx.openEditMyName('Pat'), save: '#gnSave', to: 'account', done: ['Saved'], failed: ['Could not save. ' + GONE] },
  'a training goal': { from: 'adult', go: s => s.ctx.openAdultGoal(), save: '#adGoalSave', to: 'adult', done: [], failed: ['Could not save the goal'] },
};
async function saving({ from, go, fill = {}, pick, save }) {
  const s = await signedIn(from, answers);
  go(s); await s.rest();
  assert.equal(open(s), 1);
  for (const [field, text] of Object.entries(fill)) s.type(field, text);
  if (pick) await s.tap(pick);
  s.toasts.length = s.drawn.length = 0;
  return { s, answer: await s.unanswered(() => s.tap(save)) };
}
// Something on the page the parent is in the middle of.
function busy(s) {
  s.$('#screen').innerHTML = '<input id="typing"/>';
  s.$('#typing').focus(); s.scrollY = 300; s.drawn.length = 0;
}

test('a save that finishes after its sheet was closed leaves the parent where they are', async () => {
  for (const [name, sheet] of Object.entries(SHEETS)) for (const works of [true, false]) {
    const label = name + (works ? '' : ', failing'), { s, answer } = await saving(sheet);
    assert.equal(await s.back(), true);
    assert.equal(open(s), 0, label + ': Back closes the sheet');
    const elsewhere = sheet.from === 'account' ? 'profile' : 'account';
    s.ctx.renderApp(elsewhere); await s.rest();
    busy(s);
    const page = shown(s);
    await answer(works);
    assert.deepEqual(s.toasts, works ? sheet.done : sheet.failed, label);
    assert.deepEqual([shown(s) === page, s.drawn, s.hash(), open(s), s.scrollY, focused(s).id], [true, [], '#' + elsewhere, 0, 300, 'typing'], label);
    // And the next tap works as ever.
    s.ctx.renderApp('growth'); await s.rest();
    assert.equal(s.hash(), '#growth', label);
  }
});

test('somebody still on the section that shows it sees it there, at the same place on the page', async () => {
  for (const [name, sheet] of Object.entries(SHEETS)) {
    const { s, answer } = await saving(sheet);
    await s.back();
    s.scrollY = 300;
    const page = shown(s), entries = s.hashes().length;
    await answer();
    assert.notEqual(shown(s), page, name + ' is drawn again');
    assert.deepEqual([s.hash(), s.scrollY, s.hashes().length, open(s)], ['#' + sheet.to, 300, entries, 0], name);
  }
  // On the Week, which gathers what is saved elsewhere, too.
  const { s, answer } = await saving(SHEETS['a goal']);
  await s.back();
  s.ctx.renderApp('week'); await s.rest();
  s.drawn.length = 0; s.scrollY = 300;
  await answer();
  assert.deepEqual([s.toasts, s.drawn, s.hash(), s.scrollY], [['Goal added'], ['week'], '#week', 300]);
});

test('and somebody who waited is taken to it, as before', async () => {
  for (const [name, sheet] of Object.entries(SHEETS)) {
    const { s, answer } = await saving(sheet), page = shown(s);
    await answer();
    assert.deepEqual([s.toasts, open(s), s.hash()], [sheet.done, 0, '#' + sheet.to], name);
    assert.notEqual(shown(s), page, name);
    // One that failed stays open, with its reason in it and nothing over it.
    const again = await saving(sheet);
    await again.answer(false);
    assert.equal(open(again.s), 1, name);
    if (sheet.failed[0].endsWith(GONE) || name === 'who can see the child')
      assert.deepEqual([again.s.toasts, again.s.page.body.querySelectorAll('.err').map(el => el.textContent).filter(Boolean)], [[], sheet.failed], name);
  }
});

test('a save cannot take the cursor back from what the parent is typing in', async () => {
  // The page underneath has not changed, so what the sheet was opened from is still there to be given the focus.
  const s = await signedIn('account', answers);
  s.$('#acctBack').focus();
  s.ctx.openAddMeasure('vertical_jump'); s.type('#mv', '21');
  const answer = await s.unanswered(() => s.tap('#save'));
  await s.back();
  assert.equal(focused(s).id, 'acctBack', 'closing the sheet gives it back');
  s.$('#toAdult').focus();
  await answer();
  assert.deepEqual([s.toasts, focused(s).id], [['Recorded'], 'toAdult']);
});

test('a save that finishes while the next section is loading leaves that section complete', async () => {
  // It is drawn again with what was saved, by a draw that overtakes the one that was opening it. The focus, and the
  // place somebody is coming back to, were left to the one that never finished.
  const saves = async s => {
    s.ctx.openAddMeasure('vertical_jump'); await s.rest(); s.type('#mv', '21');
    const saved = await s.unanswered(() => s.tap('#save'));
    await s.back();
    return saved;
  };
  const on = await signedIn('growth', answers, { real: ['journey'] });
  let saved = await saves(on), opened = await on.unanswered(() => { on.ctx.renderApp('journey'); });
  assert.notEqual(focused(on).id, 'screen', 'still loading');
  await saved();
  assert.deepEqual([focused(on).id, on.hash(), on.scrollY], ['screen', '#journey', 0]);
  await opened();
  assert.deepEqual([focused(on).id, on.toasts], ['screen', ['Recorded']]);

  const back = await signedIn('week', answers, { real: ['week'] });
  back.scrollY = 800;
  back.ctx.renderApp('growth'); await back.rest();
  assert.equal(back.scrollY, 0);
  saved = await saves(back); opened = await back.unanswered(() => back.browser.press(-1));
  assert.deepEqual([back.hash(), back.scrollY], ['#week', 0], 'still loading');
  await saved(); await opened();
  assert.deepEqual([focused(back).id, back.scrollY], ['screen', 800]);
  // And only once: drawn again later, it stays where the parent has it.
  back.$('#screen').innerHTML += '<input id="typing"/>'; back.$('#typing').focus(); back.scrollY = 300;
  back.ctx.renderApp('week', false, { stay: true }); await back.rest();
  assert.equal(back.scrollY, 300);
});

test('ticking off a day gives the focus back to its tick, which was off while it saved', async () => {
  // Practice every day, so that there is one to tick on whatever day of the week this runs.
  const daily = { ...SPORT, practice_days: [0, 1, 2, 3, 4, 5, 6] };
  const s = await signedIn('week', call => (call.table === 'athlete_sports' ? rows([daily]) : answers(call)), { real: ['week'] });
  const tick = s.$('[data-tick]'), same = `[data-tick="${tick.getAttribute('data-tick')}"]`;
  tick.focus();
  const saved = await s.unanswered(() => { tick.click(); }, 'sessions');
  assert.equal(tick.disabled, true);
  El.focused = null;      // a browser takes the focus off a control that is switched off
  await saved();
  assert.notEqual(s.$(same), tick, 'the week is drawn again');
  assert.equal(focused(s), s.$(same));
});

test('"Mark done" on today\'s card becomes "Undo" with the focus still on it, and "Undo" becomes "Mark done"', async () => {
  // One button takes the place of the other. The one that was pressed was gone, and the focus went to the top of the Week.
  const daily = { ...SPORT, practice_days: [0, 1, 2, 3, 4, 5, 6] }, done = [];
  const s = await signedIn('week', call => {
    if (call.table === 'athlete_sports') return rows([daily]);
    if (call.table !== 'sessions') return answers(call);
    if (call.op === 'upsert') done.push(call.args);
    if (call.op === 'delete') done.length = 0;
    return rows(call.op === 'select' ? done.slice() : []);
  }, { real: ['week'] });
  for (const [from, to, kept] of [['#todayDone', '#todayUndo', 1], ['#todayUndo', '#todayDone', 0], ['#todayDone', '#todayUndo', 1]]) {
    const pressed = s.$(from);
    assert.ok(pressed, from); assert.equal(s.$(to), null, to + ' is not there as well');
    pressed.focus();
    const saved = await s.unanswered(() => { pressed.click(); }, 'sessions');
    El.focused = null;    // off while it saves
    await saved();
    assert.equal(done.length, kept);
    assert.ok(s.$(to), from + ' became ' + to);
    assert.equal(focused(s), s.$(to));
  }
});

test('after a save the focus is where it was, and not at the top of the page', async () => {
  // Drawing the section again threw away the control that had it.
  const s = await signedIn('growth', answers, { real: ['growth', 'journey'] });
  const record = s.$('#addMeas');
  record.focus(); await s.tap('#addMeas'); s.type('#mv', '21');
  await s.tap('#save');
  assert.deepEqual([s.toasts, open(s), s.$('#addMeas') === record], [['Recorded'], 0, false], 'saved, and the section drawn again');
  assert.equal(focused(s), s.$('#addMeas'));

  // The control is gone: the section has it. The same when it had lost the focus before that, being off while it saved.
  s.$('#screen').innerHTML += '<button id="undo">Undo</button>'; s.$('#undo').focus();
  s.ctx.renderApp('growth'); await s.rest();
  assert.equal(focused(s), s.$('#screen'));
  s.$('#screen').innerHTML += '<button id="mark">Mark done</button>'; s.$('#mark').focus(); await s.tap('#mark'); s.$('#mark').remove();
  assert.equal(focused(s), s.page.body);
  s.ctx.renderApp('growth'); await s.rest();
  assert.equal(focused(s), s.$('#screen'));
  // Somebody who has moved on in the meantime is left where they are.
  const drawn = await s.unanswered(() => { s.ctx.renderApp('growth'); }), profile = s.$('#nav').querySelectorAll('button').at(-1);
  profile.focus();
  await drawn();
  assert.ok(s.$('#addMeas'), 'drawn');
  assert.equal(focused(s), profile);
  // A redraw nobody asked for does not fetch it.
  s.$('#screen').innerHTML += '<button id="mark">Mark done</button>'; s.$('#mark').focus(); s.$('#mark').remove();
  s.ctx.renderApp('growth', false, { stay: true }); await s.rest();
  assert.equal(focused(s), s.page.body);

  // A game is saved in the first of two sheets, and the Journey is drawn again behind the second.
  s.ctx.renderApp('journey'); await s.rest();
  const log = s.$('#logGame');
  log.focus(); await s.tap('#logGame'); s.type('#lgDate', '2026-09-12'); await s.tap('#lgSave');
  assert.ok(s.$('#lgFiles'));
  assert.notEqual(s.$('#logGame'), log, 'drawn again');
  assert.ok(s.$('.sheet').contains(focused(s)), 'the sheet over it keeps the focus');
  await s.back();
  assert.equal(focused(s), s.$('#logGame'));
});

test('a page opened since is not drawn over', async () => {
  const s = await signedIn('account', answers);
  s.ctx.openEditMyName('Pat');
  const answer = await s.unanswered(() => s.tap('#gnSave'));
  await s.back(); await s.tap('#myOrg');
  const page = shown(s);
  assert.ok(s.$('#orgNew'));
  await answer();
  assert.deepEqual([shown(s) === page, s.toasts, s.hash()], [true, ['Saved'], '#account']);
});

test('what a sheet said before it was closed is not said again', async () => {
  const s = await signedIn('week');
  const bg = s.ctx.sheet('<h3>Anything</h3><p class="err" id="e1">Pick a date.</p><button id="b">Save</button>');
  bg.remove(); await s.rest();
  bg.querySelector('#b').innerHTML = 'Saving'; await s.rest();
  assert.deepEqual(s.toasts, []);
  bg.querySelector('#e1').textContent = ''; await s.rest();
  bg.querySelector('#e1').textContent = 'Pick a date.'; await s.rest();
  bg.querySelector('#b').innerHTML = 'Save'; await s.rest();
  assert.deepEqual(s.toasts, ['Pick a date.'], 'said afresh, it is, and once');
});

test('a sheet closed twice does not swallow the next tap', async () => {
  const s = await signedIn('week');
  const bg = s.ctx.sheet('<h3>Anything</h3>');
  bg.remove(); bg.remove(); await s.rest();
  s.ctx.renderApp('growth'); await s.rest();
  assert.equal(s.hash(), '#growth');
});

// =====================================================================================================================
//  A game, its clips, and its second step
// =====================================================================================================================

const logging = async (s, opponent) => { s.ctx.openLogGame(); await s.rest(); s.$('#lgDate').value = '2026-09-12'; s.type('#lgOpp', opponent); };
const gameNow = s => s.run('LG.id');

test('a game closed while it saves is saved, and its second step does not open by itself', async () => {
  for (const from of ['journey', 'account']) for (const works of [true, false]) {
    const s = await signedIn(from);
    await logging(s, 'Hawks');
    s.drawn.length = 0;
    const answer = await s.unanswered(() => s.tap('#lgSave'), 'games');
    await s.back();
    await answer(works);
    assert.deepEqual([s.toasts, open(s), s.hash()], [works ? ['Game saved'] : ['Could not save. ' + GONE], 0, '#' + from]);
    assert.deepEqual(s.drawn, works && from === 'journey' ? ['journey'] : []);
  }
  // Left open, it goes on to the second step.
  const s = await signedIn('journey');
  await logging(s, 'Hawks');
  await s.tap('#lgSave');
  assert.ok(s.$('#lgFiles'));
  assert.deepEqual([s.toasts, open(s)], [[], 1]);
});

test('a game kept on the phone, and closed, says when it will be sent', async () => {
  const s = await signedIn('journey'), turn = gate();
  s.ctx.owQueue = async () => { await turn.waiting; return true; };
  await logging(s, 'Hawks');
  s.ctx.navigator.onLine = false; s.drawn.length = 0;
  await s.tap('#lgSave'); await s.back();
  turn.open(); await s.rest();
  // The Journey cannot be read with no signal, so what is showing is left alone.
  assert.deepEqual([s.toasts, s.drawn, open(s)], [['Game saved. It will sync when you\'re back online'], [], 0]);
});

test('clips that finish going up later do not bring the Journey back', async () => {
  const s = await signedIn('journey');
  await logging(s, 'Hawks'); await s.tap('#lgSave');
  s.$('#lgFiles').files = [CLIP];
  const answer = await s.unanswered(() => s.tap('#lgDone'), 'storage:athlete-media');
  await s.back(); s.ctx.renderApp('account'); await s.rest();
  const page = shown(s);
  await answer();
  assert.deepEqual([s.toasts, shown(s) === page, s.hash()], [['Game saved'], true, '#account']);
});

test('a clip still going up stays with its own game when another one is logged', async () => {
  // The notes are saved first and the clip goes up after them, so there are two moments to leave at.
  for (const [table, works] of [['games', true], ['storage:athlete-media', true], ['storage:athlete-media', false]]) {
    const s = await signedIn('journey'), kept = [];
    // What the phone keeps for later, when the clip could not go up.
    s.ctx.owQueueMedia = async (files, to) => { if (!to.force) return { files: [] }; kept.push(to.gameId); return { queued: files.length, files }; };
    await logging(s, 'Hawks');
    await s.tap('#lgSave');
    const first = gameNow(s);
    s.$('#lgFiles').files = [CLIP];
    const answer = await s.unanswered(() => s.tap('#lgDone'), table);
    await s.back();
    await logging(s, 'Bears');
    const second = gameNow(s);
    assert.notEqual(second, first);
    await answer(works);
    if (works) assert.deepEqual(s.db.of('media', 'insert').map(call => call.args.game_id), [first]);
    else assert.deepEqual(kept, [first]);
    assert.deepEqual(s.toasts, [works ? 'Game saved' : 'Game saved. 1 file still uploading']);
    // The second game is still being filled in, on its own first step.
    assert.deepEqual([open(s), s.$('#lgOpp').value, gameNow(s)], [1, 'Bears', second]);
  }
});

test('a game is saved as it was when Save was tapped', async () => {
  const s = await signedIn('journey'), turn = gate();
  // Another change to the same game is being sent, so this one waits its turn.
  s.ctx.owGameGuard = async (id, save) => { await turn.waiting; return save(); };
  await logging(s, 'Hawks');
  await s.tap('#lgSave');
  await s.back();
  await logging(s, 'Bears');
  turn.open(); await s.rest();
  assert.deepEqual(s.db.of('games', 'upsert').map(call => call.args.opponent), ['Hawks']);
});

// =====================================================================================================================
//  Saves made straight from a section
// =====================================================================================================================

const DRILL = { title: 'High and tight', why: 'Keeps hold of it.' }, OTHER = { title: 'Ladder feet', why: 'Quick feet.' };

test('a day marked done after its page was left', async () => {
  const marked = async () => {
    const s = await signedIn('week');
    s.ctx.openActivity(DRILL, { date: '2026-12-21', title: DRILL.title }); await s.rest();
    const answer = await s.unanswered(() => s.tap('#actDone'), 'sessions');
    await s.back();
    assert.equal(s.hash(), '#week');
    s.drawn.length = 0;
    return { s, answer };
  };
  // Back on the Week: the tick appears there, where they are.
  const week = await marked();
  week.s.scrollY = 300;
  await week.answer();
  assert.deepEqual([week.s.toasts, week.s.drawn, week.s.hash(), week.s.scrollY, week.s.state.activity], [['Nice work 💪'], ['week'], '#week', 300, null]);

  // Reading another one: it stays open, and the first says it is done.
  const other = await marked();
  other.s.ctx.openActivity(OTHER, { date: '2026-12-22', title: OTHER.title }); await other.s.rest();
  await other.answer();
  assert.deepEqual([other.s.toasts, other.s.drawn, other.s.hash(), other.s.state.activity.act.title], [['Nice work 💪'], [], '#activity', OTHER.title]);
  assert.match(other.s.says(), /Ladder feet/);

  // Waited for: back to the Week, with the activity finished with.
  const s = await signedIn('week');
  s.ctx.openActivity(DRILL, { date: '2026-12-21', title: DRILL.title }); await s.rest();
  s.drawn.length = 0;
  await s.tap('#actDone');
  assert.deepEqual([s.toasts, s.drawn, s.hash(), s.state.activity], [['Nice work 💪'], ['week'], '#week', null]);
});

test('the other changes to a day, finished after its page was left', async () => {
  const day = { date: '2026-12-21', title: DRILL.title, kind: 'practice', weekStart: '2026-12-21' };
  const changes = {
    'a tick taken back': { ctx: { done: true }, tap: '#actDone', table: 'sessions', done: [] },
    'a practice called off': { ctx: { teamSession: true }, tap: '#actCancel', table: 'schedule_exceptions', done: ['Marked cancelled — plan updated'] },
    'the week changed': { ctx: { changeOptions: { day: 0, title: DRILL.title, moveTo: [2], swapFor: [] } }, sheet: '#actChange', tap: '[data-change-skip]', table: 'week_exceptions', done: ['This week is updated'] },
    'the change undone': { ctx: { changedHere: true }, tap: '#actUndoChange', table: 'week_exceptions', done: ['Back to the plan'] },
  };
  for (const [name, { ctx, sheet, tap, table, done }] of Object.entries(changes)) {
    const begun = async () => {
      const s = await signedIn('week');
      s.ctx.openActivity(DRILL, { ...day, ...ctx }); await s.rest();
      if (sheet) await s.tap(sheet);
      const answer = await s.unanswered(() => s.tap(tap), table);
      s.drawn.length = 0;
      return { s, answer };
    };
    const leave = async s => { while (s.hash() !== '#week') await s.back(); s.drawn.length = 0; };
    const week = await begun();
    await leave(week.s); week.s.scrollY = 300;
    await week.answer();
    assert.deepEqual([week.s.toasts, week.s.drawn, week.s.hash(), week.s.scrollY, week.s.state.activity], [done, ['week'], '#week', 300, null], name);

    const other = await begun();
    await leave(other.s);
    other.s.ctx.openActivity(OTHER, { date: '2026-12-22', title: OTHER.title }); await other.s.rest();
    await other.answer();
    assert.deepEqual([other.s.toasts, other.s.drawn, other.s.hash(), other.s.state.activity && other.s.state.activity.act.title], [done, [], '#activity', OTHER.title], name);

    const waited = await begun();
    await waited.answer();
    assert.deepEqual([waited.s.toasts, waited.s.drawn, waited.s.hash(), waited.s.state.activity, open(waited.s)], [done, ['week'], '#week', null, 0], name);
  }
});

test('what is tapped on a section and finishes after it was left does not bring the parent back', async () => {
  const GOAL = { id: 'goal-1', athlete_id: 'kid-1', key: 'speed', label: 'Get faster', type: 'physical', status: 'active', created_at: '2026-12-01T00:00:00Z' };
  const SCAN = { id: 'scan-1', athlete_id: 'kid-1', captured_at: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', measured_on: '2026-12-01', status: 'complete' };
  const taps = {
    'a goal achieved': { on: 'growth', tap: '[data-achieve]', table: 'goals', done: ['Goal achieved 🏆'], failed: ['Could not update'] },
    'a goal removed': { on: 'growth', tap: '[data-delgoal]', table: 'goals', done: ['Goal removed'], failed: ['Could not remove'] },
    'a scan deleted': { on: 'scan', tap: '[data-del-scan]', table: 'body_scan_assessments', done: ['Scan deleted'], failed: ['Could not delete that scan'] },
    'another main sport': { on: 'profile', tap: '[data-primary]', table: 'athlete_sports', done: ['Primary sport updated'], failed: ['Could not update'] },
    'a training goal removed': { on: 'adult', tap: '[data-adult-goal-remove]', table: 'adult_goals', done: [], failed: ['Could not remove that goal'] },
    'a workout ticked': { on: 'adult', tap: '[data-adult-done]', table: 'adult_workout_logs', done: [], failed: ['Could not save that'] },
    'a meal removed': { on: 'adult', first: '[data-adult-section="eating"]', tap: '[data-adult-meal-remove]', table: 'adult_meal_plan_items', done: [], failed: ['Could not remove that meal'] },
    'the league\'s weight limit': { on: 'profile', fill: ['#pwLimit', '130'], tap: '#pwSave', table: 'athlete_sports', done: ['Saved'], failed: ['Could not save'] },
  };
  const record = call => {
    if (call.op !== 'select') return call.returning ? rows([{ id: 'done' }]) : null;
    switch (call.table) {
      case 'goals': return rows([GOAL]);
      case 'body_scan_assessments': return rows([SCAN]);
      case 'athlete_sports': return rows([SPORT, { ...SPORT, id: 'sport-2', sport_key: 'soccer', positions: [], is_primary: false }]);
      case 'adult_goals': return rows([{ id: 'aim-1', kind: 'strength', label: 'Deadlift', status: 'active' }]);
      case 'adult_meal_plan_items': return rows([{ id: 'meal-1', planned_on: call.filters.find(([kind]) => kind === 'gte')[2], slot: 'dinner', title: 'Chili' }]);
      case 'adult_schedule_items': return rows([0, 1, 2, 3, 4, 5, 6].map(day => ({ id: 'item-' + day, weekday: day, title: 'Upper body', kind: 'strength', duration_min: 30 })));
    }
    return office(call);
  };
  for (const [name, { on, first, fill, tap, table, done, failed }] of Object.entries(taps)) {
    const begun = async () => {
      const s = await signedIn(on, record, { real: ['growth', 'scan', 'profile'] });
      s.ctx.confirm = () => true;
      if (first) await s.tap(first);
      if (fill) s.type(...fill);
      s.toasts.length = 0;
      const button = s.page.body.querySelectorAll(tap).find(el => !el.disabled);
      return { s, answer: await s.unanswered(() => s.tap(button), table) };
    };
    for (const works of [true, false]) {
      const { s, answer } = await begun();
      s.ctx.renderApp('account'); await s.rest();
      busy(s);
      const page = shown(s);
      await answer(works);
      assert.deepEqual(s.toasts, works ? done : failed, name);
      assert.deepEqual([shown(s) === page, s.hash(), focused(s).id], [true, '#account', 'typing'], name + (works ? '' : ', failing'));
    }
    // Still there: the section is drawn with the change in it.
    const { s, answer } = await begun(), page = shown(s);
    await answer();
    assert.deepEqual([shown(s) === page, s.hash(), s.toasts], [false, '#' + on, done], name);
  }
});

test('an exercise added to a workout that was closed does not open the workout again', async () => {
  const ITEM = { id: 'item-1', weekday: 1, title: 'Upper body', kind: 'strength' };
  const adding = async () => {
    const s = await signedIn('adult');
    s.ctx.openAdultItem(ITEM, []); s.type('#adExName', 'Goblet squat');
    return { s, answer: await s.unanswered(() => s.tap('#adExAdd'), 'adult_schedule_exercises') };
  };
  const closed = await adding();
  await closed.s.back(); await closed.answer();
  assert.deepEqual([open(closed.s), closed.s.hash(), closed.s.toasts], [0, '#adult', []]);
  // Left open, it comes back with the exercise in it.
  const waited = await adding();
  await waited.answer();
  assert.equal(open(waited.s), 1);
  assert.match(waited.s.page.body.children.at(-1).textContent, /Edit workout/);
});

test('a reading deleted from a list that was closed', async () => {
  const READING = { id: 'r1', metric_key: 'weight', value: 180, unit: 'lb', measured_on: '2026-12-01', created_at: '2026-12-01T00:00:00Z' };
  const deleting = async () => {
    let there = true;
    const s = await signedIn('adult', call => {
      if (call.table !== 'adult_health_records') return office(call);
      if (call.op === 'delete') { there = false; return rows([{ id: 'r1' }]); }
      return rows(there ? [READING] : []);
    });
    s.ctx.confirm = () => true;
    s.ctx.openAdultTypedReadings(); await s.rest();
    return { s, answer: await s.unanswered(() => s.tap('[data-adult-reading-delete]'), 'adult_health_records') };
  };
  const gone = await deleting();
  await gone.s.back(); gone.s.ctx.renderApp('growth'); await gone.s.rest();
  busy(gone.s);
  const page = shown(gone.s);
  await gone.answer();
  assert.deepEqual([gone.s.toasts, shown(gone.s) === page, gone.s.hash(), focused(gone.s).id], [['Reading deleted'], true, '#growth', 'typing']);
  const waited = await deleting(), before = shown(waited.s);
  await waited.answer();
  assert.deepEqual([waited.s.toasts, open(waited.s), shown(waited.s) === before], [['Reading deleted'], 1, false], 'the section under the list shows it is gone');
});

// =====================================================================================================================
//  Four that mattered more
// =====================================================================================================================

test('a child is not added when the question about it was closed', async () => {
  // Left over from a sign-up: "Finish Riley's profile?". It asks for the household first, and only then adds.
  const asked = async leave => {
    const local = new Map(), s = await signedIn('week', office, { local });
    s.run(`ob.athlete = { ...ob.athlete, first:'Riley', bd:'2016-06-01' }; ob.email = '${s.state.user.email}'; obStash()`);
    s.ctx.offerPendingProfile(); await s.rest();
    const answer = await s.unanswered(() => s.tap('#pendingAdd'), 'family_members');
    if (leave) await s.back();
    await answer();
    return { kept: local.has('pp_pending_profile'), adding: /Setting up|Building|Riley/.test(s.says()), open: open(s), s };
  };
  const closed = await asked(true);
  assert.deepEqual([closed.kept, closed.adding, closed.open, closed.s.hash()], [true, false, 0, '#week'], 'it is asked again the next time');
  assert.equal((await asked(false)).open, 0);
});

test('a team code that was skipped while it was being checked is not used', async () => {
  // Using it puts the child on the team's roster, where whoever runs the roster can see them.
  const checking = async leave => {
    const code = gate(), s = await site({ at: '/', answer: call => (call.table === 'rpc:team_by_code' ? code.waiting : null) });
    await s.tap('[data-start]');
    await s.tap('#obWelcomeCode'); s.type('#tcIn', 'BEARS26');
    await s.tap('#tcGo');
    if (leave) { await s.tap('#tcNo'); s.type('#cf', 'Kim'); }
    code.open(rows([{ id: 'team-1', name: 'Bears', sport_key: 'football', level: 'Rec', practice_days: [1, 3] }])); await s.rest();
    return s;
  };
  const skipped = await checking(true);
  assert.deepEqual([skipped.run('ob.teamCode||null'), skipped.run('ob.teamId||null'), open(skipped), skipped.$('#cf').value], [null, null, 0, 'Kim']);
  const used = await checking(false);
  assert.deepEqual([used.run('ob.teamCode'), used.run('ob.teamName'), open(used)], ['BEARS26', 'Bears', 0]);
});

test('a contribution is sent whole, or not at all, once it has been submitted', async () => {
  const submitting = async table => {
    const s = await signedIn('journey');
    s.ctx.openStoryContribution('kid-1'); await s.rest();
    s.type('#scTitle', 'Sixty yards'); s.$('#scFile').files = [CLIP];
    return { s, answer: await s.unanswered(() => s.tap('#scSave'), table) };
  };
  const sent = s => [s.db.of('story_contributions', 'insert').length, s.db.of('storage:story-contributions', 'upload').length, s.db.of('story_contributions', 'delete').length];
  // Closed after the entry was made and before its clip had gone up.
  const closed = await submitting('story_contributions');
  await closed.s.back(); await closed.answer();
  assert.deepEqual([sent(closed.s), closed.s.toasts, open(closed.s)], [[1, 1, 0], ['Submitted for parent approval'], 0]);
  // The clip does not go up: the entry goes too, and that is said.
  const lost = await submitting('storage:story-contributions');
  await lost.s.back(); await lost.answer(false);
  assert.deepEqual([sent(lost.s), lost.s.toasts, open(lost.s)], [[1, 1, 1], [GONE], 0]);
});

test('a contribution approved in a sheet that was closed says so if it was not', async () => {
  const WAITING = { id: 'note-1', athlete_id: 'kid-1', author_id: 'coach-1', title: 'Great game', note: 'Held on.', kind: 'note', status: 'pending', storage_path: null };
  for (const works of [true, false]) {
    const s = await signedIn('journey', call => (call.table === 'story_contributions' && call.op === 'select' ? rows([WAITING]) : office(call)));
    s.ctx.openStoryCollaboration(); await s.rest();
    const answer = await s.unanswered(() => s.tap('[data-decision="approved"]'), 'rpc:review_story_contribution');
    await s.back(); await answer(works);
    assert.deepEqual([s.toasts, open(s)], [works ? [] : ['Could not save. Your change was not applied.'], 0]);
  }
});
