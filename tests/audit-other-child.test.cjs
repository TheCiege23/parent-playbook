// A save belongs to the child it was made for.
//
// Found on 2026-12-24, by reading every save for what it still needs to know once an answer has come back. A household
// has more than one child, and switching between them takes two taps. A save that had to wait looked up "the child who is
// open" when its turn came, so a photo of Sam's touchdown, Sam's height or Sam's goal was written to Ann. The rest of
// the file is about the same few minutes: photos that went up twice, notes that were lost on the way back, and a sheet
// that reported on something else than what had happened.
//
// These run the whole site (tests/support/stand-in-site.cjs). The database answers when the test lets it.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const { signedIn, open, office, gate, rows, SAM } = require('./support/stand-in-site.cjs');
const { noAnswer } = require('./support/stand-in-page.cjs');

const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);

const ANN = { id: 'kid-2', first_name: 'Ann', family_id: 'fam-1', birthdate: '2013-03-01' };
const BEN = { id: 'kid-3', first_name: 'Ben', family_id: 'fam-1', birthdate: '2010-03-01' };
const BOTH = { children: [SAM, ANN] };
const about = call => (call.filters.find(([, column]) => column === 'athlete_id') || [])[2];
const sport = (kid, more = {}) => ({ id: 'sport-' + kid, athlete_id: kid, sport_key: 'football', positions: ['RB'], level: 'Rec', is_primary: true, season_state: 'in_season', practice_days: [0, 1, 2, 3, 4, 5, 6], ...more });
const GAME = { id: 'game-1', athlete_id: 'kid-1', sport_key: 'football', game_date: '2026-12-20', opponent: 'Hawks', home_away: 'home', season: 'Fall 2026 U12', our_score: 1, their_score: 0, result: 'win', stats: {}, notes: 'old note', note_improve: null };
const photo = name => ({ name, type: 'image/jpeg', size: 2000 });
const lost = { data: null, error: { message: 'Failed to fetch' } };

// The way a parent does it: the name at the top, then the other child.
async function switchTo(s, child) {
  s.ctx.openSwitch(); await s.rest();
  await s.tap(`[data-id="${child.id}"]`);
  assert.equal(s.state.active.id, child.id);
}
// The outbox, held in memory. `s.refuse(op)` makes the phone turn one down, as it does with no room left.
function outbox(s) {
  const box = new Map();
  s.ctx.owTx = async (mode, fn) => { fn({ put(op) { if (s.refuse && s.refuse(op)) throw new Error('QuotaExceededError'); box.set(op.id, { ...op }); }, delete(id) { box.delete(id); } }); };
  s.ctx.owAll = async () => [...box.values()].map(op => ({ ...op }));
  return () => [...box.values()];
}
const uploads = s => s.db.of('storage:athlete-media', 'upload');
const writes = s => s.db.calls.filter(call => ['insert', 'update', 'upsert', 'delete'].includes(call.op) && !['usage_events', 'access_log'].includes(call.table));

// ---------------------------------------------------------------------------------------------------------------------
// Whose it is
// ---------------------------------------------------------------------------------------------------------------------
test('photos of a game go to the child who played it, though another child is open by the time they go up', async () => {
  const s = await signedIn('journey', office, BOTH);
  s.ctx.openLogGame(); await s.rest();
  await s.tap('#lgSave');
  s.$('#lgFiles').files = [photo('touchdown.jpg')];
  const answer = await s.unanswered(() => s.tap('#lgDone'), 'games');
  await s.back();
  await switchTo(s, ANN);
  await answer(); await s.rest(40);
  assert.deepEqual(uploads(s).map(call => call.path.split('/')[0]), ['kid-1']);
  assert.deepEqual(s.db.of('media').filter(call => call.op !== 'select').map(call => [call.args].flat()[0].athlete_id), ['kid-1']);
});

test('nor are they kept on the phone for the other child when they do not go up', async () => {
  const wait = gate();
  let down = true;
  const s = await signedIn('journey', call => {
    if (call.table === 'storage:athlete-media' && call.op === 'upload' && down) return wait.waiting.then(() => lost);
    return office(call);
  }, BOTH);
  const box = outbox(s);
  s.ctx.openLogGame(); await s.rest();
  await s.tap('#lgSave');
  s.$('#lgFiles').files = [photo('touchdown.jpg')];
  await s.tap('#lgDone');
  await s.back();
  await switchTo(s, ANN);
  wait.open(); await s.rest(40);
  assert.deepEqual(box().map(op => [op.kind_op, op.athlete_id, op.path.split('/')[0]]), [['media_upload', 'kid-1', 'kid-1']]);
  down = false;
  await s.run('owFlush()'); await s.rest(40);
  const row = s.db.of('media', 'upsert').at(-1).args;
  assert.deepEqual([row.athlete_id, row.game_id], ['kid-1', s.db.of('games', 'upsert').at(-1).args.id]);
  assert.deepEqual(box(), []);
});

test('a training session opened for one child cannot be ticked for another', async () => {
  const s = await signedIn('week', call => (call.table === 'athlete_sports' ? rows([sport(about(call) || 'kid-1')]) : office(call)), { ...BOTH, real: ['week'] });
  const date = s.run('isoDay(new Date())');
  s.ctx.openActivity({ title: "Sam's drill", how: ['x'] }, { date, title: "Sam's drill", kind: 'train', week: 3 }); await s.rest();
  assert.equal(s.hash(), '#activity');
  s.ctx.renderApp('profile'); await s.rest();
  await switchTo(s, ANN);
  // Back as far as it goes. The session is one of the pages on the way.
  for (let i = 0; i < 8 && await s.back(); i++) {
    if (s.$('#screen')) assert.doesNotMatch(s.says(), /Sam's drill/);
    assert.equal(s.$('#actDone'), null);
  }
  assert.deepEqual(s.db.of('sessions', 'upsert'), []);
  // For the child it was opened for, it is still there on the way back.
  const same = await signedIn('week', office);
  same.ctx.openActivity({ title: "Sam's drill", how: ['x'] }, { date, title: "Sam's drill", kind: 'train', week: 3 }); await same.rest();
  same.ctx.renderApp('profile'); await same.rest();
  await same.back();
  assert.match(same.says(), /Sam's drill/);
});

test('a goal goes to the child it was picked for', async () => {
  const s = await signedIn('growth', office, BOTH);
  s.ctx.openAddGoal([]); await s.rest();
  await s.tap('#gs [data-k]');
  const answer = await s.unanswered(() => s.tap('#save'), 'athlete_sports');
  await s.back();
  await switchTo(s, ANN);
  await answer();
  assert.deepEqual(s.db.of('goals', 'insert').map(call => [call.args].flat()[0].athlete_id), ['kid-1']);
});

test('taking back a change of main sport touches only the child it was for', async () => {
  const wait = gate();
  let nth = 0;
  const s = await signedIn('profile', call => {
    if (call.table !== 'athlete_sports' || call.op !== 'update') return office(call);
    nth++;
    return nth === 1 ? rows([{ id: 'old-sam' }]) : nth === 2 ? wait.waiting.then(() => rows([])) : rows([{ id: 'x' }]);
  }, BOTH);
  s.run('setPrimarySport("new-sam", null)'); await s.rest();
  await switchTo(s, ANN);
  wait.open(); await s.rest();
  assert.deepEqual(s.toasts, ['Could not update']);
  const updates = s.db.of('athlete_sports', 'update');
  assert.equal(updates.length, 4, 'cleared, set, cleared again and put back');
  assert.deepEqual(updates.filter(about).map(about), ['kid-1', 'kid-1']);
});

test('when a main sport is removed, the next one is looked for among that child\'s own', async () => {
  const wait = gate();
  const s = await signedIn('profile', call => {
    if (call.table === 'athlete_sports' && call.op === 'delete') return wait.waiting.then(() => rows([]));
    if (call.table === 'athlete_sports' && call.op === 'select' && call.limit === 1) return rows([{ id: 'oldest-of-' + about(call) }]);
    return office(call);
  }, BOTH);
  s.ctx.confirmRemoveSport(sport('kid-1'), 'Football'); await s.rest();
  await s.tap('#yes');
  await s.back();
  await switchTo(s, ANN);
  wait.open(); await s.rest();
  assert.deepEqual(s.db.of('athlete_sports', 'update').map(call => call.filters), [[['eq', 'id', 'oldest-of-kid-1']]]);
});

test('the growth sheet writes the parents\' heights, the sport and the height to one child, the one it was opened for', async () => {
  const s = await signedIn('growth', office, BOTH);
  s.run("openGrowthInputs({ sex_at_birth: 'male', mother_height_in: 64, father_height_in: 70 }, { sport_key: 'football' })"); await s.rest();
  s.type('#gxH', '57'); s.type('#gxC', '08-01');
  const answer = await s.unanswered(() => s.tap('#gxSave'), 'athletes');
  await s.back();
  await switchTo(s, ANN);
  await answer();
  const made = writes(s).map(call => [call.table, call.op === 'insert' ? [call.args].flat()[0].athlete_id : call.filters[0][2]]);
  assert.deepEqual(made, [['athletes', 'kid-1'], ['athlete_sports', 'kid-1'], ['measurements', 'kid-1']]);
});

test('an edited profile is saved to the child it was opened for, as it was when Save was tapped', async () => {
  const kid = call => (call.filters.find(([, column]) => column === 'athlete_id' || column === 'id') || [])[2];
  const s = await signedIn('profile', call => {
    if (call.table === 'athlete_sports' && call.op === 'select') return rows([sport(kid(call), { age_cutoff_md: null })]);
    if (call.table === 'athletes' && call.one && call.op === 'select') return rows({ ...(kid(call) === ANN.id ? ANN : SAM), nickname: null, dominant_hand: null, sex_at_birth: 'male' });
    return office(call);
  }, BOTH);
  s.run('openEditAthlete()'); await s.rest();
  await s.tap('#edSport [data-s="soccer"]');
  const answer = await s.unanswered(() => s.tap('#edSave'), 'athletes');
  await s.tap('#edBack');
  s.run("state.active = state.athletes.find(a => a.id === 'kid-2'); openEditAthlete()"); await s.rest();
  assert.match(s.says(), /Edit Ann/);
  await answer();
  const made = writes(s);
  assert.deepEqual(made.map(call => [call.table, call.filters[0][2]]), [['athletes', 'kid-1'], ['athlete_sports', 'sport-kid-1']]);
  assert.deepEqual([made[0].args.first_name, made[1].args.sport_key], ['Sam', 'soccer']);
  assert.match(s.says(), /Edit Ann/, 'and the form open by then is not drawn over');
});

test('the season offered for a new game is this child\'s last one, never the other child\'s', async () => {
  const s = await signedIn('journey', call => {
    if (call.table === 'games' && call.op === 'select') return rows(about(call) === 'kid-1' ? [GAME] : []);
    if (call.table === 'athlete_sports') return rows([sport(about(call) || 'kid-1')]);
    return office(call);
  }, { ...BOTH, real: ['journey'] });
  // The Journey is not read again for Ann: there is no signal.
  s.ctx.screenJourney = async () => { throw new Error('no signal'); };
  s.ctx.openLogGame(); await s.rest();
  assert.equal(s.run('LG.row.season'), 'Fall 2026 U12', 'Sam\'s own');
  await s.back();
  await switchTo(s, ANN);
  s.ctx.navigator.onLine = false;
  s.ctx.openLogGame(); await s.rest();
  assert.deepEqual([s.run('LG.row.athlete_id'), s.run('LG.row.season') || ''], ['kid-2', '']);
});

test('a game is deleted from the child who played it', async () => {
  const s = await signedIn('journey', call => (call.table === 'games' && call.op === 'delete' ? rows([{ id: 'game-1' }]) : office(call)), BOTH);
  await switchTo(s, ANN);
  s.ctx.lgConfirmDelete(GAME); await s.rest();
  await s.tap('#lgDelYes');
  assert.deepEqual(s.db.of('games', 'delete')[0].filters, [['eq', 'id', 'game-1'], ['eq', 'athlete_id', 'kid-1']]);
  assert.deepEqual(s.toasts, ['Game deleted']);
});

// ---------------------------------------------------------------------------------------------------------------------
// A child taken off the account
// ---------------------------------------------------------------------------------------------------------------------
async function removing(reload) {
  const wait = gate();
  let gone = false;
  const s = await signedIn('profile', call => {
    if (call.table === 'athletes' && !call.one && call.op === 'select' && gone) return reload();
    return office(call);
  }, { children: [SAM, ANN, BEN] });
  s.box = outbox(s);
  s.run('sb').functions.invoke = async () => { await wait.waiting; gone = true; return { data: { ok: true }, error: null }; };
  await switchTo(s, BEN);
  await s.run('owQueue')({ kind_op: 'session_done', athlete_id: BEN.id, done_on: '2026-12-23', title: 'Ladders' });
  await s.run('owQueue')({ kind_op: 'session_done', athlete_id: SAM.id, done_on: '2026-12-23', title: 'Ladders' });
  s.ctx.confirmDelete(); await s.rest();
  await s.tap('#yes');
  await s.back();
  s.finish = async () => { wait.open(); await s.rest(40); };
  return s;
}
test('a deletion that finishes late leaves the parent with the child they have gone on to', async () => {
  const s = await removing(() => rows([SAM, ANN]));
  await switchTo(s, ANN);
  s.ctx.renderApp('growth'); await s.rest();
  s.ctx.openAddMeasure('vertical_jump'); await s.rest();
  s.type('#mv', '21');
  await s.finish();
  assert.deepEqual([s.state.active.id, s.hash(), open(s)], ['kid-2', '#growth', 1], 'still measuring Ann');
  await s.tap('#save');
  assert.deepEqual(s.db.of('measurements', 'insert').map(call => call.args.athlete_id), ['kid-2']);
  assert.deepEqual(s.state.athletes.map(a => a.id), ['kid-1', 'kid-2']);
  assert.deepEqual(s.box().map(op => op.athlete_id), ['kid-1'], 'nothing waits on the phone for a child who is no longer there');
});

test('a child who was deleted is not offered any more when the list cannot be read again', async () => {
  const s = await removing(noAnswer);
  await s.finish();
  assert.deepEqual(s.state.athletes.map(a => a.id), ['kid-1', 'kid-2']);
  assert.equal(s.state.active.id, 'kid-1', 'and is not the one who is open');
});

// ---------------------------------------------------------------------------------------------------------------------
// Photos, once each
// ---------------------------------------------------------------------------------------------------------------------
async function threePhotos() {
  let fail = true;
  const s = await signedIn('journey', call => (call.table === 'storage:athlete-media' && call.op === 'upload' && call.file.name === 'c.jpg' && fail ? lost : office(call)));
  s.mend = () => { fail = false; };
  s.ctx.openAddMedia([]); await s.rest();
  s.$('#mf').files = [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')];
  await s.tap('#save');
  assert.match(s.$('#merr').textContent, /^2 of 3 added\. Tap Upload again for the rest\. /);
  s.mend();
  return s;
}
test('Upload again sends the photo that is left, and not the ones that are in', async () => {
  const s = await threePhotos();
  await s.tap('#save');
  assert.deepEqual(uploads(s).map(call => call.file.name), ['a.jpg', 'b.jpg', 'c.jpg', 'c.jpg']);
  assert.equal(s.db.of('media', 'insert').length, 3);
  assert.deepEqual(s.toasts, ['Added to the gallery 📸']);
});

test('other photos chosen after that are the ones that are sent', async () => {
  const s = await threePhotos();
  s.$('#mf').files = [photo('d.jpg')];
  s.$('#mf').change('d.jpg');
  await s.tap('#save');
  assert.deepEqual(uploads(s).map(call => call.file.name), ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']);
});

test('with no signal each photo is kept on the phone once, when it took more than one try', async () => {
  const s = await signedIn('journey');
  const box = outbox(s);
  s.ctx.navigator.onLine = false;
  let full = true;
  s.refuse = op => full && op.blob && op.blob.name === 'c.jpg';
  s.run('sb').storage.from = () => ({ upload: async () => lost, remove: async () => ({ data: [], error: null }) });
  s.ctx.openAddMedia([]); await s.rest();
  s.$('#mf').files = [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')];
  await s.tap('#save');
  assert.match(s.$('#merr').textContent, /^2 of 3 added\. /);
  full = false;
  await s.tap('#save');
  assert.deepEqual(box().map(op => op.blob.name), ['a.jpg', 'b.jpg', 'c.jpg']);
});

// ---------------------------------------------------------------------------------------------------------------------
// The second step of a game
// ---------------------------------------------------------------------------------------------------------------------
test('while a game is being finished there is nothing else to tap: Done and then Skip put every photo in twice', async () => {
  const wait = gate();
  const s = await signedIn('journey', call => (call.table === 'storage:athlete-media' && call.op === 'upload' ? wait.waiting.then(() => ({ data: { path: call.path }, error: null })) : office(call)));
  s.ctx.openLogGame(); await s.rest();
  await s.tap('#lgSave');
  s.$('#lgFiles').files = [photo('a.jpg'), photo('b.jpg')];
  await s.tap('#lgDone');
  assert.deepEqual(['#lgDone', '#lgSkip', '#lgBack'].map(id => s.$(id).disabled), [true, true, true]);
  await s.tap('#lgSkip'); await s.tap('#lgDone');
  wait.open(); await s.rest(40);
  assert.deepEqual(uploads(s).map(call => call.file.name), ['a.jpg', 'b.jpg']);
  assert.equal(s.db.of('media', 'insert').length, 2);
});

test('a look back at the first step keeps the note and the photos of the second', async () => {
  const s = await signedIn('journey', call => {
    if (call.table === 'games' && call.op === 'select') return rows([GAME]);
    return call.table === 'athlete_sports' ? rows([sport('kid-1')]) : office(call);
  }, { real: ['journey'] });
  // What a browser has for filling in a file field, which nothing else can do.
  s.ctx.DataTransfer = class { constructor() { this.files = []; this.items = { add: file => { this.files.push(file); } }; } };
  await s.tap('[data-editgame]');
  await s.tap('#lgSave');
  s.type('#lgNote', 'Broke two tackles.'); s.type('#lgImprove', 'Ball security');
  s.$('#lgFiles').files = [photo('a.jpg')];
  await s.tap('#lgBack');
  await s.tap('#lgSave');
  const written = id => s.$(id).value || s.$(id).textContent;
  assert.deepEqual([written('#lgNote'), written('#lgImprove'), s.$('#lgFiles').files.map(file => file.name)], ['Broke two tackles.', 'Ball security', ['a.jpg']]);
  await s.tap('#lgDone');
  const row = s.db.of('games', 'upsert').at(-1).args;
  assert.deepEqual([row.notes, row.note_improve], ['Broke two tackles.', 'Ball security']);
  assert.deepEqual(uploads(s).map(call => call.file.name), ['a.jpg']);
});

test('the photos of one game are not offered again for the next', async () => {
  const s = await signedIn('journey');
  s.ctx.DataTransfer = class { constructor() { this.files = []; this.items = { add: file => { this.files.push(file); } }; } };
  s.ctx.openLogGame(); await s.rest();
  await s.tap('#lgSave');
  s.$('#lgFiles').files = [photo('a.jpg')];
  await s.tap('#lgBack');
  await s.back();
  s.ctx.openLogGame(); await s.rest();
  await s.tap('#lgSave');
  assert.equal((s.$('#lgFiles').files || []).length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// The week
// ---------------------------------------------------------------------------------------------------------------------
test('a session changed for the week is finished with, though its sheet was closed before the answer', async () => {
  const s = await signedIn('week', call => (call.table === 'athlete_sports' ? rows([sport('kid-1')]) : office(call)), { real: ['week'] });
  const date = s.run('isoDay(new Date())');
  s.ctx.openActivity({ title: 'Drill', how: ['x'] }, { date, title: 'Drill', kind: 'train', week: 3, weekStart: '2026-12-21', changeOptions: { day: 3, title: 'Drill', moveTo: [5], swapFor: [] } }); await s.rest();
  await s.tap('#actChange');
  const answer = await s.unanswered(() => s.tap('[data-change-skip]'), 'week_exceptions');
  await s.back();
  assert.equal(s.hash(), '#activity');
  await answer();
  assert.deepEqual(s.toasts, ['This week is updated']);
  assert.equal(s.hash(), '#week', 'the page of a session that is no longer in the week offered Mark done');
  assert.equal(s.$('#actDone'), null);
  assert.equal(s.state.activity, null, 'and Back does not open it again');
});

// A tick made with no signal waits on the phone. Its undo, made once the signal was back, went straight to the server and
// the waiting tick went after it, so the session was done again.
async function changeOfMind(first, second) {
  const wait = gate(), server = new Set();
  const s = await signedIn('week', call => {
    if (call.table !== 'sessions' || call.op === 'select') return office(call);
    if (call.op === 'delete') server.delete('Ladders'); else server.add('Ladders');
    return rows([]);
  });
  const box = outbox(s);
  s.ctx.slow = wait.waiting;
  s.run('OW_REPLAY.media_upload = async () => { await slow; return { error: null, status: 200 }; }');
  const session = { date: s.run('isoDay(new Date())'), title: 'Ladders', kind: 'skill', week: 0 };
  const button = () => { s.$('#screen').innerHTML = '<button id="t">x</button>'; return s.$('#t'); };
  if (first === 'undoSessionDone') server.add('Ladders');
  s.ctx.navigator.onLine = false;
  await s.run('owQueue')({ kind_op: 'media_upload', athlete_id: 'kid-1', path: 'x' });
  await s.ctx[first](session, button()); await s.rest();
  assert.equal(box().length, 2);
  // Listed after the video, whatever the clock says: two changes of the same millisecond have no order of their own.
  box()[1].queued_at++;
  s.ctx.navigator.onLine = true;
  const pass = s.run('owFlush()'); await s.rest();
  await s.ctx[second](session, button()); await s.rest();
  wait.open(); await pass; await s.rest();
  assert.deepEqual(box(), []);
  return [...server];
}
test('undone after the signal came back is undone, though the tick had been waiting on the phone', async () => {
  assert.deepEqual(await changeOfMind('markSessionDone', 'undoSessionDone'), []);
});
test('and done after the signal came back is done, though its undo had been waiting', async () => {
  assert.deepEqual(await changeOfMind('undoSessionDone', 'markSessionDone'), ['Ladders']);
});
