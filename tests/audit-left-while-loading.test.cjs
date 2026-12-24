// What somebody left while it was still working must not come back by itself.
//
// Found on 2026-12-23. With a slow signal a page takes seconds to load, and people go Back. The page they had left then
// drew itself over the one they had gone to, or its failed read put the whole app behind a "We can't reach Parent
// Playbook" screen. A sheet closed while it was checking opened the next one by itself, which for a scan is the camera.
// A save that finished after its form was left opened the list again, or had failed and said nothing.
//
// These run the whole site (tests/support/stand-in-site.cjs). The database answers when the test lets it.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const { signedIn, open, shown, office, gate, rows } = require('./support/stand-in-site.cjs');

const test = (name, fn) => nodeTest(name, { timeout: 300000 }, fn);

const extra = s => s.over()[s.place()];
const along = async (s, controls) => { for (const control of controls) await s.tap(control); };

// The pages opened from Account that have to load, and the name each one has.
const PAGES = {
  '#myOrg': 'Organization', '#adminQueue': 'Trainer review', '#adminDrills': 'Drill library', '#browseCamps': 'Camps & programs',
  '#adminCamps': 'Camps & programs review', '#adminTeamConnectSafety': 'Team Connect safety',
};

// =====================================================================================================================
//  Pages
// =====================================================================================================================

test('a page left while it loads stays closed, whether its read then works or fails', async () => {
  const ROSTER = ['#myOrg', '[data-t]'];
  const ways = [...Object.keys(PAGES).map(control => [control]), ROSTER, [...ROSTER, '#orgPractice'], [...ROSTER, '#orgBodyInsights'],
    [...ROSTER, '#orgBodyInsights', '[data-oi-athlete]'], ['#adminQueue', '[data-id]']];
  for (const way of ways) for (const works of [true, false]) {
    const s = await signedIn('account'), name = way.join(' ') + (works ? '' : ', failing');
    await along(s, way.slice(0, -1));
    const answer = await s.unanswered(() => s.tap(way.at(-1)));
    assert.match(s.says(), /Loading|Finding|Reloading/, name + ': still loading');
    // From a page that is loading, Back goes to the section it was opened from.
    await s.back();
    const account = shown(s);
    assert.ok(s.$('#acctBack'), name);
    await answer(works);
    assert.equal(shown(s), account, name + ': nothing is drawn over Account');
    assert.deepEqual([s.hash(), extra(s), s.toasts], ['#account', 0, []], name);
  }

  for (const works of [true, false]) {
    const s = await signedIn('profile');
    const answer = await s.unanswered(() => { s.ctx.openEditAthlete(); });
    await s.back();
    const profile = shown(s);
    await answer(works);
    assert.deepEqual([shown(s) === profile, s.hash(), s.$('#edSave'), s.toasts], [true, '#profile', null, []], 'the athlete\'s details');
  }
});

test('a trainer who has gone in the meantime brings the queue back only for somebody who waited', async () => {
  const opening = async () => {
    let gone = false;
    const s = await signedIn('account', call => (gone && call.table === 'trainer_profiles' && call.one ? rows(null) : office(call)));
    await s.tap('#adminQueue');
    gone = true;
    return { s, answer: await s.unanswered(() => s.tap('[data-id]')) };
  };
  const left = await opening();
  await left.s.back();
  const page = shown(left.s);
  await left.answer();
  assert.deepEqual([shown(left.s) === page, left.s.toasts], [true, []]);
  const waited = await opening();
  await waited.answer();
  assert.deepEqual([!!waited.s.$('[data-id]'), waited.s.toasts], [true, ['Not found']]);
});

test('nor does one whose documents were still being fetched', async () => {
  const s = await signedIn('account', call => (call.table === 'trainer_credentials' ? rows([{ id: 'paper-1', trainer_id: 'trainer-1', title: 'First aid', doc_path: 'trainer-1/first-aid.pdf' }]) : office(call)));
  const link = gate(), asked = [];
  s.run('sb').storage.from = () => ({ createSignedUrl: async path => { asked.push(path); await link.waiting; return { data: { signedUrl: 'https://x.test/file' }, error: null }; } });
  await along(s, ['#adminQueue', '[data-id]']);
  assert.deepEqual(asked, ['trainer-1/first-aid.pdf']);
  await s.back();
  const page = shown(s);
  link.open(); await s.rest();
  assert.equal(shown(s), page);
});

test('a page that cannot load says which one it is, and both its buttons work', async () => {
  const pages = [...Object.entries(PAGES).map(([control, title]) => ({ title, from: 'account', go: s => s.tap(control) })),
    { title: 'Edit Sam', from: 'profile', go: s => { s.ctx.openEditAthlete(); } }];
  for (const { title, from, go } of pages) {
    const s = await signedIn(from);
    const fail = async action => { const answer = await s.unanswered(action); await answer(false); };
    const failed = () => { assert.equal(s.$('#root h1').textContent, title); assert.match(s.says(), /Couldn't load\. Check your connection and retry\./, title); assert.equal(extra(s), 1, title); };
    const [done, retry] = title === 'Organization' ? ['#orgErrDone', '#orgErrRetry'] : ['#adminDone', '#adminRetry'];
    await fail(() => go(s)); failed();
    await fail(() => s.tap(retry)); failed();
    await s.tap(retry);
    assert.doesNotMatch(s.says(), /Couldn't load/, title + ' opens');
    assert.equal(extra(s), 1, title);
    await s.back();
    await fail(() => go(s));
    await s.tap(done);
    assert.deepEqual([s.hash(), extra(s), s.state.shownTab], ['#' + from, 0, from], title);
  }
});

// =====================================================================================================================
//  Saves
// =====================================================================================================================

const trainer = act => ({ way: ['#adminQueue', '[data-id]'], save: s => { act(s.ctx); } });
const SAVES = {
  'a drill': { way: ['#adminDrills', '#adNew'], fill: { '#dTitle': 'High and tight', '#dWhy': 'Keeps hold of it.', '#dHow': 'Five each side' }, save: '#dSave',
    done: ['Drill created'], failed: ['That drill was not saved. Open the library and try again.'] },
  'a deleted drill': { way: ['#adminDrills'], save: s => { s.ctx.confirm = () => true; s.ctx.adminDeleteDrill('drill-1'); },
    done: ['Drill deleted'], failed: ["No answer: We can't reach Parent Playbook. Check your connection, or try again in a minute."] },
  'a new roster': { way: ['#myOrg', '#orgNew'], fill: { '#ocName': 'Riverside Hawks', '#ocSport': 'football' }, save: '#ocGo',
    done: ['Roster created 🎉'], failed: ['That roster was not created. Check your connection and try again.'] },
  'a camp': { way: ['#adminCamps'], save: '#cApprcamp1', done: ['Approved'], failed: ['Could not update that'] },
  'a cleared flag': { way: ['#adminTeamConnectSafety'], save: '[data-clearflag]', done: [], failed: ['Could not update that'] },
  'a reviewed report': { way: ['#adminTeamConnectSafety'], save: '[data-reviewed]', done: [], failed: ['Could not update that'] },
  'a dismissed report': { way: ['#adminTeamConnectSafety'], save: '[data-dismiss]', done: [], failed: ['Could not update that'] },
  'a screening check': { ...trainer(ctx => ctx.adminSetVerification('trainer-1', 'identity', 'failed')), done: [] },
  'an approved trainer': { ...trainer(ctx => ctx.adminApprove('trainer-1')), done: ['Trainer approved ✅'] },
  'a reinstated trainer': { ...trainer(ctx => ctx.adminReinstate('trainer-1')), done: ['Reinstated'], failed: ['Could not reinstate'] },
  'a request to the trainer': { way: ['#adminQueue', '[data-id]', '#needinfo'], fill: { '#anote': 'Which certificate?' }, save: '#ok', done: ['Saved'], failed: ['Could not update'] },
};

test('a save that finishes after its form was left says so, and opens nothing', async () => {
  for (const [name, { way, fill = {}, save, done, failed }] of Object.entries(SAVES)) for (const works of failed ? [true, false] : [true]) {
    const s = await signedIn('account'), label = name + (works ? '' : ', failing');
    await along(s, way);
    for (const [field, text] of Object.entries(fill)) s.type(field, text);
    const answer = await s.unanswered(() => (typeof save === 'string' ? s.tap(save) : save(s)));
    // Back to Account, past a sheet and the page before if there are any.
    while (!s.$('#acctBack')) assert.equal(await s.back(), true, label);
    const account = shown(s);
    await answer(works);
    assert.deepEqual(s.toasts, works ? done : failed, label);
    assert.deepEqual([shown(s) === account, s.hash(), open(s)], [true, '#account', 0], label);
  }
});

test('and for somebody who waited, the page is drawn again', async () => {
  const after = { 'a drill': '#adNew', 'a deleted drill': '#adNew', 'a new roster': '#orgPractice', 'a camp': '#ccDone', 'a cleared flag': '#tcsDone', 'a reviewed report': '#tcsDone', 'a dismissed report': '#tcsDone' };
  for (const [name, { way, fill = {}, save }] of Object.entries(SAVES)) {
    const s = await signedIn('account');
    await along(s, way);
    for (const [field, text] of Object.entries(fill)) s.type(field, text);
    const before = shown(s);
    if (typeof save === 'string') await s.tap(save); else { save(s); await s.rest(); }
    assert.notEqual(shown(s), before, name);
    assert.ok(s.$(after[name] || '#needinfo'), name);
    assert.equal(open(s), 0, name);
  }
});

test('one that fails while somebody waits says why on the form, and only there', async () => {
  for (const [name, button] of [['a drill', 'Create drill'], ['a new roster', 'Create roster']]) {
    const { way, fill, save } = SAVES[name], s = await signedIn('account');
    await along(s, way);
    for (const [field, text] of Object.entries(fill)) s.type(field, text);
    const answer = await s.unanswered(() => s.tap(save)), form = shown(s);
    await answer(false);
    assert.equal(shown(s), form, name);
    const errors = s.page.body.querySelectorAll('.err').map(el => el.textContent.trim()).filter(Boolean);
    assert.deepEqual([errors.length, s.toasts, s.$(save).disabled], [1, [], false], name);
    assert.match(errors[0], /We can't reach Parent Playbook|Could not/, name);
    assert.ok(s.$(save).textContent.includes(button), name + ': ' + s.$(save).textContent);
    // What was filled in is still there, and the same button sends it.
    for (const [field, text] of Object.entries(fill)) assert.equal(s.$(field).value, text, name);
    await s.tap(save);
    assert.notEqual(shown(s), form, name);
  }
});

test('the athlete\'s details, saved after the form was left', async () => {
  const left = async works => {
    const s = await signedIn('profile');
    s.ctx.openEditAthlete(); await s.rest();
    const answer = await s.unanswered(() => s.tap('#edSave'));
    await s.back();
    s.drawn.length = 0; s.scrollY = 420;
    await answer(works);
    return s;
  };
  const saved = await left(true);
  assert.deepEqual([saved.toasts, saved.drawn, saved.hash(), saved.scrollY], [['Saved ✓'], ['profile'], '#profile', 420], 'the section shows the change and stays where it was');
  const failed = await left(false);
  assert.deepEqual([failed.toasts, failed.drawn, failed.hash()], [['Those changes were not saved. Open Edit and try again.'], [], '#profile']);
  // Somebody who has gone on to another section stays on it, at the same place. Every section carries the child's name,
  // so it is drawn again when that may have changed.
  for (const works of [true, false]) {
    const gone = await signedIn('profile');
    gone.ctx.openEditAthlete(); await gone.rest();
    const answer = await gone.unanswered(() => gone.tap('#edSave'));
    gone.ctx.renderApp('growth'); await gone.rest();
    gone.scrollY = 420; gone.drawn.length = 0;
    await answer(works);
    assert.deepEqual([gone.hash(), gone.scrollY, gone.drawn, gone.toasts.length], ['#growth', 420, works ? ['growth'] : [], 1], works ? 'saved' : 'not saved');
  }

  // And with the form still open: back to the Profile, as before.
  const s = await signedIn('profile');
  s.ctx.openEditAthlete(); await s.rest();
  s.drawn.length = 0;
  await s.tap('#edSave');
  assert.deepEqual([s.toasts, s.drawn, s.hash(), extra(s)], [['Saved ✓'], ['profile'], '#profile', 0]);
});

// =====================================================================================================================
//  Sheets
// =====================================================================================================================

test('a sheet closed while it checks does not open the next one', async () => {
  const sheets = {
    'a body scan': { go: s => { s.ctx.openBodyScan(); }, table: 'biometric_consents' },
    'a jump': { go: s => { s.ctx.openJumpScan(); }, table: 'biometric_consents' },
    'a reaction time': { go: s => { s.ctx.openReactionScan(); }, table: 'biometric_consents' },
    'a sprint': { go: s => { s.run('SPT.subject=state.active;SPT.distance=SPRINT_DISTANCES[0]'); s.ctx.sptvOpen(); }, table: 'biometric_consents' },
    'Team Connect': { go: s => { s.ctx.openTeamConnect(); } },
  };
  for (const [name, { go, table }] of Object.entries(sheets)) for (const works of [true, false]) {
    const s = await signedIn('growth');
    const answer = await s.unanswered(() => go(s), table);
    assert.equal(open(s), 1, name + ' is checking');
    await s.back();
    assert.equal(open(s), 0, name);
    await answer(works);
    assert.deepEqual([open(s), s.hash(), extra(s), s.toasts], [0, '#growth', 0, []], name + (works ? '' : ', failing'));
    // Left open, it goes on to its next step.
    const again = await s.unanswered(() => go(s), table);
    await again(works);
    assert.equal(open(s), 1, name);
    assert.doesNotMatch(s.page.body.children.at(-1).textContent, /Checking…|Loading…/, name);
  }
});

test('a camera closed while it gets ready does not open', async () => {
  const cameras = { bsPrepareEngine: 'loadPoseLandmarker', jmpPrepareEngine: 'loadVideoPoseLandmarker', spdPrepareEngine: 'loadVideoPoseLandmarker' };
  for (const [prepare, load] of Object.entries(cameras)) for (const works of [true, false]) {
    const s = await signedIn('growth'), ready = gate();
    s.ctx[load] = () => ready.waiting.then(() => { if (!works) throw new Error('No WebGL2'); });
    s.run('BS.subject=JMP.subject=SPD.subject=state.active;SPD.mode="reaction"');
    s.ctx[prepare](); await s.rest();
    assert.equal(open(s), 1, prepare);
    await s.back();
    ready.open(); await s.rest();
    assert.deepEqual([open(s), s.hash(), extra(s)], [0, '#growth', 0], prepare + (works ? '' : ', failing'));
  }
});

// The three that measure a recording. `arm` puts one in hand, with the permission given.
const MEASURES = [
  { held: 'JMP', run: 'jmpRun', measure: 'measureJumpFromVideo', arm: 'JMP.subject=state.active;JMP.consent=true;' },
  { held: 'SPD', run: 'spdRun', measure: 'measureReactionTimeFromVideo', arm: 'SPD.subject=state.active;SPD.mode="reaction";SPD.consent=true;' },
  { held: 'SPTV', run: 'sptvRun', measure: 'measureSprintFromVideo', arm: 'SPT.subject=SPTV.subject=state.active;SPT.distance=SPRINT_DISTANCES[0];SPTV.startPoint={x:.2,y:.5};SPTV.finishPoint={x:.8,y:.5};SPTV.consent=true;' },
];

test('a recording is thrown away when its measuring sheet is closed, and one made since is not', async () => {
  const release = call => (call.table === 'biometric_consents' ? rows([{ id: 'release' }]) : office(call));
  for (const { held, run, measure, arm } of MEASURES) for (const when of ['the permission is read', 'it is measured']) for (const newer of [false, true]) {
    const s = await signedIn('growth', release), name = `${held}, closed while ${when}` + (newer ? ', and recorded again' : '');
    const measured = gate();
    s.ctx.loadVideoPoseLandmarker = async () => {};
    s.ctx[measure] = () => measured.waiting.then(() => ({}));
    s.run(`${arm}${held}.videoBlob='first clip'`);
    const answer = await s.unanswered(() => { s.ctx[run](); }, 'biometric_consents');
    if (when === 'it is measured') await answer();
    assert.equal(open(s), 1, name + ': measuring');
    await s.back();
    if (newer) s.run(`${held}.videoBlob='second clip';${held}.consent=true`);
    if (when === 'the permission is read') await answer();
    measured.open(); await s.rest();
    assert.deepEqual([open(s), s.run(`${held}.videoBlob`), s.run(`${held}.consent`)], newer ? [0, 'second clip', true] : [0, null, false], name);
  }
});
