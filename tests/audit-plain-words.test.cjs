// What a person reads when something could not be done, and what is reported about it.
//
// Found on 2026-12-23. The browser's and the libraries' own words reached the page: "TypeError: Failed to fetch" after a
// save, "Edge Function returned a non-2xx status code" after an invitation, and the start of an HTML error page once.
// The reports sent to whoever looks after the site had the opposite fault: a database error arrived as "[object Object]".
//
// The first two run the whole site (tests/support/stand-in-site.cjs).
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { site, signedIn, office, rows, PAT } = require('./support/stand-in-site.cjs');
const { read, extract } = require('./support/stand-in-page.cjs');

const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);

const MACHINE = /TypeError|Failed to fetch|\[object|AuthApiError|AuthRetryable|Edge Function|non-2xx|<html|<!doctype|undefined|null/i;

test('one of a thing is said as one', async () => {
  // After the first tick of a week, the first height, the first day of eating written down: what everybody sees first.
  const opened = async (section, answers, options) => {
    const s = await signedIn('week', call => (call.op === 'select' && answers[call.table] ? answers[call.table](call) : office(call)), options);
    if (section === 'adult') { s.state.adultTrainingAllowed = true; s.state.adultSection = 'eating'; }
    s.ctx.renderApp(section); await s.rest();
    return s.$('#screen').textContent.replace(/\s+/g, ' ');
  };
  const list = (n, make) => rows(Array.from({ length: n }, (_, i) => make(i)));
  const day = i => '2026-12-' + (20 - i);
  for (const [n, session, page] of [[1, '1session done', ['1recorded metric1recording date', '1 entry through ']], [2, '2sessions done', ['1recorded metric2recording dates', '2 entries through ']]]) {
    const journey = await opened('journey', { sessions: () => list(n, i => ({ done_on: day(i), title: 'Wall passes' })),
      games: () => rows([{ id: 'g1', athlete_id: 'kid-1', sport_key: 'football', game_date: '2026-12-01' }]) }, { real: ['journey'] });
    assert.ok(journey.includes(session), journey.slice(0, 400));
    const insights = await opened('insights', { measurements: () => list(n, i => ({ id: 'm' + i, athlete_id: 'kid-1', metric_key: 'height', value: 58, unit: 'in', source: 'manual', measured_on: day(i), created_at: day(i) + 'T12:00:00Z' })) }, { real: ['insights'] });
    for (const words of page) assert.ok(insights.includes(words), words + ' in ' + insights.slice(0, 700));
    assert.equal(/recording dates/.test(insights), n === 2);
    const eating = await opened('adult', { adult_nutrition_preferences: () => rows({ protein_meals_target: n, plate_meals_target: n, avoid_allergens: [] }),
      adult_nutrition_days: () => ({ ...list(n, i => ({ id: 'd' + i, logged_on: day(i), protein_meals: 3, plate_meals: 3 })), count: n }) });
    const said = n === 1 ? ['1 meal with', '1 meal following', '1 of 1 day'] : ['2 meals with', '2 meals following', '2 of 2 days'];
    for (const words of said) assert.ok(eating.includes(words), words + ' in ' + eating.slice(0, 900));
    assert.equal(/1 of 1 days/.test(eating), false);
  }
});

test('an account that could not be made says why, without the name of the error', async () => {
  const failure = (name, message) => Object.assign(new Error(message), { name });
  for (const [error, words] of [
    [failure('AuthRetryableFetchError', "We can't reach Parent Playbook. Check your connection, or try again in a minute."), "We can't reach Parent Playbook. Check your connection, or try again in a minute."],
    [failure('AuthApiError', 'User already registered'), 'That email already has an account. Try logging in.'],
    [failure('AuthUnknownError', ''), 'Could not create your account. Try again.'],
  ]) {
    const s = await site({ auth: { signUp: async () => ({ data: { user: null, session: null }, error }) } });
    await s.tap('[data-start]');
    s.run(`Object.assign(ob, { athlete:{ first:'Riley', bd:'2015-06-01' }, sport:'football', seasonState:'in_season',
      goals:[{ key:'speed', type:'physical', label:'Get faster' }], consents:{ child_data:true, account:true }, i:5 }); obStep();`);
    s.type('#obEmail', 'riley-parent@example.test'); s.type('#obPw', 'example-password');
    await s.tap('#n');
    assert.equal(s.$('#oberr').textContent, words);
    assert.equal(s.$('#n').disabled, false, 'and it can be tried again');
  }
});

test('an invitation that could not be sent gives the sender\'s reason if there is one, and the rest goes in the report', async () => {
  const library = 'Edge Function returned a non-2xx status code', body = text => ({ message: library, context: { text: async () => text } });
  const nothing = 'no answer from the message service';
  for (const [name, reply, read, reported] of [
    ['a reason', { data: null, error: body('{"ok":false,"message":"That number cannot get texts."}') }, 'That number cannot get texts.', 'That number cannot get texts.'],
    ['a reason, with the reply itself', { data: { ok: false, message: 'Texts are off right now.' }, error: null }, 'Texts are off right now.', 'Texts are off right now.'],
    ['an error page', { data: null, error: body('<html><title>502 Bad Gateway</title></html>') }, nothing, '502 Bad Gateway'],
    ['no answer', { data: null, error: { message: 'Failed to send a request to the Edge Function', context: {} } }, nothing, 'Failed to send a request'],
    ['the request failing', new TypeError('Failed to fetch'), nothing, 'Failed to fetch'],
  ]) {
    const s = await site({ user: PAT, answer: call => (call.table === 'athlete_invites' ? rows({ id: 'invite-1', token: 'token-1' }) : call.table === 'rpc:issue_invite_code' ? rows('123456') : null) });
    const reports = [];
    s.ctx.reportError = (error, where) => { reports.push([error.message, where]); };
    s.run('sb').functions.invoke = async () => { if (reply instanceof Error) throw reply; return reply; };
    s.ctx.openInvite();
    s.type('#invPhone', '(201) 555-0134');
    await s.tap('#gen');
    const said = s.page.top().textContent.replace(/\s+/g, ' ');
    assert.equal(s.$('#inverr').textContent, `Couldn't send automatically (${read}) — copy the message below and send it yourself.`, name);
    assert.doesNotMatch(said, MACHINE, name);
    assert.match(said, /123456/, name + ': the code and the link are there to send by hand');
    assert.deepEqual(reports.map(([message, where]) => [message.startsWith('send-invite-sms failed: '), message.includes(reported), where]), [[true, true, 'invite:send']], name);
  }
});

test('a calendar that does not answer says so', async () => {
  const cause = new TypeError('Failed to fetch');
  const ctx = vm.createContext({ fetch: async () => { throw cause; }, setTimeout, Promise, JSON, GOOGLE_CALENDAR_API: 'https://calendar.example.test' });
  vm.runInContext(extract(read('js/calendar-sync.js'), 'async function calendarApi'), ctx);
  await assert.rejects(ctx.calendarApi('token', 'GET', '/calendars/x'), error => {
    assert.equal(error.message, 'Google Calendar did not answer. Check your connection and try again.');
    assert.equal(error.cause, cause, 'what happened is kept for the report');
    return true;
  });
});

test('a database error is reported by its code and what it said, and never with what was typed', () => {
  const reports = [];
  const ctx = vm.createContext({ console, URL, Error, location: { hostname: 'playbookbp.com', origin: 'https://playbookbp.com', href: 'https://playbookbp.com/' },
    Sentry: { init() {}, captureException: (error, extra) => { reports.push([error, extra]); } } });
  ctx.window = ctx;
  vm.runInContext(read('js/monitoring.js'), ctx);
  const reported = (error, where) => { ctx.reportError(error, where); return reports.pop(); };
  for (const [error, words] of [
    [{ code: '23505', message: 'duplicate key value violates unique constraint "guardians_pkey"', details: 'Key (email)=(pat@example.test) already exists.', hint: null }, '23505 duplicate key value violates unique constraint "guardians_pkey"'],
    [{ code: '22007', message: 'invalid input syntax for type date: "2015-13-01"' }, '22007 invalid input syntax for type date'],
    [{ code: '22P02', message: 'invalid input syntax for type numeric: "4 foot 9\nand a bit"' }, '22P02 invalid input syntax for type numeric'],
    [{ code: '22008', message: 'date/time field value "31 June, Sam\'s party" out of range' }, '22008 date/time field value out of range'],
    [{ code: '', message: 'No answer: something', details: '', hint: '' }, 'No answer: something'],
    [{}, 'An error with no message'],
    ['only words', 'only words'],
  ]) {
    const [sent, extra] = reported(error, 'week:save');
    assert.equal(sent.message, words);
    assert.equal(extra.tags.where, 'week:save');
  }
  const real = new Error('as it was thrown');
  assert.equal(reported(real)[0], real);

  // Being out of signal is not a fault of the site, and is not reported.
  let options;
  ctx.Sentry.init = given => { options = given; };
  ctx.sentryOnLoad();
  for (const words of ['Check your signal and try again.', "We can't reach Parent Playbook. Check your connection, or try again in a minute."]) {
    assert.ok(options.ignoreErrors.some(known => (known instanceof RegExp || typeof known.test === 'function' ? known.test(words) : words.includes(known))), words);
  }
});
