// One phone, more than one person.
//
// Found on 2026-12-24, by following what stays behind when somebody logs out, or deletes their account, or when a save
// is cut short: the next person's sign-up form was filled in with the last person's child and email address, a child was
// set up twice by tapping Save again, and changes went on being sent after the person who made them had left.
//
// These run the whole site (tests/support/stand-in-site.cjs). The database answers when the test lets it. What becomes
// of a sign-in that has ended is in tests/audit-no-signal.test.cjs.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { site, signedIn, gate, office, rows, SAM, PAT, FILES } = require('./support/stand-in-site.cjs');
const { read, noAnswer } = require('./support/stand-in-page.cjs');

const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);

const GONE = "We can't reach Parent Playbook";
// A sign-up that was finished on this phone before its email address was confirmed.
const ANSWERS = { i: 5, mode: 'create', familyId: null, familyName: '', athlete: { first: 'Zoe', bd: '2015-05-05' }, sport: 'football', positions: [], level: '', seasonState: '', practiceDays: [], gameDay: null, seasonStart: null, goals: [], consents: { child_data: true, account: true }, teamCode: '' };
const held = email => new Map([['pp_pending_profile', JSON.stringify({ at: Date.now(), ob: { ...ANSWERS, email } })]]);

async function logIn(s, email = PAT.email) {
  s.ctx.enterApp('login'); await s.rest();
  s.type('#email', email); s.type('#pw', 'longpassword1');
  await s.submit('#authform'); await s.rest(40);
}
function outbox(s) {
  const box = new Map();
  s.ctx.owTx = async (mode, fn) => { fn({ put(op) { box.set(op.id, { ...op }); }, delete(id) { box.delete(id); } }); };
  s.ctx.owAll = async () => [...box.values()].map(op => ({ ...op }));
  return box;
}

test('what one person typed about a child is gone from the form once they have logged out', async () => {
  const s = await site({ children: [SAM] });
  await logIn(s);
  await s.ctx.startAddChild(); await s.rest();
  const [name, born] = s.$('#root').querySelectorAll('input').map(input => '#' + input.id);
  s.type(name, 'Mia'); s.type(born, '2016-04-04');
  await s.tap('#n');
  assert.match(s.says(), /Mia/);
  await s.ctx.logOutOfApp(); await s.rest(40);
  for (let i = 0; i < 8 && !s.isPublic(); i++) assert.ok(await s.back(), 'the public page is on the way back');
  s.ctx.enterApp('signup'); await s.rest(40);
  assert.match(s.says(), /Who are we building this for\?/);
  assert.deepEqual([s.$(name).value || '', s.$(born).value || ''], ['', '']);
});

test('nor is their email address on it, when their sign-up was finished on this phone', async () => {
  let made = false;
  const s = await site({ children: [], local: held(PAT.email), answer: call => {
    if (call.table === 'rpc:create_athlete_onboarding') { made = true; return rows('kid-1'); }
    return call.table === 'athletes' && made && !call.one ? rows([{ ...SAM, first_name: 'Zoe' }]) : null;
  } });
  await logIn(s);
  assert.deepEqual(s.toasts, ['Profile created 🎉']);
  await s.ctx.logOutOfApp(); await s.rest(40);
  // On to the step that asks for it, as the next person gets there.
  s.run(`Object.assign(ob, { athlete: { first: 'Leo', bd: '2014-02-02' }, sport: 'football' }); ob.i = obSteps().indexOf('account'); obStep()`); await s.rest();
  assert.equal(s.$('#obEmail').value || '', '');
});

test('every answer the sign-up keeps is one that obReset forgets', async () => {
  const blank = read('js/onboarding.js').match(/const OB_BLANK = \{(.*)\};/)[1];
  const used = new Set(FILES.flatMap(file => [...read(file).matchAll(/\bob\.([a-zA-Z_]+)/g)].map(m => m[1])));
  assert.ok(used.has('email') && used.size > 15, 'the answers were found');
  assert.deepEqual([...used].filter(answer => !new RegExp(`\\b${answer}:`).test(blank)), []);
  // Written before the first reset as well: the answers began as the blank ones themselves, not as a copy of them.
  const s = await site();
  s.run("ob.athlete.first = 'Mia'; ob.goals.push('speed'); ob.consents.media = true; obReset()");
  assert.equal(s.run('JSON.stringify([ob.athlete.first, ob.goals, ob.consents])'), '["",[],{}]');
});

test('a log-in that worked and then could not open the app says so, whatever is on the page by then', async () => {
  // With a finished sign-up on the phone the form has given way to "Building …" by the time the household is asked for.
  for (const local of [held(PAT.email), new Map()]) {
    let asked = 0;
    const s = await site({ children: [], local, answer: call => (call.table === 'family_members' && /role/.test(call.columns || '') ? (asked++, noAnswer()) : null) });
    await logIn(s);
    assert.ok(asked, 'the household was asked for');
    assert.ok(s.says().includes(GONE), s.says().slice(0, 200));
    assert.equal(s.$('#root').querySelectorAll('.spinner').length, 0, 'and nothing goes on turning');
    assert.ok(s.$('#root').querySelectorAll('button').some(button => /Try again|Log in/.test(button.textContent) && !button.disabled), 'with a way on');
  }
});

test('a child is set up once, however often Save is tapped', async () => {
  let made = 0, down = false;
  const s = await site({ at: '/#week', user: PAT, children: [], answer: call => {
    if (call.table === 'rpc:create_athlete_onboarding') { made++; down = true; return rows('kid-' + made); }
    return call.table === 'athletes' && down ? noAnswer() : null;
  } });
  s.run("Object.assign(ob, { athlete: { first: 'Zoe', bd: '2015-05-05' }, sport: 'football', consents: { child_data: true, account: true } }); ob.i = obSteps().indexOf('reveal'); obStep()"); await s.rest();
  await s.tap('#n'); await s.rest(40);
  assert.match(s.$('#oberr').textContent, /^Zoe's profile is saved, but it could not be opened\. Check your connection and try again\./);
  assert.equal(s.$('#n').disabled, false);
  await s.tap('#n'); await s.rest(40);
  assert.equal(made, 1, 'the household had two of the child, in two households when it was the first one');
  // And opens once it can be read.
  down = false;
  await s.tap('#n'); await s.rest(40);
  assert.equal(made, 1);
  assert.deepEqual(s.toasts, ['Profile created 🎉']);
});

test('logging out stops what the phone was sending, and leaves it for the person who made it', async () => {
  const wait = gate();
  const s = await signedIn('week');
  const box = outbox(s);
  s.ctx.slow = wait.waiting;
  s.run('OW_REPLAY.media_upload = async () => { await slow; return { error: null }; }');
  await s.run('owQueue')({ kind_op: 'media_upload', athlete_id: 'kid-1', path: 'x' });
  await s.run('owQueue')({ kind_op: 'session_undo', athlete_id: 'kid-1', done_on: '2026-12-23', title: 'Ladders' });
  [...box.values()][1].queued_at++;
  const pass = s.run('owFlush()'); await s.rest();
  await s.ctx.logOutOfApp(); await s.rest();
  wait.open();
  assert.equal((await pass).sent, 0);
  // Sent by nobody, it found no row to undo, and that was taken for done.
  assert.deepEqual(s.db.of('sessions', 'delete'), []);
  assert.deepEqual([...box.values()].map(op => op.kind_op), ['media_upload', 'session_undo']);
});

test('a deleted account leaves nothing of its own on the phone, and takes nothing of anybody else\'s', async () => {
  const s = await signedIn('profile');
  const box = outbox(s);
  box.set('v', { id: 'v', kind_op: 'media_upload', queued_by: PAT.id, queued_at: 1, hold_for_wifi: true, athlete_id: 'kid-1', blob: 'a video' });
  box.set('w', { id: 'w', kind_op: 'media_upload', queued_by: 'parent-2', queued_at: 2, hold_for_wifi: true, athlete_id: 'kid-7', blob: 'another' });
  s.local.set('pp_pending_profile', held(PAT.email).get('pp_pending_profile'));
  s.ctx.confirmDeleteAccount(); await s.rest();
  s.type('#delWord', 'DELETE');
  await s.tap('#delGo'); await s.rest(40);
  assert.equal(s.state.user, null);
  assert.deepEqual([...box.keys()], ['w']);
  assert.equal(s.local.has('pp_pending_profile'), false);
});

test('a phone with no room left says it could not keep the change, and the button comes back', async () => {
  const s = await signedIn('week');
  // As a browser does it: the write is taken, and the whole of it is stopped when it comes to be stored.
  s.ctx.indexedDB = { open() {
    const request = { result: { objectStoreNames: { contains: () => true }, transaction() {
      const tx = { error: null, objectStore: () => ({ put: () => ({}), delete: () => ({}), getAll() { const all = {}; setImmediate(() => { all.result = []; all.onsuccess(); }); return all; } }) };
      setImmediate(() => { tx.error = new Error('QuotaExceededError'); if (tx.onabort) tx.onabort(); });
      return tx;
    } } };
    setImmediate(() => request.onsuccess());
    return request;
  } };
  s.ctx.navigator.onLine = false;
  s.$('#screen').innerHTML = '<button id="t">Mark done</button>';
  s.ctx.markSessionDone({ date: s.run('isoDay(new Date())'), title: 'Ladders' }, s.$('#t'));
  await s.rest(60);
  assert.deepEqual(s.toasts, ["Could not save that with no signal. Try again when you're back online."]);
  assert.deepEqual([s.$('#t').disabled, s.$('#t').textContent], [false, 'Mark done']);
});
