// The 2026-12-23 audit found that the edge functions could be leaned on in five ways. Each fix is pinned here:
//   - send-invite-sms and send-invite were a free gateway: no send limit, any country's number, and free-text names
//     in a message that goes out under our name (the rules are in supabase/functions/_shared/invite-guard.mjs);
//   - notify-report never checked the write that records "support has been told", so a failed write re-sent the
//     same email for every open report every 15 minutes;
//   - story-video-review answered only the website's origin, so the iOS and Android apps could not call it;
//   - one push endpoint that never answers held up every parent behind it in the send loop.
// Nothing here talks to Supabase, Twilio, Resend, OpenAI, Apple or Google. The database is the in-memory fake, given
// an access_log that can do what the limits need, and every gateway is a recording function.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { fakeSupabase, callerWithTables, fakeWebPush } = require('./support/fake-supabase.cjs');

const functions = path.join(__dirname, '../supabase/functions');
const load = file => import(pathToFileURL(path.join(functions, file)).href);
const loadGuard = () => load('_shared/invite-guard.mjs');
const loadText = () => load('send-invite-sms/handler.mjs');
const loadEmail = () => load('send-invite/handler.mjs');
const loadReport = () => load('notify-report/handler.mjs');
const loadStory = () => load('story-video-review/handler.mjs');
const loadNative = () => load('_shared/native-push.mjs');
const loadPolicy = () => load('_shared/push-policy.mjs');

const START = Date.parse('2026-12-23T12:00:00Z');
const HOUR = 3600000;
const CODE = '123456';
// issue_invite_code() stores sha256(code || ':' || token) as hex.
const hashOf = (code, token) => crypto.createHash('sha256').update(code + ':' + token).digest('hex');
const post = (name, body) => new Request('https://project.supabase.co/functions/v1/' + name, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer user-token' }, body: JSON.stringify(body),
});
const ownerOf = (userId, athleteId) => callerWithTables({ id: userId }, { athlete_access: [{ athlete_id: athleteId, guardian_id: userId, role: 'owner', revoked_at: null }] });
// 555-01xx numbers are set aside for examples and reach nobody.
const phone = n => '+1201555' + String(100 + n).padStart(4, '0');

// access_log as the invite senders use it, which the shared fake cannot do: created_at is stamped by "the
// database" (the test clock), and a filter can name a key inside detail the way PostgREST takes it (detail->>to).
// `errors` fails an operation as the shared fake does ('select:access_log', 'insert:access_log',
// 'delete:access_log') and can be changed between calls; `countAs` answers every count with that value and no error;
// `blind` names a column no count can match on, which is what a filter the database reads differently looks like.
function withLedger(db, { clock, errors = {}, countAs, blind } = {}) {
  db.tables.access_log ||= [];
  let nextId = 1;
  const cell = (row, column) => {
    const [field, key] = column.split('->>');
    return (key === undefined ? row[field] : (row[field] || {})[key]) ?? null;
  };
  const from = db.from.bind(db);
  db.from = table => {
    if (table !== 'access_log') return from(table);
    const state = { op: 'select', values: null, filters: [], options: null };
    const matches = row => state.filters.every(([kind, column, value]) => {
      if (state.op === 'select' && column === blind) return false;
      const found = cell(row, column);
      return kind === 'eq' ? found === value : found !== null && found >= value;
    });
    const execute = () => {
      const failure = errors[state.op + ':access_log'];
      if (failure) return { data: null, count: null, error: failure };
      if (state.op === 'insert') {
        db.tables.access_log.push({ id: nextId++, created_at: clock().toISOString(), ...state.values });
        return { data: null, error: null };
      }
      if (state.op === 'delete') {
        db.tables.access_log = db.tables.access_log.filter(row => !matches(row));
        return { data: null, error: null };
      }
      const found = db.tables.access_log.filter(matches);
      return { data: state.options?.head ? null : found, count: countAs === undefined ? found.length : countAs, error: null };
    };
    const builder = {
      select(_columns, options) { state.options = options || null; return builder; },
      insert(values) { state.op = 'insert'; state.values = values; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(column, value) { state.filters.push(['eq', column, value]); return builder; },
      gte(column, value) { state.filters.push(['gte', column, value]); return builder; },
      then(resolve, reject) { try { resolve(execute()); } catch (error) { reject(error); } },
    };
    return builder;
  };
  return db;
}

// ------------------------------------------------------------------------------------------------ send-invite-sms

const TWILIO = { TWILIO_ACCOUNT_SID: 'AC_synthetic', TWILIO_AUTH_TOKEN: 'auth_synthetic', TWILIO_PHONE_NUMBER: '+15550000000', SITE_URL: 'https://playbookbp.com' };
const textInvite = (id, to, extra = {}) => ({ id, athlete_id: 'a1', role: 'family_view', scope: 'athlete', token: 'tok-' + id, invited_phone: to, created_by: 'p1',
  expires_at: '2027-01-06T12:00:00Z', accepted_at: null, revoked_at: null, code_hash: hashOf(CODE, 'tok-' + id), ...extra });

// Two households share one database: p1 owns athlete a1 (Sam) and p2 owns athlete a2 (Ava).
async function textBench({ invites, athletes, guardians, ledger = {}, env = TWILIO } = {}) {
  const time = { now: START };
  const clock = () => new Date(time.now);
  const errors = ledger.errors || {};
  const db = withLedger(fakeSupabase({
    athlete_invites: invites,
    athletes: athletes || [{ id: 'a1', first_name: 'Sam', family_id: 'f1' }, { id: 'a2', first_name: 'Ava', family_id: 'f2' }],
    guardians: guardians || [{ id: 'p1', display_name: 'Jordan Parent' }, { id: 'p2', display_name: 'Riley Other' }],
  }), { clock, errors, countAs: ledger.countAs, blind: ledger.blind });
  const gateway = { status: 201, texts: [], says: "The 'To' number is not a valid phone number" };
  const fetch = async (url, init) => {
    gateway.texts.push({ url: String(url), to: new URLSearchParams(init.body).get('To'), body: new URLSearchParams(init.body).get('Body') });
    return new Response(JSON.stringify(gateway.status < 300 ? { sid: 'SM_synthetic' } : { code: 21211, message: gateway.says }), { status: gateway.status });
  };
  const logged = [];
  const { createSendInviteSmsHandler } = await loadText();
  const as = (userId, athleteId) => createSendInviteSmsHandler({ callerClient: ownerOf(userId, athleteId), db, fetch, env, now: clock, log: (...args) => logged.push(args) });
  const p1 = as('p1', 'a1');
  const send = async (inviteId, handle = p1) => {
    const res = await handle(post('send-invite-sms', { invite_id: inviteId, code: CODE }));
    return { status: res.status, body: await res.json() };
  };
  return { db, time, errors, gateway, logged, as, send };
}

test('texts: only a +1 number with ten digits, in the United States or Canada, passes', async () => {
  const { isUsOrCanadaNumber } = await loadGuard();
  for (const number of ['+12015550123', '+14165550123', '+19075550123', '+18085550123', '+17875550123', '+19395550123', '+13405550123', '+16715550123', '+16705550123', '+16845550123', '+18005550123']) {
    assert.equal(isUsOrCanadaNumber(number), true, number);
  }
  for (const [number, why] of [
    ['+447911123456', 'a UK number'], ['+33612345678', 'a French number'], ['+8613800138000', 'a Chinese number'],
    ['+1201555012', 'nine digits, which the column\'s own check lets through'], ['+120155501234', 'eleven digits, which it also lets through'], ['+1201555', 'six digits'],
    ['+10123456789', 'an area code starting 0'], ['+11234567890', 'an area code starting 1'],
    ['+18765550123', 'Jamaica'], ['+16585550123', 'Jamaica, second code'], ['+18095550123', 'Dominican Republic'], ['+12425550123', 'Bahamas'],
    ['+14415550123', 'Bermuda'], ['+18685550123', 'Trinidad and Tobago'], ['+17215550123', 'Sint Maarten'], ['+19005550123', 'premium rate'],
    ['12015550123', 'no plus'], ['+1 201 555 0123', 'spaces'], ['+1201555012a', 'a letter'], ['', 'empty'], [null, 'null'], [12015550123, 'a number, not text'],
  ]) {
    assert.equal(isUsOrCanadaNumber(number), false, why);
  }
});

test('texts: a US number is texted, and a UK, short or Caribbean number is refused with a plain 400 before anything is sent or counted', async () => {
  const bench = await textBench({ invites: [
    textInvite('us', '+12015550123'), textInvite('canada', '+14165550123'),
    textInvite('uk', '+447911123456'), textInvite('short', '+1201555012'), textInvite('jamaica', '+18765550123'), textInvite('premium', '+19005550123'),
  ] });
  for (const id of ['us', 'canada']) {
    const { status, body } = await bench.send(id);
    assert.equal(status, 200, id);
    assert.deepEqual(body, { ok: true, sid: 'SM_synthetic' });
  }
  assert.deepEqual(bench.gateway.texts.map(text => text.to), ['+12015550123', '+14165550123']);

  for (const id of ['uk', 'short', 'jamaica', 'premium']) {
    const { status, body } = await bench.send(id);
    assert.equal(status, 400, id);
    assert.deepEqual(body, { error: 'unsupported_number', message: 'Invites can only be texted to US and Canada numbers.' }, id);
  }
  assert.equal(bench.gateway.texts.length, 2, 'a refused number never reaches the gateway');
  assert.equal(bench.db.tables.access_log.length, 2, 'and never uses up an allowance');
  assert.equal(bench.db.tables.athlete_invites.find(invite => invite.id === 'uk').sent_via, undefined);
});

test('texts: a caller gets 10 in 24 hours; the 11th is refused with 429, other callers are not affected, and it clears a day later', async () => {
  const { LIMITS } = await loadGuard();
  assert.equal(LIMITS.caller, 10);
  const mine = Array.from({ length: 12 }, (_unused, i) => textInvite('i' + (i + 1), phone(i + 1)));
  const theirs = textInvite('j1', phone(50), { athlete_id: 'a2', created_by: 'p2' });
  const bench = await textBench({ invites: [...mine, theirs] });

  for (let n = 1; n <= 10; n++) assert.equal((await bench.send('i' + n)).status, 200, 'send ' + n + ' is inside the limit');
  const refused = await bench.send('i11');
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.body, { error: 'rate_limited', limit: 'caller', message: 'You have reached the limit of 10 invite texts in 24 hours.' });
  assert.equal(bench.gateway.texts.length, 10, 'the refused text never reaches the gateway');
  assert.equal(bench.db.tables.athlete_invites.find(invite => invite.id === 'i11').sent_via, undefined);
  assert.equal(bench.db.tables.access_log.length, 10, 'a refused send is not counted, so asking again cannot extend the wait');

  assert.equal((await bench.send('j1', bench.as('p2', 'a2'))).status, 200, 'another parent has their own allowance');

  bench.time.now = START + 23 * HOUR;
  assert.equal((await bench.send('i11')).status, 429, 'still inside the 24 hours');
  bench.time.now = START + 24 * HOUR + 1000;
  assert.equal((await bench.send('i11')).status, 200, 'the first ten are now more than 24 hours old');
});

const HAD_ENOUGH = { error: 'rate_limited', limit: 'recipient', message: 'This number has had as many invite texts as we send to one number in 24 hours.' };
test('texts: a parent can invite one coach for each of six children in 24 hours; the 7th text to that number is refused, another number is not', async () => {
  // Every child has an invite of its own. The limit was 3 to a number, and a fourth child's coach was not told.
  const { LIMITS } = await loadGuard();
  assert.deepEqual({ ...LIMITS }, { caller: 10, toOne: 6, fromOthers: 3, invite: 3 });
  const coach = phone(7);
  const bench = await textBench({ invites: [...Array.from({ length: 7 }, (_unused, i) => textInvite('i' + (i + 1), coach)), textInvite('i8', phone(8))] });
  for (let n = 1; n <= 6; n++) assert.equal((await bench.send('i' + n)).status, 200, 'child ' + n);
  const refused = await bench.send('i7');
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.body, HAD_ENOUGH);
  assert.equal(bench.gateway.texts.length, 6);
  assert.equal((await bench.send('i8')).status, 200, 'a different number is not held back');
  bench.time.now = START + 24 * HOUR + 1000;
  assert.equal((await bench.send('i7')).status, 200);
});

test('texts: a number that has had 3 from other callers in 24 hours gets no more, whoever asks', async () => {
  const sameNumber = phone(7);
  const bench = await textBench({ invites: [
    textInvite('i1', sameNumber), textInvite('i2', sameNumber), textInvite('i3', sameNumber),
    textInvite('j1', sameNumber, { athlete_id: 'a2', created_by: 'p2' }), textInvite('j2', sameNumber, { athlete_id: 'a2', created_by: 'p2' }),
    textInvite('j3', phone(8), { athlete_id: 'a2', created_by: 'p2' }),
  ] });
  const p2 = bench.as('p2', 'a2');
  assert.equal((await bench.send('i1')).status, 200);
  assert.equal((await bench.send('i2')).status, 200);
  assert.equal((await bench.send('j1', p2)).status, 200, 'the third text to this number, from a different household');
  assert.equal((await bench.send('i3')).status, 200, 'the first household has only had one other before it');
  const refused = await bench.send('j2', p2);
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.body, HAD_ENOUGH);
  assert.equal(bench.gateway.texts.filter(text => text.to === sameNumber).length, 4);
  assert.equal((await bench.send('j3', p2)).status, 200, 'a different number is not held back');

  bench.time.now = START + 24 * HOUR + 1000;
  assert.equal((await bench.send('j2', p2)).status, 200, 'a day later the number can be texted again');
});

test('texts: one invite row gets 3 sends for good, so pointing it at a new number each time stops working', async () => {
  // The caller may update their own invite rows, so the number on one row can be changed between sends. Each new
  // number is inside the per-number limit; the invite's own count is what stops it, and it does not expire.
  const bench = await textBench({ invites: [textInvite('i1', phone(1))] });
  const repoint = to => { bench.db.tables.athlete_invites[0].invited_phone = to; };
  assert.equal((await bench.send('i1')).status, 200);
  repoint(phone(2));
  assert.equal((await bench.send('i1')).status, 200);
  repoint(phone(3));
  assert.equal((await bench.send('i1')).status, 200);
  repoint(phone(4));
  const refused = await bench.send('i1');
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.body, { error: 'rate_limited', limit: 'invite', message: 'This invite has reached the limit of 3 texts.' });
  assert.deepEqual(bench.gateway.texts.map(text => text.to), [phone(1), phone(2), phone(3)]);

  bench.time.now = START + 30 * 24 * HOUR;
  assert.equal((await bench.send('i1')).status, 429, 'an invite\'s count does not clear with time');
  assert.equal(bench.gateway.texts.length, 3);
});

test('texts: fifteen sends at once cannot get more than ten through', async () => {
  // Each send is written first and counted with its own row. Counting first would let every one of these see
  // "nine so far" and pass.
  const bench = await textBench({ invites: Array.from({ length: 15 }, (_unused, i) => textInvite('i' + (i + 1), phone(i + 1))) });
  const results = await Promise.all(Array.from({ length: 15 }, (_unused, i) => bench.send('i' + (i + 1))));
  for (const result of results) assert.ok(result.status === 200 || result.status === 429, 'status ' + result.status);
  const through = results.filter(result => result.status === 200).length;
  assert.ok(through <= 10, through + ' got through');
  assert.equal(bench.gateway.texts.length, through);
  assert.equal(bench.db.tables.access_log.length, through, 'only the sends that went ahead are still counted');
});

test('texts: when the limit cannot be checked the text is not sent', async () => {
  const down = { code: '08006', message: 'connection to 10.0.0.5 failed' };
  for (const [what, ledger] of [
    ['the count cannot be read', { errors: { 'select:access_log': down } }],
    ['the send cannot be recorded', { errors: { 'insert:access_log': down } }],
    // Answers with no error in them that still are not a count. Not-a-number is the one that would slip through a
    // plain "is it a number, is it over the limit" check.
    ['the count comes back empty', { countAs: null }],
    ['the count comes back as not-a-number', { countAs: NaN }],
    ['the count comes back as text', { countAs: '2' }],
    ['the count comes back negative', { countAs: -1 }],
    ['the count comes back as zero, though this send was just recorded', { countAs: 0 }],
  ]) {
    const bench = await textBench({ invites: [textInvite('i1', phone(1))], ledger });
    const { status, body } = await bench.send('i1');
    assert.equal(status, 503, what);
    assert.deepEqual(body, { error: 'limit_unavailable', message: 'The sending limit could not be checked just now, so the text was not sent.' }, what);
    assert.equal(bench.gateway.texts.length, 0, what + ': nothing is sent');
    assert.equal(bench.db.tables.athlete_invites[0].sent_via, undefined, what);
    assert.equal(bench.db.tables.access_log.length, 0, what + ': and nothing stays counted');
    assert.ok(!JSON.stringify(body).includes('10.0.0.5'), 'database error text is not echoed');
    assert.equal(bench.logged.length, 1, what + ': it is logged once');
    assert.match(bench.logged[0][0], /^invite_sms_send: the (send could not be recorded|sends could not be counted), so (it|this one) was refused$/);
    if (ledger.errors) assert.ok(JSON.stringify(bench.logged).includes('10.0.0.5'), what + ': the reason is in the function\'s log');
  }

  // Once the database answers again, the same invite goes out.
  const bench = await textBench({ invites: [textInvite('i1', phone(1))], ledger: { errors: { 'select:access_log': down } } });
  assert.equal((await bench.send('i1')).status, 503);
  delete bench.errors['select:access_log'];
  assert.equal((await bench.send('i1')).status, 200);
});

test('texts: a count that does not include the send just recorded is not believed', async () => {
  // Every count is taken after the send's own row is written, so a true answer is never zero. A filter that quietly
  // matches nothing (a key inside detail read differently from how it was written, a copy of the database that is
  // behind) would otherwise switch that limit off with nothing to show for it.
  for (const [blind, counts] of [['actor_id', [0, 1, 0, 1]], ['detail->>to', [1, 0, 0, 1]], ['detail->>invite_id', [1, 1, 1, 0]]]) {
    const bench = await textBench({ invites: [textInvite('i1', phone(1))], ledger: { blind } });
    const { status, body } = await bench.send('i1');
    assert.equal(status, 503, blind);
    assert.deepEqual(body, { error: 'limit_unavailable', message: 'The sending limit could not be checked just now, so the text was not sent.' }, blind);
    assert.equal(bench.gateway.texts.length, 0, blind);
    assert.equal(bench.db.tables.access_log.length, 0, blind + ': the refused send is taken back off the count');
    assert.equal(bench.logged.length, 1);
    assert.equal(bench.logged[0][0], 'invite_sms_send: the sends could not be counted, so this one was refused');
    assert.deepEqual(bench.logged[0][1], counts.map(count => ({ count, error: null })), blind + ': the log shows which count was wrong');
  }

  // What that protects: five invites to one number, with the per-number count unable to see any of them. Believing
  // "none so far" five times would send all five.
  const bench = await textBench({ invites: [1, 2, 3, 4, 5].map(n => textInvite('i' + n, phone(1))), ledger: { blind: 'detail->>to' } });
  for (const id of ['i1', 'i2', 'i3', 'i4', 'i5']) assert.equal((await bench.send(id)).status, 503, id);
  assert.equal(bench.gateway.texts.length, 0);
});

test('texts: a refused send that cannot be taken back off the count is still refused, and simply counts', async () => {
  const bench = await textBench({ invites: Array.from({ length: 12 }, (_unused, i) => textInvite('i' + (i + 1), phone(i + 1))) });
  for (let n = 1; n <= 10; n++) assert.equal((await bench.send('i' + n)).status, 200);
  bench.errors['delete:access_log'] = { code: '57014', message: 'canceling statement due to statement timeout' };
  assert.equal((await bench.send('i11')).status, 429);
  assert.equal(bench.gateway.texts.length, 10);
  assert.equal(bench.db.tables.access_log.length, 11, 'it errs on the side of sending less');
  assert.ok(JSON.stringify(bench.logged).includes('could not be removed from the count'));
});

test('texts: a send the gateway refuses is still counted, so a failing text cannot be retried without end', async () => {
  const bench = await textBench({ invites: [1, 2, 3, 4, 5, 6, 7].map(n => textInvite('i' + n, phone(9))) });
  bench.gateway.status = 400;
  for (const id of ['i1', 'i2', 'i3', 'i4', 'i5', 'i6']) {
    const { status, body } = await bench.send(id);
    assert.equal(status, 502);
    assert.deepEqual(body, { error: 'send_failed', status: 400, message: 'The text service did not accept it.' });
  }
  assert.equal(bench.db.tables.access_log.length, 6);
  const seventh = await bench.send('i7');
  assert.equal(seventh.status, 429, 'the number\'s limit is reached by attempts, not only by deliveries');
  assert.equal(seventh.body.limit, 'recipient');
  assert.equal(bench.gateway.texts.length, 6, 'the gateway is not asked a seventh time');
});

test('texts: what the gateway said, and which secret is missing, go to the function\'s log and never to the caller', async () => {
  const number = phone(1);
  const bench = await textBench({ invites: [textInvite('i1', number)] });
  bench.gateway.status = 400;
  bench.gateway.says = 'The number ' + number + ' is unverified. Trial accounts cannot send messages to unverified numbers';
  assert.deepEqual(await bench.send('i1'), { status: 502, body: { error: 'send_failed', status: 400, message: 'The text service did not accept it.' } });
  assert.equal(bench.logged.length, 1);
  assert.equal(bench.logged[0][0], 'send-invite-sms: the gateway refused invite i1 with HTTP 400');
  assert.deepEqual(bench.logged[0][1], { code: 21211, message: 'The number [number] is unverified. Trial accounts cannot send messages to unverified numbers' });
  assert.ok(!JSON.stringify(bench.logged).includes(number.slice(2)), 'the log does not keep the number the gateway repeated back');

  const unset = await textBench({ invites: [textInvite('i1', number)], env: { TWILIO_ACCOUNT_SID: 'AC_synthetic', SITE_URL: 'https://playbookbp.com' } });
  const refused = await unset.send('i1');
  assert.deepEqual(refused, { status: 503, body: { error: 'sms_not_configured', message: 'Texting is not set up yet: sms_not_configured.' } });
  assert.ok(!JSON.stringify(refused.body).includes('TWILIO'), 'no secret is named to the caller');
  assert.equal(unset.logged.length, 1);
  assert.match(unset.logged[0][0], /Missing TWILIO_AUTH_TOKEN \(or TWILIO_API_KEY \+ TWILIO_API_SECRET\), TWILIO_PHONE_NUMBER \(or TWILIO_MESSAGING_SERVICE_SID\)\./);
  assert.equal(unset.gateway.texts.length, 0);
  assert.equal(unset.db.tables.access_log.length, 0, 'a text that could not be tried uses up no allowance');
});

test('texts: the count is kept in access_log under the caller, with no athlete, and never holds the number itself', async () => {
  const sameNumber = phone(21);
  const bench = await textBench({ invites: [textInvite('i1', sameNumber), textInvite('i2', phone(22)), textInvite('j1', sameNumber, { athlete_id: 'a2', created_by: 'p2' })] });
  await bench.send('i1');
  await bench.send('i2');
  await bench.send('j1', bench.as('p2', 'a2'));
  const rows = bench.db.tables.access_log;
  assert.deepEqual(rows.map(row => [row.actor_id, row.athlete_id, row.action, row.detail.invite_id]), [
    ['p1', null, 'invite_sms_send', 'i1'], ['p1', null, 'invite_sms_send', 'i2'], ['p2', null, 'invite_sms_send', 'j1'],
  ]);
  // No athlete on the row: access_log only shows a signed-in user rows that name an athlete they can edit, so
  // nobody can read a number's hash back and insert rows of their own under it.
  for (const row of rows) {
    assert.match(row.detail.to, /^[0-9a-f]{64}$/);
    assert.match(row.detail.attempt, /^[0-9a-f-]{36}$/);
    assert.deepEqual(Object.keys(row.detail).sort(), ['attempt', 'invite_id', 'to']);
  }
  assert.equal(rows[0].detail.to, rows[2].detail.to, 'the same number counts as the same destination for every caller');
  assert.notEqual(rows[0].detail.to, rows[1].detail.to);
  assert.equal(new Set(rows.map(row => row.detail.attempt)).size, 3);
  const stored = JSON.stringify(rows);
  for (const secret of [sameNumber, sameNumber.slice(2), phone(22), 'auth_synthetic']) assert.ok(!stored.includes(secret), secret + ' is not in the log');

  // The hash is keyed with the gateway credential, so it cannot be worked out from the number alone.
  const other = await textBench({ invites: [textInvite('i1', sameNumber)], env: { ...TWILIO, TWILIO_AUTH_TOKEN: 'another_token' } });
  await other.send('i1');
  assert.notEqual(other.db.tables.access_log[0].detail.to, rows[0].detail.to);
});

test('names: a name that carries a link or a phone number is dropped, and an ordinary one is only tidied', async () => {
  const { cleanName, NAME_MAX } = await loadGuard();
  assert.equal(NAME_MAX, 40);
  for (const name of [
    'Win a prize at http://evil.example/claim', 'HTTPS://EVIL.EXAMPLE', 'evil.example', 'see www.evil', 'ftp://files', 'Sam bit.ly/x', 'sam@evil.example',
    '\uff45\uff56\uff49\uff4c\uff0e\uff45\uff58\uff41\uff4d\uff50\uff4c\uff45', // full-width letters and full stop
    'evil\u3002example',            // an ideographic full stop, which browsers read as a dot
    'ev\u200bil.exa\u200bmple',     // zero-width spaces inside the words
    'evil\u034f.example',           // an invisible combining mark before the dot
    'ex\ufeffample.com', '10.0.0.1', 'call 201 555 0199 now', 'text 2015550',
    'a'.repeat(39) + ' evil.example', // the link starts after the 40th character
  ]) {
    assert.equal(cleanName(name), '', JSON.stringify(name));
  }
  for (const [name, cleaned] of [
    ['Sam', 'Sam'], ['Mary Jane', 'Mary Jane'], ["D'Angelo", "D'Angelo"], ['Zo\u00eb-Marie', 'Zo\u00eb-Marie'], ['Nguy\u1ec5n', 'Nguy\u1ec5n'],
    ['\u0645\u062d\u0645\u062f', '\u0645\u062d\u0645\u062f'], ['\u738b\u5c0f\u660e', '\u738b\u5c0f\u660e'],
    ['A.J.', 'A.J.'], ['Jordan P. Parent', 'Jordan P. Parent'], ['St. John', 'St. John'], ['Sam 2', 'Sam 2'],
    ['<img src=x onerror=alert(1)>', '<img src=x onerror=alert(1)>'], // markup is the email's escaping, not this
    ['  lots   of\tspace  ', 'lots of space'],
    ['Sam\n\nReply STOP to opt out.', 'Sam Reply STOP to opt out.'],  // one line, never a paragraph of its own
    ['Sam\u0000\u0007\u001b', 'Sam'], ['\u202eSam\u202c', 'Sam'], ['Sa\u200bm', 'Sam'],
    ['x'.repeat(60), 'x'.repeat(40)], ['\ud83d\ude00'.repeat(45), '\ud83d\ude00'.repeat(40)],
  ]) {
    assert.equal(cleanName(name), cleaned, JSON.stringify(name));
  }
  for (const notText of [null, undefined, 42, {}, ['Sam']]) assert.equal(cleanName(notText), '');
});

test('texts: a child or parent name with a link in it never reaches the text, which falls back to neutral words', async () => {
  const lure = ['Win a prize at http://evil.example/claim', 'evil.example', 'Sam bit.ly/x', '\uff45\uff56\uff49\uff4c\uff0e\uff45\uff58\uff41\uff4d\uff50\uff4c\uff45', 'ev\u200bil.example', 'call 201 555 0199 now'];
  for (const name of lure) {
    for (const [what, athletes, guardians, opening] of [
      ['child', [{ id: 'a1', first_name: name, family_id: 'f1' }], undefined, "Jordan invited you to follow their athlete's season on Parent Playbook."],
      ['parent', undefined, [{ id: 'p1', display_name: name }], "You're invited to follow Sam's season on Parent Playbook."],
      ['both', [{ id: 'a1', first_name: name, family_id: 'f1' }], [{ id: 'p1', display_name: 'Jordan ' + name }], "You're invited to follow their athlete's season on Parent Playbook."],
    ]) {
      const bench = await textBench({ invites: [textInvite('i1', phone(1))], athletes, guardians });
      assert.equal((await bench.send('i1')).status, 200, what);
      const body = bench.gateway.texts[0].body;
      assert.equal(body, opening + '\n\nhttps://playbookbp.com/?invite=tok-i1\n\nYour code: 123456\n\nReply STOP to opt out.', what + ' named ' + JSON.stringify(name));
      assert.ok(!/evil|prize|bit\.ly|0199/i.test(body.normalize('NFKC')), body);
      assert.equal((body.match(/https?:\/\//g) || []).length, 1, 'the only link in the text is the invite');
    }
  }
});

test('texts: an ordinary name is used as typed, a long one is cut to 40 characters, and a line break cannot start a new paragraph', async () => {
  const bench = await textBench({
    invites: [textInvite('i1', phone(1)), textInvite('i2', phone(2), { athlete_id: 'a2' })],
    athletes: [{ id: 'a1', first_name: 'Zo\u00eb-Marie', family_id: 'f1' }, { id: 'a2', first_name: 'Sam\n\nReply STOP to opt out.\n\n' + 'z'.repeat(60), family_id: 'f1' }],
    guardians: [{ id: 'p1', display_name: "D'Angelo   Smith" }],
  });
  await bench.send('i1');
  assert.ok(bench.gateway.texts[0].body.startsWith("D'Angelo invited you to follow Zo\u00eb-Marie's season on Parent Playbook.\n\n"), bench.gateway.texts[0].body);

  await bench.send('i2', bench.as('p1', 'a2'));
  const body = bench.gateway.texts[1].body;
  const [opening, link, code, optOut, ...more] = body.split('\n\n');
  assert.deepEqual(more, [], 'the text keeps its four paragraphs');
  const shown = 'Sam Reply STOP to opt out. ' + 'z'.repeat(13);
  assert.equal(shown.length, 40);
  assert.equal(opening, "D'Angelo invited you to follow " + shown + "'s season on Parent Playbook.");
  assert.equal(link, 'https://playbookbp.com/?invite=tok-i2');
  assert.equal(code, 'Your code: 123456');
  assert.equal(optOut, 'Reply STOP to opt out.');
});

// ---------------------------------------------------------------------------------------------------- send-invite

const TEMPLATE = '<html><h1>{{invite_headline}}</h1><p>{{invite_intro}}</p>{{code_block}}<a href="{{invite_url}}">Open</a>'
  + '<p>{{athlete_first}} / {{inviter_first}} / {{inviter_full}} / {{sent_by_line}} / {{access_second}}</p></html>';
const emailInvite = (id, to, extra = {}) => ({ id, athlete_id: 'a1', role: 'family_view', scope: 'athlete', token: 'tok-' + id, invited_email: to, created_by: 'p1',
  expires_at: '2027-01-06T12:00:00Z', accepted_at: null, revoked_at: null, code_hash: hashOf(CODE, 'tok-' + id), ...extra });

async function emailBench({ invites, athletes, guardians, ledger = {}, db: sharedDb, time: sharedTime } = {}) {
  const time = sharedTime || { now: START };
  const clock = () => new Date(time.now);
  const errors = ledger.errors || {};
  const db = sharedDb || withLedger(fakeSupabase({
    athlete_invites: invites,
    athletes: athletes || [{ id: 'a1', first_name: 'Sam', birthdate: '2016-01-01', family_id: 'f1' }, { id: 'a2', first_name: 'Ava', birthdate: '2018-01-01', family_id: 'f2' }],
    guardians: guardians || [{ id: 'p1', display_name: 'Jordan Parent' }, { id: 'p2', display_name: 'Riley Other' }],
    athlete_sports: [], sports: [],
  }), { clock, errors, countAs: ledger.countAs, blind: ledger.blind });
  const gateway = { status: 200, emails: [] };
  const fetch = async (url, init = {}) => {
    if (String(url).endsWith('/emails/invite.html')) return new Response(TEMPLATE, { status: 200 });
    gateway.emails.push(JSON.parse(init.body));
    return new Response(JSON.stringify(gateway.status === 200 ? { id: 'email_1' } : { message: 'domain not verified' }), { status: gateway.status });
  };
  const logged = [];
  const { createSendInviteHandler } = await loadEmail();
  const as = (userId, athleteId) => createSendInviteHandler({ callerClient: ownerOf(userId, athleteId), db, fetch, env: { RESEND_API_KEY: 're_synthetic', SITE_URL: 'https://playbookbp.com' }, now: clock, log: (...args) => logged.push(args) });
  const p1 = as('p1', 'a1');
  const send = async (inviteId, handle = p1) => {
    const res = await handle(post('send-invite', { invite_id: inviteId, code: CODE }));
    return { status: res.status, body: await res.json() };
  };
  return { db, time, errors, gateway, logged, as, send };
}

test('emails: a caller gets 10 in 24 hours; the 11th is refused with 429 and clears a day later', async () => {
  const bench = await emailBench({ invites: Array.from({ length: 11 }, (_unused, i) => emailInvite('i' + (i + 1), 'kin' + (i + 1) + '@example.invalid')) });
  for (let n = 1; n <= 10; n++) assert.equal((await bench.send('i' + n)).status, 200, 'send ' + n + ' is inside the limit');
  const refused = await bench.send('i11');
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.body, { error: 'rate_limited', limit: 'caller', message: 'You have reached the limit of 10 invite emails in 24 hours.' });
  assert.equal(bench.gateway.emails.length, 10);
  assert.equal(bench.db.tables.access_log.length, 10);
  assert.ok(bench.db.tables.access_log.every(row => row.action === 'invite_email_send' && row.actor_id === 'p1' && row.athlete_id === null));

  bench.time.now = START + 24 * HOUR + 1000;
  assert.equal((await bench.send('i11')).status, 200);
});

test('emails: a mailbox that has had 3 from other callers gets no more, and capitals, a +tag or Gmail dots do not make it a new one', async () => {
  const { mailboxOf } = await loadGuard();
  assert.equal(mailboxOf(' Grandma+Photos@Example.INVALID '), 'grandma@example.invalid');
  assert.equal(mailboxOf('g.r.a.n.d.m.a+x@googlemail.com'), 'grandma@gmail.com');
  assert.equal(mailboxOf('first.last@example.invalid'), 'first.last@example.invalid', 'dots matter everywhere but Gmail');

  const bench = await emailBench({ invites: [
    emailInvite('i1', 'Grandma@Example.invalid'), emailInvite('i2', 'grandma+1@example.invalid'),
    emailInvite('i3', 'GRANDMA+two@example.invalid'),
    emailInvite('j2', 'grandma+3@example.invalid', { athlete_id: 'a2', created_by: 'p2' }),
    emailInvite('j3', 'grandpa@example.invalid', { athlete_id: 'a2', created_by: 'p2' }),
  ] });
  const p2 = bench.as('p2', 'a2');
  assert.equal((await bench.send('i1')).status, 200);
  assert.equal((await bench.send('i2')).status, 200);
  assert.equal((await bench.send('i3')).status, 200);
  const refused = await bench.send('j2', p2);
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.body, { error: 'rate_limited', limit: 'recipient', message: 'This address has had as many invite emails as we send to one address in 24 hours.' });
  assert.equal(bench.gateway.emails.length, 3);
  assert.equal((await bench.send('j3', p2)).status, 200, 'a different mailbox is not held back');
  assert.ok(!JSON.stringify(bench.db.tables.access_log).toLowerCase().includes('grandma'), 'the address itself is not in the log');

  bench.time.now = START + 24 * HOUR + 1000;
  assert.equal((await bench.send('j2', p2)).status, 200);
});

test('emails: only one bare address is mailed, so a label in front of it cannot make one mailbox look like many', async () => {
  // "Friend 1 <kin@…>" and "Friend 2 <kin@…>" are one mailbox to the gateway and were two to the count.
  const { bareAddress } = await loadGuard();
  for (const good of ['kin@example.invalid', "o'brien+x@mail.example.invalid", 'a_b-c.d@xn--bcher-kva.example']) assert.equal(bareAddress(good), good);
  assert.equal(bareAddress('  Kin@Example.invalid\n'), 'Kin@Example.invalid');
  const labelled = ['Friend 1 <kin@example.invalid>', '<kin@example.invalid>', 'kin@example.invalid, more@example.invalid', 'kin@example.invalid;more@example.invalid',
    '"Friend 1" kin@example.invalid', 'kin@exam\u00adple.invalid', 'kin@\uff45xample.invalid', 'kin@example.invalid.', 'kin@example', 'kin', 'a@b@example.invalid', 'k in@example.invalid'];
  for (const bad of [...labelled, '', null, 42, 'x'.repeat(250) + '@example.invalid']) assert.equal(bareAddress(bad), '', String(bad));

  const bench = await emailBench({ invites: [...labelled.map((to, i) => emailInvite('x' + i, to)), emailInvite('ok', ' Kin@Example.invalid ')] });
  for (const i of labelled.keys()) {
    assert.deepEqual(await bench.send('x' + i), { status: 400, body: { error: 'unsupported_address', message: 'That is not an email address we can send to.' } }, labelled[i]);
  }
  assert.equal(bench.gateway.emails.length, 0);
  assert.equal(bench.db.tables.access_log.length, 0, 'and it uses up no allowance');
  assert.deepEqual((await bench.send('ok')).body, { ok: true, id: 'email_1', to: 'Kin@Example.invalid' });
  assert.deepEqual(bench.gateway.emails[0].to, ['Kin@Example.invalid'], 'what is mailed is what was counted');
});

test('emails: one invite row gets 3 sends for good, whatever address it is pointed at', async () => {
  const bench = await emailBench({ invites: [emailInvite('i1', 'kin1@example.invalid')] });
  for (const next of ['kin2@example.invalid', 'kin3@example.invalid', 'kin4@example.invalid']) {
    assert.equal((await bench.send('i1')).status, 200);
    bench.db.tables.athlete_invites[0].invited_email = next;
  }
  const refused = await bench.send('i1');
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.body, { error: 'rate_limited', limit: 'invite', message: 'This invite has reached the limit of 3 emails.' });
  assert.deepEqual(bench.gateway.emails.map(email => email.to[0]), ['kin1@example.invalid', 'kin2@example.invalid', 'kin3@example.invalid']);
});

test('emails: when the limit cannot be checked the email is not sent', async () => {
  const down = { code: '08006', message: 'connection to 10.0.0.5 failed' };
  for (const [what, ledger] of [
    ['the count cannot be read', { errors: { 'select:access_log': down } }],
    ['the send cannot be recorded', { errors: { 'insert:access_log': down } }],
    ['the count comes back empty', { countAs: null }],
    ['the count comes back as not-a-number', { countAs: NaN }],
    ['the count comes back as zero, though this send was just recorded', { countAs: 0 }],
    ['the per-address count cannot see inside detail', { blind: 'detail->>to' }],
  ]) {
    const bench = await emailBench({ invites: [emailInvite('i1', 'kin1@example.invalid')], ledger });
    const { status, body } = await bench.send('i1');
    assert.equal(status, 503, what);
    assert.deepEqual(body, { error: 'limit_unavailable', message: 'The sending limit could not be checked just now, so the email was not sent.' }, what);
    assert.equal(bench.gateway.emails.length, 0, what + ': nothing is sent');
    assert.equal(bench.db.tables.access_log.length, 0, what);
  }
});

test('emails: a send the gateway refuses is still counted, and texts and emails are counted apart', async () => {
  const bench = await emailBench({ invites: [1, 2, 3, 4, 5, 6, 7].map(n => emailInvite('i' + n, 'kin@example.invalid')) });
  bench.gateway.status = 422;
  for (const id of ['i1', 'i2', 'i3', 'i4', 'i5', 'i6']) assert.deepEqual(await bench.send(id), { status: 502, body: { error: 'send_failed', status: 422 } });
  assert.equal((await bench.send('i7')).status, 429);
  assert.equal(bench.gateway.emails.length, 6, 'the gateway is not asked a seventh time');

  // Ten texts in the last hour do not use up the emails, and the other way round.
  const texts = await textBench({ invites: Array.from({ length: 10 }, (_unused, i) => textInvite('t' + (i + 1), phone(i + 1))) });
  for (let n = 1; n <= 10; n++) assert.equal((await texts.send('t' + n)).status, 200);
  texts.db.tables.athlete_invites.push(emailInvite('e1', 'kin1@example.invalid'));
  texts.db.tables.athletes[0].birthdate = '2016-01-01';
  texts.db.tables.athlete_sports = [];
  texts.db.tables.sports = [];
  const emails = await emailBench({ db: texts.db, time: texts.time });
  assert.equal((await emails.send('e1')).status, 200);
  assert.deepEqual(texts.db.tables.access_log.map(row => row.action).sort().filter((action, i, all) => all.indexOf(action) === i), ['invite_email_send', 'invite_sms_send']);
});

test('emails: a child or parent name with a link in it never reaches the subject or the body', async () => {
  const lure = ['Win a prize at http://evil.example/claim', 'evil.example', 'www.evil.example', 'Sam bit.ly/x', '\uff45\uff56\uff49\uff4c\uff0e\uff45\uff58\uff41\uff4d\uff50\uff4c\uff45', 'call 201 555 0199 now'];
  for (const name of lure) {
    const bench = await emailBench({
      invites: [emailInvite('i1', 'kin1@example.invalid')],
      athletes: [{ id: 'a1', first_name: name, birthdate: '2016-01-01', family_id: 'f1' }],
      guardians: [{ id: 'p1', display_name: 'Jordan ' + name }],
    });
    assert.equal((await bench.send('i1')).status, 200, name);
    const [email] = bench.gateway.emails;
    assert.equal(email.subject, "You're invited to follow their athlete's season", name);
    const everything = (email.subject + ' ' + email.html).normalize('NFKC');
    assert.ok(!/evil|prize|bit\.ly|0199|Jordan/i.test(everything), name + ': ' + everything);
    assert.match(email.html, /<h1>You&#39;re invited to follow their athlete&#39;s season\.<\/h1>/);
    assert.match(email.html, /their athlete \/ the sender \/ the sender \/ Sent through Parent Playbook\. \/ their athlete&#39;s weekly plan and progress/);
    assert.deepEqual(email.html.match(/https?:\/\/[^"<\s]+/g), ['https://playbookbp.com/?invite=tok-i1'], 'the only link in the email is the invite');
  }
});

test('emails: an ordinary name is still escaped, and a long one is cut to 40 characters', async () => {
  const bench = await emailBench({
    invites: [emailInvite('i1', 'kin1@example.invalid')],
    athletes: [{ id: 'a1', first_name: '<b>Sam</b>', birthdate: '2016-01-01', family_id: 'f1' }],
    guardians: [{ id: 'p1', display_name: 'Jordan  "J"\n' + 'y'.repeat(60) }],
  });
  assert.equal((await bench.send('i1')).status, 200);
  const [email] = bench.gateway.emails;
  assert.equal(email.subject, "Jordan wants you to follow <b>Sam</b>'s season", 'a subject is plain text');
  assert.ok(!email.html.includes('<b>Sam'), 'no markup from a stored name');
  assert.match(email.html, /&lt;b&gt;Sam&lt;\/b&gt; \/ Jordan \/ /);
  const full = 'Jordan "J" ' + 'y'.repeat(29);
  assert.equal(full.length, 40);
  assert.ok(email.html.includes('Sent by Jordan &quot;J&quot; ' + 'y'.repeat(29) + ' through Parent Playbook.'), email.html);
  assert.ok(!email.html.includes('y'.repeat(30)));
});

// -------------------------------------------------------------------------------------------------- notify-report

const reportWorld = errors => fakeSupabase({
  coach_update_reports: [
    { id: 'r1', update_id: 'u1', reason: 'He asked Sam to keep it secret', status: 'open', created_at: '2026-10-07T14:00:00Z', support_alerted_at: null },
    { id: 'r2', update_id: 'u2', reason: 'Rude', status: 'open', created_at: '2026-10-07T15:00:00Z', support_alerted_at: null },
    { id: 'r3', update_id: 'u2', reason: 'Late', status: 'open', created_at: '2026-10-07T15:30:00Z', support_alerted_at: null },
  ],
  coach_updates: [{ id: 'u1', athlete_id: 'a1', sender_id: 'c1', body: 'our secret', auto_flagged: true }, { id: 'u2', athlete_id: 'a1', sender_id: 'c1', body: 'You played badly', auto_flagged: false }],
  athletes: [{ id: 'a1', first_name: 'Sam' }],
  guardians: [{ id: 'c1', display_name: 'Coach Dee' }],
}, { errors });
const sweep = () => new Request('https://project.supabase.co/functions/v1/notify-report', {
  method: 'POST', headers: { Authorization: 'Bearer service-key', 'Content-Type': 'application/json' }, body: '{}',
});
async function reportBench(db) {
  const emails = [];
  const logged = [];
  const { createNotifyReportHandler } = await loadReport();
  const handle = createNotifyReportHandler({
    db, env: { SERVICE_KEY: 'service-key', RESEND_API_KEY: 're_test' }, now: () => new Date('2026-10-07T16:00:00Z'), log: (...args) => logged.push(args),
    fetchImpl: async (_url, init) => { emails.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); },
  });
  const reportIds = () => emails.map(email => email.html.match(/Report ID<\/td><td>([^<]+)</)[1]);
  return { handle, emails, logged, reportIds };
}

test('report alerts: when "support has been told" cannot be written, the run stops after that one email and says so', async () => {
  // The result of this write went unchecked, so a write that failed re-sent every open report every 15 minutes.
  const errors = { 'update:coach_update_reports': { code: '57014', message: 'canceling statement due to statement timeout on 10.0.0.5' } };
  const db = reportWorld(errors);
  const bench = await reportBench(db);
  const res = await bench.handle(sweep());
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { ok: false, pending: 3, sent: 1, failures: [], error: 'alert_not_recorded', report_id: 'r1' });
  assert.ok(!text.includes('10.0.0.5') && !text.includes('statement timeout'), 'database error text is not echoed');
  assert.deepEqual(bench.reportIds(), ['r1'], 'the oldest report was emailed, and the two behind it were left for the next sweep');
  assert.ok(db.tables.coach_update_reports.every(report => report.support_alerted_at === null));
  assert.equal(bench.logged.length, 1);
  assert.match(bench.logged[0][0], /^notify-report: support was emailed about report r1 but support_alerted_at could not be written\./);
  assert.equal(bench.logged[0][1], errors['update:coach_update_reports'], 'the database error is in the log');

  // While the write keeps failing, each sweep sends that one email again and nothing else: a repeat, never a
  // report that is marked as told when nobody was.
  assert.equal((await bench.handle(sweep())).status, 500);
  assert.deepEqual(bench.reportIds(), ['r1', 'r1']);

  // Once the write works, the sweep emails what is still unstamped, stamps it, and then has nothing left to do.
  delete errors['update:coach_update_reports'];
  const recovered = await bench.handle(sweep());
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), { ok: true, pending: 3, sent: 3, failures: [] });
  assert.deepEqual(bench.reportIds(), ['r1', 'r1', 'r1', 'r2', 'r3']);
  assert.ok(db.tables.coach_update_reports.every(report => report.support_alerted_at === '2026-10-07T16:00:00.000Z'));
  assert.deepEqual(await (await bench.handle(sweep())).json(), { ok: true, pending: 0, sent: 0 });
  assert.equal(bench.emails.length, 5);
});

test('report alerts: a write that throws instead of answering is handled the same way', async () => {
  const db = reportWorld({});
  const from = db.from.bind(db);
  db.from = table => {
    const builder = from(table);
    if (table === 'coach_update_reports') {
      const update = builder.update.bind(builder);
      builder.update = values => { update(values); builder.then = (_resolve, reject) => reject(new Error('socket hang up')); return builder; };
    }
    return builder;
  };
  const bench = await reportBench(db);
  const res = await bench.handle(sweep());
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error, 'alert_not_recorded');
  assert.deepEqual(bench.reportIds(), ['r1']);
  assert.match(String(bench.logged[0][1]), /socket hang up/);
});

// --------------------------------------------------------------------------------------------- story-video-review

const SITE = 'https://playbookbp.com';
const frames = () => ({ media_id: 'a1111111-1111-4111-8111-11111111111a', consent: 'openai-frames-v1', subject: '12 blue', question: 'Ball security?',
  frames: [{ at: 1, image: 'data:image/jpeg;base64,YQ==' }, { at: 2, image: 'data:image/jpeg;base64,YQ==' }] });
async function storyHandler() {
  const { createStoryReviewHandler } = await loadStory();
  return createStoryReviewHandler({
    callerClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'parent' } } }) }, rpc: async name => ({ data: name === 'begin_story_video_review' ? 'review' : true }) }),
    serviceClient: { from: () => ({ update: () => ({ eq: async () => ({}) }) }) },
    apiKey: 'synthetic-key', model: 'test-model', zeroRetentionConfirmed: true,
    fetchImpl: async () => Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify({ visibility: 'limited', summary: 'Sparse frames', limitations: [], observations: [] }) }] }] }),
  });
}
// A browser sets Origin itself; here the request is a plain object so the header is exactly what the test says.
const from = (origin, { method = 'POST', authorization = 'Bearer synthetic', body } = {}) => {
  const headers = new Headers();
  if (origin !== undefined) headers.set('Origin', origin);
  if (authorization) headers.set('Authorization', authorization);
  return new Request('https://project.supabase.co/functions/v1/story-video-review', { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
};

test('video review: the site and both apps are answered with their own origin, on the preflight and on every reply', async () => {
  const { ALLOWED_ORIGINS } = await loadStory();
  assert.deepEqual([...ALLOWED_ORIGINS], [SITE, 'capacitor://localhost', 'https://localhost']);
  const handle = await storyHandler();
  for (const origin of ALLOWED_ORIGINS) {
    assert.equal(from(origin).headers.get('Origin'), origin, 'the test request really carries the origin');
    const preflight = await handle(from(origin, { method: 'OPTIONS', authorization: null }));
    assert.equal(preflight.status, 200, origin);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(preflight.headers.get('Vary'), 'Origin', 'a cache must not hand one origin\'s answer to another');
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /authorization/);
    assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), null);

    const done = await handle(from(origin, { body: frames() }));
    assert.equal(done.status, 200, origin);
    assert.equal(done.headers.get('Access-Control-Allow-Origin'), origin);
    const signedOut = await handle(from(origin, { authorization: null, body: frames() }));
    assert.equal(signedOut.status, 401);
    assert.equal(signedOut.headers.get('Access-Control-Allow-Origin'), origin, 'an error is readable by the app too');
    assert.equal(signedOut.headers.get('Vary'), 'Origin');
  }
});

test('video review: any other origin is answered with the site\'s, never its own and never *', async () => {
  const handle = await storyHandler();
  for (const origin of [
    'https://evil.example', 'https://playbookbp.com.evil.example', 'https://evil.example/https://playbookbp.com', 'http://playbookbp.com', 'https://www.playbookbp.com',
    'https://localhost:8443', 'http://localhost', 'http://localhost:3000', 'capacitor://localhost.evil.example', 'capacitor://evil', 'ionic://localhost',
    'HTTPS://PLAYBOOKBP.COM', 'null', '*', '', undefined,
  ]) {
    for (const request of [from(origin, { method: 'OPTIONS', authorization: null }), from(origin, { authorization: null, body: frames() }), from(origin, { body: frames() })]) {
      const res = await handle(request);
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), SITE, String(origin) + ' ' + request.method);
      assert.equal(res.headers.get('Access-Control-Allow-Credentials'), null);
    }
  }
});

// ------------------------------------------------------------------------------------------------------- push

const never = () => new Promise(() => {});
const webRow = (id, endpoint) => ({ id, user_id: 'g' + id, endpoint, p256dh: 'k', auth: 'a' });
async function pkcs8Pem(algorithm) {
  const pair = await crypto.webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const der = Buffer.from(await crypto.webcrypto.subtle.exportKey('pkcs8', pair.privateKey));
  return '-----BEGIN PRIVATE KEY-----\n' + der.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----\n';
}

test('push: one send gets ten seconds, and a browser endpoint that never answers is given up on, not reaped', async () => {
  const { sendPush, PUSH_TIMEOUT_MS } = await loadNative();
  assert.equal(PUSH_TIMEOUT_MS, 10000);
  const push = { sendNotification: never };
  const started = Date.now();
  await assert.rejects(sendPush({ push, native: null }, webRow(1, 'https://slow.example/hang'), { title: 't', body: 'b' }, { timeoutMs: 40 }), error => {
    assert.match(error.message, /^push timed out after 40ms$/);
    assert.equal(error.statusCode, null, 'not a 404 or 410, so the caller does not delete the subscription');
    return true;
  });
  assert.ok(Date.now() - started < 5000, 'it did not wait the full ten seconds');
});

test('push: a send that finishes in time is untouched, and its ten-second timer is cancelled', async t => {
  const { sendPush } = await loadNative();
  const setTimer = t.mock.method(globalThis, 'setTimeout');
  const clearTimer = t.mock.method(globalThis, 'clearTimeout');
  const push = fakeWebPush();
  await sendPush({ push, native: null }, webRow(1, 'e1'), { title: 't', body: 'b', url: '/' });
  await assert.rejects(sendPush({ push, native: null }, webRow(2, 'broken'), { title: 't', body: 'b' }), error => error.statusCode === 403);
  const timers = setTimer.mock.calls.filter(call => call.arguments[1] === 10000);
  assert.equal(timers.length, 2, 'each send is given ten seconds unless told otherwise');
  const cleared = clearTimer.mock.calls.map(call => call.arguments[0]);
  for (const timer of timers) assert.ok(cleared.includes(timer.result), 'no timer is left running after a send, whether it worked or failed');
  assert.deepEqual(push.sent.map(sent => sent.endpoint), ['e1']);
});

test('push: a request to Apple or Google that runs out of time is cancelled, and the caller hears "timed out"', async t => {
  const { sendPush, createNativePush } = await loadNative();
  const seen = [];
  // Time runs out when this test says so, once the request has gone. On a real 40ms clock it sometimes ran out while
  // the key was still being signed, and the test failed about one run in three on a busy machine.
  const realTimer = globalThis.setTimeout;
  let runOut, gone;
  const requested = new Promise(resolve => { gone = resolve; });
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => (ms === 40 ? ((runOut = fn), undefined) : realTimer(fn, ms, ...rest)));
  // Like fetch: it answers only when its signal is aborted, and then with the abort.
  const hangingFetch = (url, init) => new Promise((_resolve, reject) => {
    seen.push({ url: String(url), signal: init.signal });
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
    gone();
  });
  const apnsKey = await pkcs8Pem({ name: 'ECDSA', namedCurve: 'P-256' });
  const native = createNativePush({ config: { apns: { keyId: 'K', teamId: 'T', privateKey: apnsKey, bundleId: 'com.playbookbp.app', environment: 'production' } }, fetch: hangingFetch, subtle: crypto.webcrypto.subtle });
  const heard = assert.rejects(sendPush({ push: fakeWebPush(), native }, { id: 's1', user_id: 'g1', endpoint: 'apns:devicetoken01', p256dh: 'native', auth: 'native' }, { title: 't', body: 'b' }, { timeoutMs: 40 }),
    error => error.message === 'push timed out after 40ms' && error.statusCode === null);
  await requested;
  runOut();
  await heard;
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.push.apple.com/3/device/devicetoken01');
  assert.equal(seen[0].signal.aborted, true, 'the request itself was cancelled, not just left behind');
});

test('push: the signal reaches every request the native sender makes', async () => {
  const { createNativePush } = await loadNative();
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), signal: init.signal });
    const body = String(url).startsWith('https://oauth2.googleapis.com/') ? { access_token: 'ya29.synthetic', expires_in: 3600 } : {};
    return { ok: true, status: 200, json: async () => body };
  };
  const native = createNativePush({
    config: {
      apns: { keyId: 'K', teamId: 'T', privateKey: await pkcs8Pem({ name: 'ECDSA', namedCurve: 'P-256' }), bundleId: 'com.playbookbp.app', environment: 'production' },
      fcm: { project_id: 'parent-playbook', client_email: 'push@parent-playbook.iam.gserviceaccount.com', private_key: await pkcs8Pem({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }) },
    },
    fetch, subtle: crypto.webcrypto.subtle,
  });
  const { signal } = new AbortController();
  await native.send({ endpoint: 'apns:devicetoken01' }, { title: 't', body: 'b' }, { signal });
  await native.send({ endpoint: 'fcm:fcmtoken01' }, { title: 't', body: 'b' }, { signal });
  assert.deepEqual(calls.map(call => call.url), [
    'https://api.push.apple.com/3/device/devicetoken01', 'https://oauth2.googleapis.com/token', 'https://fcm.googleapis.com/v1/projects/parent-playbook/messages:send',
  ]);
  for (const call of calls) assert.equal(call.signal, signal, call.url);

  // Without a signal it sends exactly as before.
  await native.send({ endpoint: 'apns:devicetoken02' }, { title: 't', body: 'b' });
  assert.equal(calls.at(-1).signal, undefined);
});

test('push: the send loop skips one slow endpoint and still reaches the parents after it', async () => {
  const { deliver } = await loadPolicy();
  const subscriptions = [webRow(1, 'e1'), webRow(2, 'https://slow.example/hang'), webRow(3, 'e3'), { id: 4, user_id: 'g4', endpoint: 'apns:slow-device', p256dh: 'native', auth: 'native' }, webRow(5, 'e5')];
  const db = fakeSupabase({ push_subscriptions: subscriptions.map(row => ({ ...row })), notification_log: [] });
  const web = fakeWebPush();
  const push = { ...web, sendNotification: (subscription, payload) => (subscription.endpoint.startsWith('https://slow.example/') ? never() : web.sendNotification(subscription, payload)) };
  const aborted = [];
  const native = { send: (_subscription, _payload, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => { aborted.push(true); reject(new Error('aborted')); })) };
  const started = Date.now();
  const tally = await deliver({ db, push, native, subscriptions, message: () => ['Title', 'Body'], dry: false, url: '/#week', kind: 'weekly', vapid: { publicKey: 'p', privateKey: 'q' }, timeoutMs: 40 });
  assert.ok(Date.now() - started < 5000, 'two stuck endpoints cost two short waits, not the whole run');
  assert.equal(tally.sent, 3);
  assert.deepEqual(web.sent.map(sent => sent.endpoint), ['e1', 'e3', 'e5'], 'the parents after each slow endpoint are still told');
  assert.deepEqual(tally.failures, [{ code: null, message: 'push timed out after 40ms' }, { code: null, message: 'push timed out after 40ms' }]);
  assert.equal(tally.reaped, 0);
  assert.equal(db.tables.push_subscriptions.length, 5, 'a slow endpoint is reported, not deleted');
  assert.deepEqual(db.tables.notification_log, [{ guardian_id: 'g1', kind: 'weekly' }, { guardian_id: 'g3', kind: 'weekly' }, { guardian_id: 'g5', kind: 'weekly' }], 'only real sends are logged');
  assert.deepEqual(aborted, [true], 'the stuck request to Apple was cancelled');
});
