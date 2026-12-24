// A link in a message, opened by somebody invited to follow a child.
//
// Found on 2026-12-23 by opening the same link twice and by opening one with nothing answering:
//   - a link that had been used said "already used, just log in", and logging in came back to the same page. Whoever went
//     back to the message to open the app, which is how a grandparent opens it, could never get in from there;
//   - with no signal, or the server down, a good link said it had been mistyped or deleted, and to ask for another;
//   - accepting with nothing answering said the same, and took the link out of the address.
//
// These run the whole site (tests/support/stand-in-site.cjs), with a database that answers what the test tells it to.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const { site, signedIn, open: opened, rows, gate, PAT, SAM } = require('./support/stand-in-site.cjs');
const { noAnswer, read } = require('./support/stand-in-page.cjs');

const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);

const LINK = '/?invite=token-1';
const INVITE = { status: 'pending', inviter: 'Chris', invite_role: 'family_view', invite_scope: 'athlete', athlete_first_name: 'Sam', needs_code: true, sent_hint: 'the text ending 0142' };
const no = message => ({ data: null, error: { code: 'P0001', message, details: null, hint: null }, status: 400 });

// Opens the link. `preview` and `accept` are the database's answers about the invitation, asked for each time.
function open({ user = null, children = [SAM], preview = () => rows([INVITE]), accept = () => rows('kid-1') } = {}) {
  return site({ at: LINK, user, children, answer: call => (call.table === 'rpc:invite_preview' ? preview() : call.table === 'rpc:accept_invite' ? accept() : null) });
}
const logIn = async s => { s.type('#email', PAT.email); s.type('#pw', 'example-password'); await s.submit('#authform'); };
const digits = s => s.page.body.querySelectorAll('#invCode input');
const typeCode = (s, code) => digits(s).forEach((cell, i) => { cell.value = code[i]; cell.oninput(); });
const inTheApp = s => { assert.deepEqual([s.drawn.at(-1), s.browser.location.search, s.hash()], ['week', '', '#week']); };

test('a link that has been used opens the app for the person who used it', async () => {
  const used = { preview: () => rows([{ ...INVITE, status: 'accepted' }]) };
  let s = await open(used);
  assert.match(s.says(), /This link has already been used.*If that was you, just log in/);
  await s.tap('#invLogin');
  await logIn(s);
  inTheApp(s);
  // Next time they are still signed in, and the message is still how they open it.
  s = await open({ ...used, user: PAT });
  inTheApp(s);
});

test('somebody else opening a used link is told so, and is not sent round to log in again', async () => {
  const s = await open({ user: PAT, children: [], preview: () => rows([{ ...INVITE, status: 'accepted' }]) });
  assert.match(s.says(), /This link has already been used/);
  assert.match(s.says(), /You're signed in as pat@example\.test/);
  assert.equal(s.$('#invLogin').textContent, 'Open Parent Playbook');
  await s.tap('#invLogin');
  assert.equal(s.browser.location.search, '');
  assert.ok(!s.$('#authform'), 'no log-in form for somebody signed in');
  assert.doesNotMatch(s.says(), /already been used/);
});

test('every link that no longer works lets somebody signed in go on to their own playbook', async () => {
  for (const [status, words] of [['revoked', /turned off/], ['expired', /expired/], ['locked', /wrong codes/], ['not_found', /doesn't work/]]) {
    const s = await open({ user: PAT, preview: () => rows([{ ...INVITE, status }]) });
    assert.match(s.says(), words, status);
    await s.tap('#invLogin');
    inTheApp(s);
  }
});

test('with nothing answering, a link is not called mistyped or deleted, and it can be tried again', async () => {
  const thrown = () => { throw new Error('the connection dropped'); };
  for (const [how, preview] of [['no answer', noAnswer], ['the server in trouble', () => ({ data: null, error: { code: '57P03', message: 'the database system is starting up' }, status: 503 })], ['the request failing', thrown]]) {
    let answer = preview;
    const s = await open({ preview: () => answer() });
    assert.match(s.says(), /We can't open your invite right now.*Check your connection/, how);
    assert.doesNotMatch(s.says(), /mistyped|deleted|new one/, how);
    assert.equal(s.browser.location.search, '?invite=token-1', how + ': the link is kept');
    answer = () => rows([INVITE]);
    await s.tap('#invAgain');
    assert.match(s.says(), /Chris wants you to follow Sam's season/, how);
  }
});

test('with nothing answering, somebody signed in can leave the invitation for later', async () => {
  const s = await open({ user: PAT, preview: noAnswer });
  await s.tap('#skip');
  inTheApp(s);
  // Whether a used link is theirs cannot be looked up either: that is no answer, not a dead link.
  const t = await site({ at: LINK, user: PAT, answer: call => (call.table === 'rpc:invite_preview' ? rows([{ ...INVITE, status: 'accepted' }]) : call.table === 'athlete_access' ? noAnswer() : null) });
  assert.match(t.says(), /We can't open your invite right now/);
});

test('accepting with nothing answering leaves the invitation up, with the code still in it', async () => {
  let answer = noAnswer;
  const s = await open({ user: PAT, accept: () => answer() });
  assert.equal(s.$('#accept').disabled, true, 'not before the code is in');
  typeCode(s, '123456');
  await s.tap('#accept');
  assert.match(s.says(), /Chris wants you to follow Sam's season/);
  assert.match(s.$('#codeErr').textContent, /We can't reach Parent Playbook\. Check your connection/);
  assert.equal(digits(s).map(cell => cell.value).join(''), '123456');
  assert.equal(s.browser.location.search, '?invite=token-1');
  // The same tap, with a signal.
  answer = () => rows('kid-1');
  await s.tap('#accept');
  assert.match(s.says(), /You're in\./);
  assert.deepEqual(s.db.of('rpc:accept_invite').map(call => call.args.p_code), ['123456', '123456']);
  assert.equal(s.browser.location.search, '');
  await s.tap('#invGo');
  inTheApp(s);
});

test('a failure on the way from an invitation into the app is said, whichever way they go', async () => {
  // The invitation is answered, and nothing after it is.
  for (const way of ['#skip', '#accept']) for (const children of [[SAM], []]) {
    let down = false;
    const s = await site({ at: LINK, user: PAT, children, answer: call => {
      if (call.table === 'rpc:invite_preview') return rows([{ ...INVITE, needs_code: false }]);
      if (call.table === 'rpc:accept_invite') return rows('kid-1');
      return down ? noAnswer() : null;
    } });
    down = true;
    await s.tap(way);
    assert.match(s.says(), /We can't reach Parent Playbook/, way);
    assert.deepEqual([s.drawn, s.browser.location.search], [[], ''], way);
  }
});

test('accepted, and then nothing answers: that is said, and not that there is no child to see', async () => {
  // The first look for the child comes a moment too early and finds none. The second gets no answer.
  let accepted = false, looks = 0;
  const s = await site({ at: LINK, user: PAT, children: [], answer: call => {
    if (call.table === 'rpc:invite_preview') return rows([{ ...INVITE, needs_code: false }]);
    if (call.table === 'rpc:accept_invite') { accepted = true; return rows('kid-1'); }
    if (accepted && call.table === 'athletes' && !call.one) return ++looks > 1 ? noAnswer() : rows([]);
    return null;
  } });
  await s.tap('#accept');
  if (s.$('#invGo')) await s.tap('#invGo');
  assert.ok(looks > 1, 'it looked again');
  assert.match(s.says(), /We can't reach Parent Playbook/);
  assert.ok(!s.$('#cf'), 'and does not ask them to set up a child of their own');
});

test('an invitation without a code says so too, and the page is left alone while it waits', async () => {
  const s = await open({ user: PAT, preview: () => rows([{ ...INVITE, needs_code: false }]), accept: noAnswer });
  assert.equal(s.$('#accept').disabled, false);
  await s.tap('#accept');
  assert.match(s.$('#codeErr').textContent, /We can't reach Parent Playbook/);
});

test('accepted, with only the answer lost: the next try lets them in', async () => {
  let status = 'pending';
  const answers = [noAnswer, () => no('invite_already_used')];
  const s = await open({ user: PAT, preview: () => rows([{ ...INVITE, status }]), accept: () => { status = 'accepted'; return answers.shift()(); } });
  typeCode(s, '123456');
  await s.tap('#accept');
  assert.match(s.$('#codeErr').textContent, /We can't reach Parent Playbook/);
  await s.tap('#accept');
  inTheApp(s);
});

test('an invite the database turns down still says which way, and the link is done with', async () => {
  for (const [message, words] of [['invite_revoked', /turned off before you got to it/], ['invite_expired', /Invite links last two weeks/], ['invite_locked', /Five wrong codes locked this invite/]]) {
    const s = await open({ user: PAT, accept: () => no(message) });
    typeCode(s, '123456');
    await s.tap('#accept');
    assert.match(s.says(), words, message);
    assert.match(s.says(), /Ask whoever sent it for a new one/, message);
    assert.equal(s.browser.location.search, '', message);
    await s.tap('#invLogin');
    inTheApp(s);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The other end: somebody at home makes the invitation. Found on 2026-12-24, by making one and going on tapping.
// ---------------------------------------------------------------------------------------------------------------------
const KIM = { id: 'kid-2', first_name: 'Kim', family_id: 'fam-1', birthdate: '2013-05-05' };
const FORM = ['#role', '#chan', '#kidPick', '#invPhone', '#invEmail'];

// Profile with the sheet open. `send` is what the message service answers, one invitation at a time.
async function inviting({ children = [SAM], send = () => ({ data: { ok: true }, error: null }) } = {}) {
  let n = 0;
  const live = [];
  const s = await signedIn('profile', call => {
    if (call.table === 'rpc:issue_invite_code') return rows('48000' + n);
    if (call.table !== 'athlete_invites') return null;
    if (call.op === 'insert') { live.push({ ...call.args, id: 'invite-' + ++n, token: 'token-' + n, expires_at: '2027-01-07T00:00:00Z' }); return rows(live.at(-1)); }
    if (call.op === 'update') { const ids = [call.filters.at(-1)[2]].flat(); live.splice(0, live.length, ...live.filter(row => !ids.includes(row.id))); return rows([]); }
    return rows(live.slice());
  }, { children, real: ['profile'] });
  s.copied = [];
  s.ctx.navigator.clipboard = { writeText: async text => { s.copied.push(text); } };
  s.run('sb').functions.invoke = async (name, { body }) => send(name, body);
  s.sheet = () => s.page.top();
  s.words = () => s.sheet().textContent.replace(/\s+/g, ' ');
  await s.tap('#profileInvite');
  s.drawn.length = 0;
  return s;
}

test('once an invitation is made, its sheet says what was made and has no choice left that changes nothing', async () => {
  const s = await inviting();
  await s.tap('[data-r="co_parent"]');
  await s.tap('[data-c="link"]');
  await s.tap('#gen');
  assert.equal(s.sheet().querySelector('h3').textContent, 'Invitation ready to send');
  assert.match(s.words(), /Co-parent for Sam\. They can see the plan and the Journey, and edit\./);
  assert.match(s.words(), /480001.*invite=token-1/);
  assert.deepEqual(FORM.filter(part => s.$(part)), [], 'a tap on "Family view" now would look as if it changed the link');
  assert.equal(s.page.document.activeElement, s.sheet().querySelector('h3'), 'a screen reader starts at what was made');
  await s.tap('#gen');
  assert.deepEqual(s.copied, ["Follow our family's sports journey on Parent Playbook: https://playbookbp.com/?invite=token-1\n\nYour code is 480001"]);

  // The buttons under it come up where "Create invite" was. A double tap must not lose a code that is shown once.
  await s.tap('#inviteAgain');
  await s.tap('#inviteClose');
  assert.match(s.words(), /480001/);
  s.run('{ const now=Date.now(); Date.now=()=>now+700; }');

  // Another one starts from an empty form.
  await s.tap('#inviteAgain');
  assert.equal(opened(s), 1);
  assert.equal(s.sheet().querySelector('h3').textContent, 'Invite someone to help');
  assert.deepEqual(FORM.filter(part => s.$(part)), ['#role', '#chan', '#invPhone', '#invEmail']);
  assert.equal(s.$('#role .chip.on').dataset.r, 'family_view');
  assert.deepEqual(s.drawn, [], 'the page behind is left alone while a sheet is open');

  // The list on Profile has the new one as soon as the sheet is closed.
  assert.doesNotMatch(s.$('#screen').textContent, /invite pending/i);
  await s.tap('#inviteClose');
  assert.equal(opened(s), 0);
  assert.deepEqual(s.drawn, ['profile']);
  assert.match(s.$('#screen').textContent, /invite pending/i);

  // Opened and closed with nothing made: nothing is drawn again.
  await s.tap('#profileInvite');
  await s.tap('#inviteClose');
  assert.deepEqual(s.drawn, ['profile']);
});

test('an invitation that was sent says where it went', async () => {
  for (const [way, box, address, head] of [['email', '#invEmail', 'grandma@example.test', 'Invitation sent'], ['text', '#invPhone', '(201) 555-0134', 'Text sent']]) {
    const s = await inviting({ children: [SAM, KIM] });
    await s.tap('[data-c="' + way + '"]');
    s.type(box, address);
    await s.tap('#gen');
    assert.equal(s.sheet().querySelector('h3').textContent, head);
    assert.ok(s.words().includes('Family view for your whole household. They can see the plan and the Journey. Sent to ' + address + '.'), s.words());
    assert.equal(s.$('#inverr').textContent, '');
    assert.deepEqual([s.$('#inviteClose').textContent, s.$('#inviteClose').className], ['Done', 'btn']);
  }
});

test('a failure is said once, in the sheet and nowhere else', async () => {
  const s = await inviting({ send: () => ({ data: { ok: false, message: 'Texts are off right now.' }, error: null }) });
  s.type('#invPhone', '(201) 555-0134');
  await s.tap('#gen');
  assert.equal(s.$('#inverr').textContent, "Couldn't send automatically (Texts are off right now.) — copy the message below and send it yourself.");
  assert.equal(s.words().split("Couldn't send").length, 2);
  assert.doesNotMatch(s.words(), /Sent to/);
  assert.deepEqual(s.toasts, []);
});

test('when only some went out, only the rest is copied', async () => {
  const answers = [{ data: { ok: true }, error: null }, { data: null, error: { message: 'x', context: {} } }];
  const s = await inviting({ children: [SAM, KIM], send: () => answers.shift() });
  await s.tap('[data-r="coach"]');
  s.sheet().querySelectorAll('#kidPick input').forEach(box => { box.checked = true; });
  await s.tap('[data-c="email"]');
  s.type('#invEmail', 'coach@example.test');
  await s.tap('#gen');
  assert.equal(s.sheet().querySelector('h3').textContent, '1 of 2 sent');
  assert.match(s.words(), /Team Connect \(coach\) for Sam and Kim\. They start with stats only\./);
  assert.match(s.words(), /Sam · their code.*token-1 Sent .*Kim · their code.*token-2 Couldn't send automatically \(no answer from the message service\)\./);
  assert.equal(s.$('#inverr').textContent, 'Copy the rest below and send it yourself.');
  await s.tap('#gen');
  assert.equal(s.copied.length, 1);
  assert.match(s.copied[0], /^Follow Kim's season on Parent Playbook: \S+token-2\s+Your code is 480002$/);
});

test('a coach is not said to get the whole household', async () => {
  const s = await inviting({ children: [SAM, KIM] });
  assert.equal(s.$('#familyScope').hidden, false);
  await s.tap('[data-r="coach"]');
  assert.deepEqual([s.$('#familyScope').hidden, s.$('#kidScope').hidden], [true, false]);
  // What a choice brings up stands under it. The list of children came in above and pushed the button that had just been
  // tapped down the screen.
  const parts = s.$('#invForm').children.map(el => (el.querySelector('#role') ? 'role' : el.id)).filter(id => ['role', 'kidScope', 'familyScope'].includes(id));
  assert.deepEqual(parts, ['role', 'kidScope', 'familyScope']);
  // It was "hidden" and showed all the same: the box is a flex row, and a class wins over the browser's own rule.
  assert.match(read('css/app.css'), /^ {2}\[hidden\]\{display:none!important\}$/m);
});

// Closed while the second of two was on its way.
async function twoChildrenClosed(second) {
  const wait = gate();
  let nth = 0;
  const s = await inviting({ children: [SAM, KIM], send: async () => { if (++nth === 1) return { data: { ok: true }, error: null }; await wait.waiting; return second; } });
  await s.tap('[data-r="coach"]');
  s.sheet().querySelectorAll('#kidPick input').forEach(box => { box.checked = true; });
  await s.tap('[data-c="email"]');
  s.type('#invEmail', 'coach@example.test');
  await s.tap('#gen');
  await s.tap('#inviteClose');
  assert.equal(opened(s), 0);
  wait.open(); await s.rest();
  return s;
}
test('closed while two were being sent: how many went is said, and for whom to make a new one', async () => {
  const s = await twoChildrenClosed({ data: { ok: false, message: 'gateway' }, error: null });
  // It said "Invitation sent", when the coach had got one child of the two.
  assert.deepEqual(s.toasts, ['1 of 2 invitations sent. Make a new one for Kim when you are ready.']);
  const ended = s.db.of('athlete_invites', 'update').flatMap(call => call.filters.at(-1)[2]);
  assert.deepEqual(ended, ['invite-2'], 'the one nobody can send any more is ended, and the one that went is not');
});

test('closed while it was being sent: sent is said, and what nobody can send any more is ended', async () => {
  for (const [reply, words, left] of [[{ data: { ok: true }, error: null }, 'Invitation sent', ['invite-1']], [{ data: null, error: { message: 'x', context: {} } }, 'The invitation was not sent. Make a new one when you are ready.', []]]) {
    const wait = gate();
    const s = await inviting({ send: async () => { await wait.waiting; return reply; } });
    await s.tap('[data-c="email"]');
    s.type('#invEmail', 'grandma@example.test');
    await s.tap('#gen');
    await s.tap('#inviteClose');
    assert.equal(opened(s), 0);
    wait.open(); await s.rest();
    assert.deepEqual(s.toasts, [words]);
    assert.equal(opened(s), 0, 'it does not come back by itself');
    const ended = s.db.of('athlete_invites', 'update').flatMap(call => call.filters.at(-1)[2]);
    assert.deepEqual(['invite-1'].filter(id => !ended.includes(id)), left, 'its code was never shown to anybody');
    assert.equal(/invite pending/i.test(s.$('#screen').textContent), left.length === 1, 'the list on Profile agrees');
  }
});
