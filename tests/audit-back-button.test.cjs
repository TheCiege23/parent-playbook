// The device's Back button, and the ← and Done buttons on the page, going to the same places.
//
// Found on 2026-12-23 by pressing it:
//   - with a sheet open, Back changed the section behind the sheet and left the sheet up, and from the first section
//     opened it left the app with a half-filled form in it. On Android that is the button people close things with;
//   - from the log-in form or a sign-up question, Back changed the address and left the form on the screen, and the next
//     press left the site with everything typed;
//   - from a page inside a section (a roster, a child's details, a review queue) it went past the section too;
//   - leaving an activity or Account by its own ← left entries behind, and presses of Back that did nothing.
//
// These run the whole site (tests/support/stand-in-site.cjs) on a history that behaves as a browser's does. What such a
// history cannot show is Chrome passing over entries that were added without a tap; that was checked by hand.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const { site, office, gate, rows, PAT, SAM, FILES } = require('./support/stand-in-site.cjs');
const { El, read, fakeHistory } = require('./support/stand-in-page.cjs');

const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);

// Signed in, with a section open. The Week is always the first one, so it is under whatever else is opened.
async function signedIn(section = 'week', options = {}) {
  const s = await site({ user: PAT, ...options });
  if (section !== 'week') s.ctx.renderApp(section);
  await s.rest();
  s.drawn.length = 0;
  return s;
}
const sheet = (s, title = 'How did it go?') => s.ctx.sheet(`<h3>${title}</h3><button>Save</button>`);
const open = s => s.page.body.children.filter(el => /\b(modal-bg|mv)\b/.test(el.className)).length;
const extra = s => s.over()[s.place()];                      // how many things the entry they are on says are open
const now = s => [s.hash(), extra(s), s.drawn.splice(0)];     // where they are, and what was drawn since last asked

// =====================================================================================================================
//  Something open over a section
// =====================================================================================================================

test('Back closes the sheet that is open, and the section behind it stays as it was', async () => {
  const first = await signedIn();                             // the Week is the first thing opened
  sheet(first);
  assert.equal(await first.back(), true, 'the app is still open');
  assert.equal(open(first), 0);
  assert.deepEqual(now(first), ['#week', 0, []], 'and nothing was drawn again');
  assert.equal(await first.back(), false, 'the next press leaves the app, as it always has');

  const s = await signedIn('journey');
  sheet(s);
  await s.back();
  assert.equal(open(s), 0);
  assert.deepEqual(now(s), ['#journey', 0, []]);
  await s.back();
  assert.deepEqual(now(s), ['#week', 0, ['week']]);
});

test('however a sheet is closed, no press of Back is spent on it afterwards', async () => {
  const ways = {
    'its own button': (s, bg) => bg.remove(),
    'a tap beside it': (s, bg) => bg.onclick({ target: bg }),
    Escape: s => s.key('Escape'),
    Back: s => s.back(),
  };
  for (const [way, close] of Object.entries(ways)) {
    const s = await signedIn('journey');
    await close(s, sheet(s)); await s.rest();
    assert.equal(open(s), 0, way);
    assert.deepEqual(now(s), ['#journey', 0, []], way);
    await s.back();
    assert.deepEqual(now(s), ['#week', 0, ['week']], way + ': one press goes to the section before');
    assert.equal(await s.back(), false, way);
  }
});

test('a section opened from a sheet takes the place of the entry the sheet added', async () => {
  // The role is known, so the section opens before the app gets to tidying up after the sheet.
  const s = await signedIn('journey');
  sheet(s).remove(); s.ctx.renderApp('growth'); await s.rest();
  assert.deepEqual([s.hashes(), s.steps()], [['#week', '#journey', '#growth'], 0]);
  assert.deepEqual(now(s), ['#growth', 0, ['growth']]);
  await s.back();
  assert.deepEqual(now(s), ['#journey', 0, ['journey']]);

  // It has to be asked for (another child was chosen in the sheet), so the section opens a good while after.
  let slow = null;
  const other = await signedIn('journey', { answer: () => slow && slow.waiting.then(() => rows([])) });
  const bg = sheet(other); slow = gate();
  other.state.active = { ...SAM, id: 'kid-2', first_name: 'Riley' }; bg.remove(); other.ctx.renderApp('week');
  await other.rest(); slow.open(); await other.rest();
  assert.deepEqual([other.hashes(), other.hash()], [['#week', '#journey', '#week'], '#week']);

  // The same section again, which is what saving does.
  const same = await signedIn('journey');
  sheet(same).remove(); same.ctx.renderApp('journey'); await same.rest();
  assert.deepEqual(now(same), ['#journey', 0, ['journey']]);
  await same.back();
  assert.equal(same.hash(), '#week');
});

test('one sheet after another uses the same entry', async () => {
  // Straight after, a moment after, and in the instant the app is stepping off the first one's entry.
  for (const turns of [0, 12, 1, 2]) {
    const s = await signedIn('journey'), when = turns + ' turns later';
    sheet(s, 'First').remove(); await s.rest(turns);
    sheet(s, 'Second'); await s.rest();
    assert.deepEqual([open(s), s.hash(), extra(s)], [1, '#journey', 1], when);
    assert.deepEqual(s.over(), [0, 0, 1], when);
    assert.equal(s.steps(), turns ? 1 : 0, 'straight after, there is nothing to step off');
    await s.back();
    assert.equal(open(s), 0, when);
    assert.deepEqual(now(s), ['#journey', 0, []], when);
    await s.back();
    assert.equal(s.hash(), '#week', when);
  }
});

test('with one sheet on top of another, Back closes them one at a time', async () => {
  const s = await signedIn('journey');
  const under = sheet(s, 'Roster'), over = sheet(s, 'Remove this player?');
  await s.back();
  assert.deepEqual([over.isConnected, under.isConnected, extra(s)], [false, true, 1], 'only the question closes');
  await s.back();
  assert.equal(open(s), 0);
  assert.deepEqual(now(s), ['#journey', 0, []]);
  await s.back();
  assert.equal(s.hash(), '#week');

  // The one on top closed by its button. The one underneath still has an entry of its own.
  const below = await signedIn('journey');
  sheet(below, 'Roster'); sheet(below, 'Remove this player?').remove(); await below.rest();
  assert.deepEqual([open(below), extra(below), below.steps()], [1, 1, 1]);
  await below.back();
  assert.equal(open(below), 0);
  assert.deepEqual(now(below), ['#journey', 0, []]);

  // Closed together, which is what answering the question usually does: past both entries in one step.
  const both = await signedIn('journey');
  const roster = sheet(both, 'Roster'); sheet(both, 'Remove this player?').remove(); roster.remove(); await both.rest();
  assert.deepEqual([open(both), both.steps()], [0, 1]);
  assert.deepEqual(now(both), ['#journey', 0, []]);
  await both.back();
  assert.equal(both.hash(), '#week');
});

test('Escape closes the sheet on top and leaves the one underneath', async () => {
  const s = await signedIn();
  const under = sheet(s, 'Roster'), over = sheet(s, 'Remove this player?');
  s.key('Escape');
  assert.deepEqual([over.isConnected, under.isConnected], [false, true]);
  s.key('Escape');
  assert.equal(open(s), 0);
  await s.rest();
  assert.equal(extra(s), 0);
});

test('Back closes an open photo, and not the Journey under it', async () => {
  const s = await signedIn('journey');
  const photo = id => ({ id, kind: 'photo', path: `kid-1/${id}.jpg`, game_id: 'g1', caption: id, taken_on: '2026-12-19' });
  const all = [photo('m1'), photo('m2')];
  s.state.jrnMedia = { byId: { m1: all[0], m2: all[1] }, byGame: { g1: all }, urls: {} };
  s.$('#screen').innerHTML = '<button id="thumb">Saturday</button>'; s.$('#thumb').focus();
  s.ctx.openMediaViewer('m1');
  await s.tap('[data-jump="m2"]');
  assert.deepEqual([open(s), extra(s), s.over()], [1, 1, [0, 0, 1]], 'moving along the strip adds nothing');
  await s.back();
  assert.equal(open(s), 0);
  assert.deepEqual(now(s), ['#journey', 0, []]);
  assert.equal(s.page.document.activeElement.id, 'thumb', 'focus goes back to the photo that was tapped');
  await s.back();
  assert.equal(s.hash(), '#week');
});

const questionFirst = leave => async () => {
  const s = await signedIn('journey');
  s.state.jrnMedia = { byId: { m1: { id: 'm1', kind: 'photo', path: 'kid-1/m1.jpg', caption: 'm1' } }, byGame: {}, urls: {} };
  s.$('#screen').innerHTML = '<button id="thumb">Saturday</button>'; s.$('#thumb').focus();
  s.ctx.openMediaViewer('m1');
  s.$('#mvDel').focus(); await s.tap('#mvDel');
  assert.deepEqual([s.$('.modal-bg h3').textContent, s.over()], ['Delete this photo?', [0, 0, 1, 2]]);
  await leave(s);
  assert.ok(!s.$('.modal-bg') && s.$('.mv'), 'the photo is still open');
  assert.equal(s.page.document.activeElement.id, 'mvDel');
  await leave(s);
  assert.equal(open(s), 0);
  assert.equal(s.page.document.activeElement.id, 'thumb');
  assert.equal(s.db.of('media', 'delete').length + s.db.of('storage:athlete-media').length, 0);
};
test('Back answers the question about deleting a photo before it closes the photo', questionFirst(s => s.back()));
test('Esc answers the question about deleting a photo before it closes the photo', questionFirst(s => s.key('Escape')));

test('a photo deleted while the question was closed goes from the screen, and nobody is pulled back to the Journey', async () => {
  const held = gate();
  const s = await signedIn('journey', { answer: call => (call.table === 'media' && call.op === 'delete' ? held.waiting.then(() => rows([])) : office(call)) });
  s.state.jrnMedia = { byId: { m1: { id: 'm1', kind: 'photo', path: 'kid-1/m1.jpg', caption: 'm1' } }, byGame: {}, urls: {} };
  s.ctx.openMediaViewer('m1');
  await s.tap('#mvDel'); await s.tap('#mvDelYes');
  await s.back(); await s.back(); await s.go('growth');
  const drawn = s.drawn.length;
  held.open(); await s.rest();
  assert.deepEqual([s.hash(), s.drawn.length - drawn, s.toasts.at(-1)], ['#growth', 0, 'Deleted']);
});

test('source: the question is over the photo, and what a message says is over both', () => {
  const css = read('css/app.css'), layer = rule => Number(css.match(rule)[1]);
  const photo = layer(/\.mv\{position:fixed;inset:0;z-index:(\d+)/), question = layer(/\.mv~\.modal-bg\{z-index:(\d+)\}/), message = layer(/\.toast\{[^}]*z-index:(\d+)/);
  assert.ok(photo < question && question < message, [photo, question, message].join(' '));
});

test('Forward onto the entry of something that is closed changes nothing', async () => {
  const s = await signedIn('journey');
  sheet(s); await s.back();
  assert.equal(await s.forward(), true);
  assert.equal(open(s), 0);
  assert.deepEqual(now(s), ['#journey', 0, []]);
});

test('a link to a section closes what is open and shows the section', async () => {
  const s = await signedIn('journey');
  sheet(s, 'Roster'); sheet(s, 'Remove this player?');
  s.browser.follow('#profile'); await s.rest();
  assert.equal(open(s), 0);
  assert.deepEqual(now(s), ['#profile', 0, ['profile']]);
});

test('a section opened in the instant the app is tidying up keeps its own address', async () => {
  for (const turns of [1, 2]) {
    const s = await signedIn('journey'), when = turns + ' turns later';
    sheet(s).remove(); await s.rest(turns);
    s.ctx.renderApp('growth'); await s.rest();
    assert.deepEqual([s.hash(), s.state.shownTab], ['#growth', 'growth'], when);
    await s.back();
    assert.deepEqual([s.hash(), s.state.shownTab], ['#journey', 'journey'], when);
  }
});

test('a sheet that will not close yet keeps its place', async () => {
  const s = await signedIn('journey');
  const bg = sheet(s), really = bg.remove; let busy = true;
  bg.remove = () => { if (!busy) really(); };
  await s.back();
  assert.deepEqual([open(s), s.hash(), extra(s)], [1, '#journey', 1]);
  busy = false;
  await s.back();
  assert.equal(open(s), 0);
  assert.deepEqual(now(s), ['#journey', 0, []]);
});

test('reloading with a sheet open leaves no press of Back that does nothing', async () => {
  const s = await signedIn('journey');
  sheet(s);
  const again = await s.reload();
  assert.equal(again.drawn.splice(0).at(-1), 'journey');
  assert.deepEqual([open(again), again.hash(), extra(again)], [0, '#journey', 0]);
  await again.back();
  assert.deepEqual(now(again), ['#week', 0, ['week']]);
});

// =====================================================================================================================
//  Between the public page and the app, signed out
// =====================================================================================================================

const answerFirst = async s => { s.type('#cf', 'Riley'); s.type('#cb', '2015-06-01'); await s.tap('#n'); };

test('Back from "Start free" returns to the public page where it was left, and what was typed is still there', async () => {
  const s = await site();
  assert.equal(s.isPublic(), true);
  const start = s.page.body.querySelectorAll('[data-start]').at(-1);
  s.scrollY = 1500; start.focus();
  await s.tap(start);
  assert.deepEqual([s.isPublic(), s.scrollY], [false, 0], 'the questions open at their first line');
  s.type('#cf', 'Riley'); s.$('#cf').focus();
  await s.back();
  assert.deepEqual([s.isPublic(), s.scrollY], [true, 1500]);
  assert.equal(s.page.document.activeElement, start, 'and so does the focus');
  assert.equal(await s.back(), false, 'one press more leaves the site');

  await s.tap(start);
  assert.equal(s.$('#cf').value, 'Riley', 'coming in again');
  await s.back();
  assert.equal(await s.forward(), true);
  assert.deepEqual([s.isPublic(), s.$('#cf').value], [false, 'Riley'], 'or by Forward');
});

test('Back goes through the sign-up questions one at a time, and from "Check your email" to log in', async () => {
  const s = await site();
  await s.tap('[data-start]');
  const seen = [];
  const next = async how => { seen.push(s.$('#root h2').textContent); await how(); };
  await next(() => answerFirst(s));
  await next(async () => { await s.tap('[data-s="football"]'); await s.tap('#n'); });
  await next(async () => { await s.tap('[data-v="in_season"]'); await s.tap('#n'); });
  await next(async () => { await s.tap('[data-k="speed"]'); await s.tap('#n'); });
  await next(() => s.tap('#n'));
  assert.ok(s.$('#obEmail'), 'the account comes last');
  assert.equal(new Set(seen).size, 5, 'five different questions before it');
  assert.equal(extra(s), 5);
  for (const title of [...seen].reverse()) { await s.back(); assert.equal(s.$('#root h2').textContent, title); }
  assert.equal(s.$('#cf').value, 'Riley');
  await s.back();
  assert.equal(s.isPublic(), true);

  // Again, and all the way through this time.
  await s.tap('[data-start]');
  for (let i = 0; i < 5; i++) await s.tap('#n');
  s.type('#obEmail', 'riley-parent@example.test'); s.type('#obPw', 'example-password');
  s.run('ob.consents={ child_data:true, account:true }');
  await s.tap('#n');
  assert.match(s.says(), /Check your email/);
  assert.equal(extra(s), 1);
  await s.back();
  assert.equal(s.$('#email').value, 'riley-parent@example.test', 'the log-in form, with the address in it');
  await s.back();
  assert.equal(s.isPublic(), true);
});

test('Back from the log-in form, and from the reset form to it', async () => {
  const s = await site();
  await s.tap('[data-login]');
  s.type('#email', PAT.email);
  await s.tap('#forgot');
  assert.deepEqual([!!s.$('#forgotform'), s.$('#email').value], [true, PAT.email]);
  await s.back();
  assert.deepEqual([!!s.$('#authform'), s.$('#email').value], [true, PAT.email]);
  await s.tap('#forgot'); await s.submit('#forgotform');
  assert.match(s.says(), /Check your email/);
  await s.back();
  assert.ok(s.$('#authform'));
  await s.back();
  assert.equal(s.isPublic(), true);
  assert.equal(await s.back(), false);
});

test('going back and forth between two places on the public page is left to the browser', async () => {
  const s = await site();
  await s.browser.follow('#how'); await s.rest();
  s.scrollY = 900;
  await s.browser.follow('#faq'); await s.rest();
  s.scrollY = 2400;                                    // where the browser put them
  await s.back();
  assert.deepEqual([s.isPublic(), s.hash(), s.scrollY, s.steps()], [true, '#how', 2400, 0], 'it is not scrolled again by the app');
  await s.forward();
  assert.deepEqual([s.isPublic(), s.hash(), s.scrollY], [true, '#faq', 2400]);
});

test('somebody who logged in can look at the public page and come back to their Week', async () => {
  const s = await site({ children: [SAM] });
  s.scrollY = 700;
  await s.tap('[data-login]');
  s.type('#email', PAT.email); s.type('#pw', 'example-password');
  await s.submit('#authform');
  assert.deepEqual([s.isPublic(), s.hash(), s.drawn.splice(0)], [false, '#week', ['week']]);
  await s.back();
  assert.deepEqual([s.isPublic(), s.scrollY], [true, 700]);
  assert.equal(await s.forward(), true);
  assert.deepEqual([s.isPublic(), s.hash(), s.drawn.splice(0)], [false, '#week', ['week']], 'by Forward');
  await s.back();
  assert.equal(s.isPublic(), true);
  await s.tap('[data-login]');
  assert.deepEqual([s.isPublic(), s.hash(), s.drawn.splice(0), s.$('#authform')], [false, '#week', ['week'], null], 'or by Log in, which has nothing to ask');
});

test('the log-in form looked at in between does not lose the questions', async () => {
  const s = await site();
  await s.tap('[data-start]');
  await answerFirst(s);
  await s.back(); await s.back();
  await s.tap('[data-login]');
  assert.ok(s.$('#authform'));
  await s.back();
  await s.tap('[data-start]');
  assert.equal(s.$('#cf').value, 'Riley');
});

test('a reload in the app, or on the public page, keeps both ways open', async () => {
  // On the log-in form. The page Back goes to was drawn before the reload, so it has to be opened afresh.
  let s = await site();
  await s.tap('[data-login]');
  s = await s.reload();
  assert.ok(s.$('#authform'));
  await s.back();
  assert.equal(s.browser.reloads(), 1);
  s = await s.reload();
  assert.equal(s.isPublic(), true);

  // On the public page, with the app ahead.
  s = await site();
  await s.tap('[data-login]'); await s.back();
  s = await s.reload();
  assert.equal(s.isPublic(), true);
  await s.forward();
  assert.deepEqual([s.isPublic(), !!s.$('#authform')], [false, true]);
  await s.back();
  assert.equal(s.isPublic(), true);

  // Half way through the questions. They start over, and Back does not have to be pressed for the ones that are gone.
  s = await site();
  await s.tap('[data-start]');
  await answerFirst(s);
  assert.equal(extra(s), 1);
  s = await s.reload();
  assert.deepEqual([!!s.$('#cf'), extra(s)], [true, 0]);
  await s.back();
  assert.deepEqual([s.hash(), s.browser.reloads()], ['', 1]);
});

test('Back from the forms an invitation opens returns to the invitation', async () => {
  const invite = { status: 'pending', inviter: 'Chris', invite_role: 'family_view', invite_scope: 'athlete', athlete_first_name: 'Sam', needs_code: true, sent_hint: 'the text ending 0142' };
  const s = await site({ at: '/?invite=token-1', answer: call => (call.table === 'rpc:invite_preview' ? rows([invite]) : null) });
  const invited = () => /Chris wants you to follow Sam's season/.test(s.says());
  assert.ok(invited());
  for (const form of ['#su', '#li']) {
    await s.tap(form);
    assert.ok(s.$('#authform'), form);
    await s.back();
    assert.ok(invited(), form);
  }
  await s.tap('#li'); await s.tap('#forgot');
  assert.equal(extra(s), 2);
  await s.back();
  assert.ok(s.$('#authform'));
  await s.back();
  assert.ok(invited());
  assert.equal(await s.back(), false);

  // One that no longer works has a log-in button too.
  const dead = await site({ at: '/?invite=token-1', answer: call => (call.table === 'rpc:invite_preview' ? rows([{ ...invite, status: 'expired' }]) : null) });
  await dead.tap('#invLogin');
  assert.ok(dead.$('#authform'));
  await dead.back();
  assert.match(dead.says(), /This link has expired/);
});

test('after logging out, Back does not open what was there before', async () => {
  const s = await signedIn('journey');
  await s.ctx.logOutOfApp(); await s.rest();
  assert.ok(s.$('#authform'));
  assert.equal(s.state.shownTab, null);
  while (await s.back()) assert.deepEqual([!!s.$('#authform') || s.isPublic(), s.drawn, s.db.of('games').length], [true, [], 0]);
});

test('somebody signed in has no press of Back that does nothing', async () => {
  // At the bare address the Week takes the place of the entry the site opened on.
  const s = await signedIn();
  assert.deepEqual(s.hashes(), ['#week']);
  assert.equal(await s.back(), false);

  // The entries of the log-in form or the questions, from before they signed in, are gone past.
  for (const before of ['/', '/#app']) {
    const browser = fakeHistory(before);
    browser.history.pushState({ tab: 'week' }, '', '#week');
    const later = await signedIn('week', { browser });
    await later.back();
    assert.deepEqual([later.steps(), later.drawn], [1, []], before);
  }
});

// =====================================================================================================================
//  A page inside a section
// =====================================================================================================================

// What is tapped, and something that is only on the page it opens.
const LIST = ['#myOrg', '#orgNew'], ROSTER = ['[data-t]', '#orgBodyInsights'];
const WALKS = {
  'the rosters, one of them and its practice': [LIST, ROSTER, ['#orgPractice', '#cpNext']],
  'the body assessments and one athlete': [LIST, ROSTER, ['#orgBodyInsights', '#oiBack'], ['[data-oi-athlete]', '#oiReturn']],
  'the trainer queue and one review': [['#adminQueue', '#afilter'], ['[data-id]', '#back']],
  'the drill library and one drill': [['#adminDrills', '#adNew'], ['#adNew', '#dSave']],
  'the camps': [['#browseCamps', '#cpSubmit']],
  'the camp queue': [['#adminCamps', '#ccDone']],
  'the safety queue': [['#adminTeamConnectSafety', '#tcsDone']],
};

test('Back goes through the pages opened out of Account one at a time, and then to Account', async () => {
  for (const [name, walk] of Object.entries(WALKS)) {
    const s = await signedIn('profile', { answer: office });
    s.ctx.renderApp('account'); await s.rest(); s.drawn.length = 0;
    const marks = ['#acctBack'];
    for (const [control, mark] of walk) {
      await s.tap(control);
      assert.ok(s.$(mark), `${name}: ${control} opens its page`);
      assert.equal(extra(s), marks.length, `${name}: ${control} is one step further in`);
      marks.push(mark);
    }
    for (marks.pop(); marks.length;) {
      assert.equal(await s.back(), true);
      const mark = marks.pop();
      assert.ok(s.$(mark), `${name}: back on the page with ${mark}`);
      assert.deepEqual([s.hash(), extra(s)], ['#account', marks.length], name);
    }
    await s.back();
    assert.deepEqual(now(s), ['#profile', 0, ['profile']], name + ': and one press more leaves Account');
  }
});

test('the buttons on those pages leave nothing behind for Back to go through', async () => {
  const ways = [
    ['#myOrg', '#orgDone'], ['#myOrg', '[data-t]', '#orgDone2'], ['#myOrg', '[data-t]', '#orgPractice', '#cpDone'],
    ['#myOrg', '[data-t]', '#orgPractice', '#cpBack', '#orgBack', '#orgDone'], ['#myOrg', '[data-t]', '#orgBodyInsights', '[data-oi-athlete]', '#oiReturn', '#oiBack', '#orgDone2'],
    ['#myOrg', '#orgNew', '#orgCancel'], ['#adminQueue', '#adminDone'], ['#adminQueue', '[data-id]', '#back', '#adminDone'],
    ['#adminDrills', '#adNew', '#adBack', '#adDone'], ['#browseCamps', '#cpDone'], ['#adminCamps', '#ccDone'], ['#adminTeamConnectSafety', '#tcsDone'],
  ];
  for (const way of ways) {
    const s = await signedIn('profile', { answer: office }), name = way.join(' ');
    s.ctx.renderApp('account'); await s.rest(); s.drawn.length = 0;
    for (const control of way) await s.tap(control);
    assert.ok(s.$('#acctBack'), name);
    assert.deepEqual([s.hash(), extra(s)], ['#account', 0], name);
    await s.back();
    assert.deepEqual(now(s), ['#profile', 0, ['profile']], name);
  }
});

test('a page takes the focus to its name, and going back gives it to what was tapped there', async () => {
  // What was tapped to open it is gone once it is drawn. A keyboard was left at the top of the document, and a screen
  // reader said nothing about where it was.
  const at = s => { const on = s.page.document.activeElement; return on === s.page.body ? 'nowhere' : on.id === 'screen' ? 'the section' : on.textContent.trim(); };
  const s = await signedIn('account', { answer: office });
  s.$('#myOrg').focus(); await s.tap('#myOrg');
  assert.equal(at(s), 'Your rosters');
  s.$('[data-t]').focus(); await s.tap('[data-t]');
  assert.equal(at(s), 'Riverside Hawks');
  await s.back();
  assert.ok(s.$('#orgNew'));
  assert.equal(s.page.document.activeElement, s.$('[data-t]'), 'at the roster that was opened');
  // Not away from somebody who is using the page, nor from a sheet over it.
  s.$('#orgNew').focus(); s.$('#root').firstElementChild.insertAdjacentHTML('beforeend', '<p>One more thing</p>'); await s.rest();
  assert.equal(s.page.document.activeElement, s.$('#orgNew'));
  s.run("sheet('<h3>Another roster</h3><button id=\"in\">Yes</button>')"); s.$('#in').focus();
  s.ctx.openMyOrg(); await s.rest();
  assert.equal(s.page.document.activeElement, s.$('#in'));
  s.$('.modal-bg').remove(); await s.rest();
  // Nor back to it when only a part of the page changes: they are part way down it by then.
  s.$('#root').firstElementChild.insertAdjacentHTML('beforeend', '<button id="gone">Remove</button>'); s.$('#gone').focus(); s.$('#gone').remove(); await s.rest();
  assert.equal(at(s), 'nowhere');
  // To the section, once: a screen reader reads out every place the focus is put.
  const focus = El.prototype.focus, went = [];
  El.prototype.focus = function () { went.push(this.id || this.tagName); focus.call(this); };
  try { await s.back(); } finally { El.prototype.focus = focus; }
  assert.ok(s.$('#screen'));
  assert.deepEqual([went, s.page.document.activeElement], [['myOrg'], s.$('#myOrg')]);

  const t = await site({ user: PAT, children: [], at: '/#account', answer: office });
  assert.equal(at(t), 'nowhere', 'the page the app opens on is read from its top');
  await t.tap('#orgAccountRosters'); assert.equal(at(t), 'Your rosters');
  await t.back();
  assert.ok(t.$('#orgAccountChild'));
  assert.equal(t.page.document.activeElement, t.$('#orgAccountRosters'));

  // A question of the sign-up, and the next one.
  const u = await site({});
  await u.tap('[data-start]'); u.type('#cf', 'Riley'); u.$('#cb').value = '2015-06-01'; await u.tap('#n');
  assert.match(at(u), /Riley/);
});

test('a page that draws itself again at a tap gives the focus back to what was tapped', async () => {
  // Each chip on the practice page, and each filter on the lists, builds the whole page again. Somebody going from chip
  // to chip on a keyboard was sent back to the top of the page by every one of them.
  const on = s => { const el = s.page.document.activeElement; return el === s.page.body ? 'nowhere' : el.id || el.textContent.trim(); };
  const s = await signedIn('account', { answer: office });
  await s.tap('#myOrg'); await s.tap('[data-t]'); await s.tap('#orgPractice');
  assert.equal(on(s), 'Run a practice');
  const old = s.$('[data-cp-min="60"]'); await s.tap(old);
  assert.ok(!old.isConnected, 'it was built again');
  assert.equal(on(s), '60 min');
  await s.tap('#cpNext'); assert.equal(on(s), 'cpNext');
  // At the first practice there is nothing earlier, and that button is off.
  for (let n = 0; n < 200 && !s.$('#cpPrev').disabled; n++) await s.tap('#cpPrev');
  assert.ok(s.$('#cpPrev').disabled);
  assert.equal(on(s), 'Run a practice');
  await s.tap('[data-cp-tab="drills"]'); assert.equal(on(s), 'Drills');
  await s.tap('#cpBack'); assert.equal(on(s), 'orgPractice', 'back at what opened it');

  // A date is typed in three parts on a computer, and each of them is a change: its field is not drawn again at all.
  await s.tap('#orgBodyInsights');
  const date = s.$('#oiDate'); date.focus();
  for (const part of ['2026-10-23', '2026-10-01', '0002-10-01', '2025-10-01']) { await s.choose('#oiDate', part); assert.equal(s.page.document.activeElement, date, part); }
  // A list to pick from is given back.
  const lib = await signedIn('account', { answer: office });
  await lib.tap('#adminDrills');
  await lib.choose('#adBandSel', lib.$('#adBandSel').querySelectorAll('option').at(-1).value); assert.equal(on(lib), 'adBandSel');

  // And with a moment's loading in between.
  const t = await signedIn('account', { answer: office });
  await t.tap('#adminQueue'); assert.equal(on(t), 'Trainer review');
  await t.tap('[data-f="all"]'); assert.equal(on(t), 'All');
  // Opened again later it starts at its name, whatever was tapped in it last.
  await t.tap('#adminDone'); await t.tap('#adminQueue'); assert.equal(on(t), 'Trainer review');
});

test('a page opens at its top, and coming back to it returns to where it was left', async () => {
  const drill = { id: 'drill-1', title: 'Ladder', sport_key: 'football', band: 'u10', status: 'published', source_name: 'A coach', position_codes: [], images: [] };
  const s = await signedIn('account', { answer: call => (call.table === 'drills' ? rows([drill]) : office(call)) });
  s.scrollY = 700; await s.tap('#adminDrills');
  assert.ok(s.$('#adNew'));
  assert.equal(s.scrollY, 0, 'the library opens at its top');
  // Far down the library, a drill is opened, and closed again.
  s.scrollY = 4200; await s.tap('[data-ed]');
  assert.ok(s.$('#dSave'));
  assert.equal(s.scrollY, 0, 'the drill opens at its top');
  s.scrollY = 350; await s.tap('#adBack');
  assert.equal(s.scrollY, 4200);
  await s.tap('[data-ed]'); await s.back();
  assert.equal(s.scrollY, 4200, 'with the Back of the device too');
  // A filter draws the library again under whoever is using it.
  s.scrollY = 40; await s.choose('#adBandSel', s.$('#adBandSel').querySelectorAll('option').at(-1).value);
  assert.equal(s.scrollY, 40);
  // Opened the next time it starts from its top.
  s.scrollY = 2000; await s.tap('#adDone');
  assert.equal(s.scrollY, 700, 'Account is where it was left');
  await s.tap('#adminDrills');
  assert.equal(s.scrollY, 0);
  assert.equal(s.page.document.activeElement.textContent.trim(), 'Drill library');
  await s.back();
  // And so does a page that takes the place of another, at the same step of Back.
  await s.tap('#myOrg');
  s.scrollY = 240; await s.tap('#orgNew');
  assert.ok(s.$('#orgCancel'));
  assert.equal(s.scrollY, 0);
  await s.back();
  assert.equal(s.scrollY, 700);
  // Account keeps its own place when another section is opened from a page over it, and that one opens at its top.
  await s.tap('#adminDrills');
  s.scrollY = 300; s.browser.follow('#growth'); await s.rest();
  assert.deepEqual([s.hash(), s.scrollY], ['#growth', 0]);
  await s.back();
  assert.deepEqual([s.hash(), s.scrollY], ['#account', 700]);
});

test('a search typed at the top of a long list is answered there', async () => {
  const s = await signedIn('account', { answer: office });
  await s.tap('#adminQueue');
  s.scrollY = 900; await s.tap('[data-id]');
  assert.equal(s.scrollY, 0);
  await s.back();
  assert.equal(s.scrollY, 900);
  s.scrollY = 60; const search = s.$('#asearch');
  search.focus(); search.value = 'riv'; search.oninput(); search.press('Enter'); await s.rest();
  assert.ok(!search.isConnected, 'drawn again');
  assert.equal(s.scrollY, 60, 'and not where the list was read to before');
  assert.equal(s.page.document.activeElement, s.$('#asearch'));
});

test('the list of assessments keeps its filters while one athlete is looked at', async () => {
  const s = await signedIn('account', { answer: office });
  await s.tap('#myOrg'); await s.tap('[data-t]'); await s.tap('#orgBodyInsights');
  const picked = () => [s.$('#oiDate').value, s.$('#oiSearch').value, s.$('#oiStatus').value];
  await s.choose('#oiDate', '2026-10-01'); s.type('#oiSearch', 'k'); await s.choose('#oiStatus', 'missing');
  const before = picked();
  assert.deepEqual(before, ['2026-10-01', 'k', 'missing']);
  s.scrollY = 620; await s.tap('[data-oi-athlete]');
  assert.ok(s.$('#oiReturn'));
  assert.equal(s.scrollY, 0);
  await s.back();
  assert.deepEqual([picked(), s.scrollY], [before, 620]);
  // Opened from the roster it starts afresh.
  await s.back(); await s.tap('#orgBodyInsights');
  assert.deepEqual([picked().slice(1), s.scrollY], [['', ''], 0]);
});

test('coming in from the public page starts at the name of the form', async () => {
  // What was tapped is on the page that is hidden by then, and the focus went with it: a screen reader said nothing.
  const on = s => { const a = s.page.document.activeElement; return s.$('#root').contains(a) ? a.textContent.trim() : 'nowhere'; };
  const s = await site({});
  const start = s.$('[data-start]'); start.focus();
  await s.tap('[data-start]');
  assert.equal(on(s), 'Who are we building this for?');
  await s.back();
  assert.ok(s.isPublic());
  assert.equal(s.page.document.activeElement, start, 'and Back is to the button');
  // In again, by the browser and by the page: at the question, where it was left.
  await s.forward();
  assert.equal(on(s), 'Who are we building this for?');
  await s.back();
  s.type('#cf', 'Riley'); s.$('#cb').value = '2015-06-01';
  await s.tap('[data-start]');
  assert.equal(on(s), 'Who are we building this for?');
  s.scrollY = 210; await s.tap('#n'); await s.back(); await s.back(); await s.forward();
  assert.deepEqual([on(s), s.scrollY], ['Who are we building this for?', 0]);
  await s.back(); await s.tap('[data-login]');
  assert.ok(s.$('#authform'));
  assert.equal(on(s), 'Parent Playbook');
  // The form that the app itself opens on takes the focus from nobody. The one that takes its place does.
  const app = await site({ at: '/?login=1' });
  assert.ok(app.$('#authform'));
  assert.equal(on(app), 'nowhere');
  // Something written on it is not another page: they stay where they are.
  app.scrollY = 130; await app.submit('#authform');
  assert.equal(app.$('#autherr').textContent, 'Enter your email and password.');
  assert.equal(app.scrollY, 130);
  await app.tap('#swap');
  assert.deepEqual([on(app), app.scrollY], ['Who are we building this for?', 0]);
  app.scrollY = 90; await app.tap('#obLogin');
  assert.ok(app.$('#authform'));
  assert.deepEqual([on(app), app.scrollY], ['Parent Playbook', 0]);
  await app.tap('#forgot'); assert.equal(on(app), 'Parent Playbook');
  await app.tap('#back');
  assert.equal(app.page.document.activeElement, app.$('#forgot'));
  // A page that puts somebody in a field of its own keeps them there.
  app.run("root.innerHTML='<h1>A page</h1><input id=\"own\"><button data-back=\"1\">Done</button>'; root.querySelector('#own').focus()");
  await app.rest();
  assert.equal(app.page.document.activeElement, app.$('#own'));
});

test('each question of the sign-up starts at the question', async () => {
  // The next one was drawn where the last had been scrolled to, which on a small phone is below the question itself.
  const s = await site({});
  await s.tap('[data-start]'); s.type('#cf', 'Riley'); s.$('#cb').value = '2015-06-01';
  s.scrollY = 90; await s.tap('#n');
  assert.ok(s.$('#sports'));
  assert.equal(s.scrollY, 0);
  await s.tap('[data-s="football"]');
  s.scrollY = 580; await s.tap('#n');
  assert.ok(s.$('[data-v="in_season"]'));
  assert.equal(s.scrollY, 0);
  s.scrollY = 60; await s.tap('#b');
  assert.ok(s.$('#sports'));
  assert.equal(s.scrollY, 0, 'and going back is to the question too');
  assert.match(s.page.document.activeElement.textContent, /Riley/);
  // One that is drawn again under the parent's finger stays where it is.
  s.scrollY = 120; await s.tap('#obAllSports');
  assert.equal(s.scrollY, 120);
});

test('with no child on the account, its pages work the same way', async () => {
  const s = await site({ user: PAT, children: [], at: '/#account', answer: office });
  await s.tap('#orgAccountRosters'); await s.tap('[data-t]');
  await s.back(); assert.ok(s.$('#orgNew'));
  await s.back(); assert.ok(s.$('#orgAccountRosters'));
  // Setting up a child from there is not a section, and Back from the first question returns.
  await s.tap('#orgAccountChild');
  assert.ok(s.$('#cf'));
  await s.back();
  assert.ok(s.$('#orgAccountRosters'));
  assert.equal(await s.back(), false);

  // The two sections there are without a child: their own training, and the account.
  const t = await site({ user: PAT, children: [], at: '/#adult', answer: office });
  assert.ok(t.$('#adultAddChild'));
  t.browser.follow('#account'); await t.rest();
  assert.deepEqual([!!t.$('#orgAccountRosters'), t.$('#adultAddChild')], [true, null]);
  await t.back();
  assert.deepEqual([t.hash(), !!t.$('#adultAddChild'), t.$('#orgAccountRosters')], ['#adult', true, null]);
  await t.forward();
  assert.deepEqual([t.hash(), !!t.$('#orgAccountRosters')], ['#account', true]);

  // Somebody with a roster and no child opens the app on the account, under its own address.
  const u = await site({ user: PAT, children: [], at: '/', answer: office });
  assert.deepEqual([u.hash(), !!u.$('#orgAccountRosters')], ['#account', true]);

  // Your training, still loading when the account is opened, does not end up over it.
  let held = null;
  const v = await site({ user: PAT, children: [], at: '/#account', answer: call => (held && call.table === 'adult_goals' ? held.then(() => office(call)) : office(call)) });
  let letGo; held = new Promise(resolve => { letGo = resolve; });
  v.browser.follow('#adult'); await v.rest();
  v.browser.follow('#account'); await v.rest();
  const account = v.$('#orgAccountRosters');
  assert.ok(account);
  letGo(); await v.rest();
  assert.equal(v.$('#orgAccountRosters'), account);
});

test('Back from the athlete\'s details, and from adding another child, returns to the Profile', async () => {
  const s = await signedIn('profile');
  s.ctx.openEditAthlete(); await s.rest();
  assert.deepEqual([!!s.$('#edSave'), extra(s)], [true, 1]);
  await s.back();
  assert.deepEqual(now(s), ['#profile', 0, ['profile']]);

  for (const leave of [() => s.back(), () => s.tap('#b')]) {
    s.ctx.startAddChild(); await s.rest();
    assert.deepEqual([!!s.$('#cf'), extra(s)], [true, 1]);
    await answerFirst(s);
    assert.equal(extra(s), 2);
    await leave();
    assert.equal(s.$('#cf').value, 'Riley');
    await leave();
    assert.deepEqual(now(s), ['#profile', 0, ['profile']]);
  }
  await s.back();
  assert.deepEqual(now(s), ['#week', 0, ['week']]);
});

test('a sheet over one of those pages closes first', async () => {
  const s = await signedIn('profile', { answer: office });
  s.ctx.renderApp('account'); await s.rest();
  await s.tap('#myOrg'); await s.tap('[data-t]');
  sheet(s, 'Remove this player?');
  assert.equal(extra(s), 3);
  await s.back();
  assert.deepEqual([open(s), !!s.$('#orgPractice'), extra(s)], [0, true, 2]);
  // Answered with its button, and the page goes back to the list at the same time.
  sheet(s, 'Remove this player?').remove(); s.$('#orgBack').click(); await s.rest();
  assert.deepEqual([!!s.$('#orgNew'), extra(s)], [true, 1]);
  await s.back();
  assert.ok(s.$('#acctBack'));
});

// =====================================================================================================================
//  Sections with a ← of their own
// =====================================================================================================================

test('leaving Account or Your training by its ← goes back to where it was opened from', async () => {
  const s = await signedIn('profile', { answer: office });
  s.scrollY = 640;
  s.ctx.renderApp('account'); await s.rest();
  assert.deepEqual([s.hashes(), s.scrollY], [['#week', '#profile', '#account'], 0]);
  s.scrollY = 300;
  await s.tap('#toAdult');
  assert.equal(s.hash(), '#adult');
  await s.tap('#adultBack');
  assert.deepEqual([s.hash(), !!s.$('#acctBack'), s.scrollY], ['#account', true, 300]);
  s.drawn.length = 0;
  await s.tap('#acctBack');
  assert.deepEqual([now(s), s.scrollY], [['#profile', 0, ['profile']], 640]);
  await s.back();
  assert.equal(s.hash(), '#week');
  assert.equal(await s.back(), false);
});

test('a coach\'s account has an address of its own, and Back goes to the athlete', async () => {
  const s = await site({ user: PAT, answer: call => (call.table === 'athlete_access' ? rows([{ athlete_id: SAM.id, role: 'coach' }]) : call.table === 'family_members' ? rows([]) : null) });
  const athlete = () => !!s.$('#coachAccount');
  assert.ok(athlete());
  await s.tap('#coachAccount');
  assert.deepEqual([s.hash(), !!s.$('#orgAccountAthlete')], ['#account', true]);
  await s.back();
  assert.deepEqual([s.hash(), athlete()], ['#week', true]);
  await s.tap('#coachAccount'); await s.tap('#orgAccountAthlete');
  assert.deepEqual([s.hash(), athlete()], ['#week', true]);
  assert.equal(await s.back(), false, 'and going back by the button left nothing behind');
});

// =====================================================================================================================
//  Pages written after this
// =====================================================================================================================

test('source: every whole page says how deep it is, or is one that nothing is behind', () => {
  // A page that takes the whole of #root and has something behind it carries data-back on its own Back button
  // (js/sheets.js). These have nothing behind them: a section, or a page that a visit starts on. The spinner shown
  // while a page loads needs no mark, because the app counts it as one step from the section it was opened from.
  const FIRST = {
    'offline.js': ['owRenderCachedWeek'], 'auth.js': ['renderNoAccess', 'renderResetPassword'], 'shell.js': ['renderApp'],
    'screen-coach.js': ['renderCoachView'], 'account.js': ['screenOrganizationAccount'],
    'invites.js': ['renderRedeem', 'renderInviteUnread', 'renderInviteDead', 'renderInviteAccepted'], 'init.js': ['owFailScreen'],
  };
  const spinner = /root\.innerHTML ?= ?H`<div class="center-screen"[^`]*`/g;
  const found = {};
  let pages = 0;
  for (const file of FILES.map(name => name.slice(3)).filter(name => !/^(marketplace|trainer-)/.test(name))) {
    const functions = read('js/' + file).split(/^(?=(?:async )?function )/m).slice(1);
    for (const whole of functions) {
      const source = whole.replace(spinner, '');
      if (!/\broot\.innerHTML ?=|= ?(?:oi|cp)Mount\(\)/.test(source)) continue;
      pages++;
      if (!/data-back/.test(source)) (found[file] ||= []).push(/function (\w+)/.exec(source)[1]);
    }
  }
  assert.ok(pages >= 32, 'the pages were found: ' + pages);
  assert.deepEqual(found, FIRST);
});
