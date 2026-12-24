// Regressions from the 2026-12-23 audit in the parts every screen shares: the service worker, the error
// reporter's breadcrumbs, the response headers, the toast and field helpers in core.js, and the pages a visitor
// sees before signing in (the landing page, the standalone pages and the emails).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { extract } = require('./support/stand-in-page.cjs');

const base = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(base, f), 'utf8').replace(/\r\n/g, '\n');

// ------------------------------------------------------------------------------------ a small page to drive
// Enough of a document for core.js to run against: elements, attributes, and the handful of selector shapes
// the code under test uses. An unsupported selector throws, so a change to those selectors fails here loudly.
function matchCompound(el, s) {
  const m = /^([a-z]+)?((?:#[\w-]+|\.[\w-]+|:not\(\[[\w-]+(?:=[\w-]+)?\]\)|\[[\w-]+(?:="[^"]*")?\])*)$/i.exec(s);
  if (!m) throw new Error('mini page: selector not supported: ' + s);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  for (const part of m[2].match(/#[\w-]+|\.[\w-]+|:not\(\[[\w-]+(?:=[\w-]+)?\]\)|\[[\w-]+(?:="[^"]*")?\]/g) || []) {
    if (part[0] === '#') { if (el.id !== part.slice(1)) return false; continue; }
    if (part[0] === '.') { if (!el.classList.contains(part.slice(1))) return false; continue; }
    if (part[0] === '[') { const [name, value] = part.slice(1, -1).split('='); if (value ? el.getAttribute(name) !== value.slice(1, -1) : !el.hasAttribute(name)) return false; continue; }
    const [, attr, val] = /:not\(\[([\w-]+)(?:=([\w-]+))?\]\)/.exec(part);
    if (val === undefined ? el.hasAttribute(attr) : el.getAttribute(attr) === val) return false;
  }
  return true;
}
function matchComplex(el, s) {
  const t = s.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
  const go = (node, i) => {
    if (!node || !matchCompound(node, t[i])) return false;
    if (i === 0) return true;
    if (t[i - 1] === '>') return go(node.parentElement, i - 2);
    for (let p = node.parentElement; p; p = p.parentElement) if (go(p, i - 1)) return true;
    return false;
  };
  return go(el, t.length - 1);
}
class El {
  constructor(tag, attrs = {}, kids = []) {
    this.tagName = tag.toUpperCase(); this.nodeType = 1; this.attrs = {}; this.children = []; this.parentElement = null;
    this.style = {}; this.clicks = 0; this.text = '';
    for (const [k, v] of Object.entries(attrs)) this.attrs[k] = String(v);
    for (const k of kids) { if (typeof k === 'string') this.text += k; else this.appendChild(k); }
  }
  get id() { return this.attrs.id || ''; } set id(v) { this.attrs.id = String(v); }
  get className() { return this.attrs.class || ''; } set className(v) { this.attrs.class = String(v); }
  get htmlFor() { return this.attrs.for || ''; } set htmlFor(v) { this.attrs.for = String(v); }
  get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this.children = []; this.text = String(v); }
  set innerHTML(v) { this.children = []; this.text = ''; this.html = String(v); }
  get innerHTML() { return this.html || ''; }
  get firstElementChild() { return this.children[0] || null; }
  get classList() { return { contains: c => this.className.split(/\s+/).includes(c) }; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  appendChild(c) { c.parentElement = this; this.children.push(c); return c; }
  remove() { const p = this.parentElement; if (p) { p.children.splice(p.children.indexOf(this), 1); this.parentElement = null; } }
  click() { this.clicks++; }
  all() { const out = []; (function walk(n) { for (const c of n.children) { out.push(c); walk(c); } })(this); return out; }
  matches(sel) { return sel.split(',').some(s => matchComplex(this, s)); }
  querySelectorAll(sel) { return this.all().filter(e => e.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const el = (tag, attrs, kids) => new El(tag, attrs, kids);

function loadCore() {
  const body = el('body', {}, [el('div', { id: 'root' })]), html = el('html', {}, [body]);
  const listeners = {}, timers = [];
  const document = {
    documentElement: html, body,
    createElement: t => el(t),
    getElementById: id => html.all().find(e => e.id === id) || null,
    querySelectorAll: sel => html.querySelectorAll(sel),
    querySelector: sel => html.querySelector(sel),
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
  };
  const ctx = {
    console, URL, TextEncoder, document, listeners, timers, body,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
    supabase: { createClient: () => ({ auth: { onAuthStateChange() {} } }) },
    location: { hash: '', search: '', origin: 'https://playbookbp.com', pathname: '/', hostname: 'playbookbp.com' },
    navigator: {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {},
    MutationObserver: class { constructor(cb) { ctx.pageChanged = cb; } observe() {} },
  };
  ctx.window = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('js/core.js'), ctx, { filename: 'js/core.js' });
  return ctx;
}

// ------------------------------------------------------------------------------------------ service worker
function loadServiceWorker({ missing = [], respond, kept = {} } = {}) {
  const listeners = {}, added = [], puts = [], asked = [];
  const cache = {
    add: async a => { if (missing.includes(a)) throw new TypeError('Request failed'); added.push(a); },
    put: async (req, res) => { const url = typeof req === 'string' ? req : req.url; puts.push(url); kept[url] = res; },
    match: async req => kept[typeof req === 'string' ? req : req.url],
  };
  // What a Request is to this worker: an address and the options it was made with.
  class Req { constructor(url, init = {}) { this.url = url; this.method = 'GET'; Object.assign(this, init); } }
  const ctx = {
    console, URL, Response, Set, Promise, Request: Req,
    self: { addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting() {}, clients: { claim() {} }, location: { origin: 'https://playbookbp.com' }, registration: {} },
    caches: { open: async () => cache, keys: async () => [], delete: async () => true, match: async () => undefined },
    fetch: async req => { asked.push(req); if (!respond) throw new TypeError('offline'); return respond(req); },
  };
  vm.createContext(ctx);
  vm.runInContext(read('sw.js'), ctx, { filename: 'sw.js' });
  const assets = vm.runInContext('ASSETS', ctx);
  async function get(url, mode = 'cors') {
    let answered, handled = false;
    listeners.fetch({ request: { method: 'GET', url, mode }, respondWith: p => { handled = true; answered = p; } });
    const res = await answered;
    await new Promise(r => setImmediate(r));
    return handled ? res : PASSED_THROUGH;
  }
  return { listeners, added, puts, asked, assets, get, pinned: JSON.parse(vm.runInContext('JSON.stringify(PINNED)', ctx)) };
}
// The worker did not answer: the browser makes the request itself.
const PASSED_THROUGH = Symbol('passed through');

test('the offline list names each file once, and every one of them is a file the site serves', () => {
  const { assets } = loadServiceWorker();
  assert.equal(new Set(assets).size, assets.length, 'a repeated entry used to reject the whole list, so nothing was kept for offline');
  const docker = read('Dockerfile');
  const copied = new Set([...docker.matchAll(/^COPY\s+\S+\s+\.\/(\S+)$/gm)].map(m => m[1]));
  for (const a of assets) {
    const file = a === '/' ? 'index.html' : a.slice(1);
    const served = [file, file + '.html'].some(f => fs.existsSync(path.join(base, f)) || copied.has(f));
    assert.ok(served, a + ' is in the offline list but is not a file in the site');
  }
});

test('one file that fails to download no longer costs the whole offline copy', async () => {
  const sw = loadServiceWorker({ missing: ['/js/journey.js'] });
  let installing;
  sw.listeners.install({ waitUntil: p => { installing = p; } });
  await installing;
  assert.equal(sw.added.length, sw.assets.length - 1, 'every other file is still stored');
  assert.ok(!sw.added.includes('/js/journey.js'));
});

test('an address carrying an invite or sign-in code, or a failed response, is never kept on the phone', async () => {
  const ok = () => new Response('page', { status: 200 });
  const sw = loadServiceWorker({ respond: req => (req.url.endsWith('/gone.js') ? new Response('no', { status: 404 }) : ok()) });
  await sw.get('https://playbookbp.com/?invite=secret-token', 'navigate');
  await sw.get('https://playbookbp.com/?token_hash=abc&type=email', 'navigate');
  await sw.get('https://playbookbp.com/gone.js');
  assert.deepEqual(sw.puts, [], 'nothing with a query string, and no 404, goes into the cache');
  await sw.get('https://playbookbp.com/js/core.js');
  assert.deepEqual(sw.puts, ['https://playbookbp.com/js/core.js'], 'a plain file that loaded is kept for offline');
});

// The library tags the page loads from a CDN at an exact version, with the hash each one carries.
function pinnedTags() {
  return [...read('index.html').matchAll(/<script src="(https:\/\/cdn\.jsdelivr\.net\/[^"]+)"([^>]*)>/g)]
    .map(m => ({ url: m[1], integrity: (/ integrity="([^"]+)"/.exec(m[2]) || [])[1] }));
}

test('the library the app cannot start without is kept for offline, under the same address and hash the page asks for', async () => {
  const sw = loadServiceWorker({ respond: () => new Response('library', { status: 200 }) });
  assert.deepEqual(sw.pinned, pinnedTags(), 'sw.js and index.html must name the same file and the same hash');
  assert.equal(sw.pinned.length, 1);

  let installing;
  sw.listeners.install({ waitUntil: p => { installing = p; } });
  await installing;
  const [{ url, integrity }] = sw.pinned;
  const asked = sw.asked.find(r => r.url === url);
  assert.ok(asked, 'the install step fetches it');
  assert.equal(asked.integrity, integrity, 'and asks for the hash, so only a copy that passes the check is stored');
  assert.equal(asked.mode, 'cors');
  assert.equal(asked.credentials, 'omit');
  assert.ok(sw.puts.includes(url), 'the checked copy is kept');
});

test('with no signal the kept library is served, and a failed download of it costs nothing else', async () => {
  // Offline from the start: the install cannot fetch it, and every site file is still stored.
  const cold = loadServiceWorker();
  let installing;
  cold.listeners.install({ waitUntil: p => { installing = p; } });
  await installing;
  assert.equal(cold.added.length, cold.assets.length, 'the site files are unaffected');
  assert.deepEqual(cold.puts, [], 'nothing unchecked is stored in its place');
  const [{ url }] = cold.pinned;
  await assert.rejects(cold.get(url), /offline/, 'with no copy and no signal the request fails, as it would without the worker');

  // A copy is there: it is served without the network being asked at all.
  const warm = loadServiceWorker({ kept: { [url]: new Response('library', { status: 200 }) } });
  const res = await warm.get(url);
  assert.equal(await res.text(), 'library');
  assert.deepEqual(warm.asked, [], 'an exact version never needs fetching again');

  // No copy yet, signal available: fetched once, kept, and served from the copy after that.
  const first = loadServiceWorker({ respond: () => new Response('library', { status: 200 }) });
  await first.get(url);
  assert.deepEqual(first.puts, [url]);
  await first.get(url);
  assert.equal(first.asked.length, 1, 'the second request is answered from the copy');

  // A refused download is passed back and not kept.
  const refused = loadServiceWorker({ respond: () => new Response('no', { status: 503 }) });
  assert.equal((await refused.get(url)).status, 503);
  assert.deepEqual(refused.puts, []);
});

test('every other address on another site is left to the browser, so data and fonts are never kept', async () => {
  const sw = loadServiceWorker({ respond: () => new Response('x', { status: 200 }) });
  for (const url of [
    'https://example.supabase.co/rest/v1/athletes?select=*',
    'https://fonts.googleapis.com/css2?family=Archivo',
    'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js',
    sw.pinned[0].url + '?x=1',
  ]) assert.equal(await sw.get(url), PASSED_THROUGH, url + ' must not be answered by the worker');
  assert.deepEqual(sw.puts, []);
  assert.deepEqual(sw.asked, []);
});

// --------------------------------------------------------------------------------------- error reporting
function monitoringOptions() {
  let options;
  const ctx = { console, URL, location: { hostname: 'playbookbp.com', origin: 'https://playbookbp.com', href: 'https://playbookbp.com/' }, Sentry: { init: o => { options = o; } } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('js/monitoring.js'), ctx, { filename: 'js/monitoring.js' });
  ctx.sentryOnLoad();
  return options;
}

test('a page-to-page breadcrumb keeps the path and section and drops invite tokens and sign-in codes', () => {
  const { beforeBreadcrumb } = monitoringOptions();
  const crumb = beforeBreadcrumb({ category: 'navigation', data: {
    from: 'https://playbookbp.com/?invite=secret-token#journey',
    to: '/?token_hash=abc123&type=recovery#access_token=eyJhbGciOi.payload.sig&refresh_token=r1',
  } });
  assert.equal(crumb.data.from, '/#journey');
  assert.equal(crumb.data.to, '/');
  assert.doesNotMatch(JSON.stringify(crumb), /secret-token|abc123|eyJhbGciOi|refresh_token/);
});

// ------------------------------------------------------------------------------------- response headers
test('the site sends the headers that stop it being framed, downgraded or handed a foreign base address', () => {
  const caddy = read('Caddyfile');
  assert.match(caddy, /Strict-Transport-Security "max-age=31536000"/);
  assert.match(caddy, /X-Frame-Options "SAMEORIGIN"/);
  assert.match(caddy, /Content-Security-Policy "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'"/);
  // The app uses the camera, Bluetooth and the clipboard; none of those may be switched off here.
  const policy = /Permissions-Policy "([^"]+)"/.exec(caddy)[1];
  assert.match(policy, /geolocation=\(\)/);
  for (const used of ['camera', 'microphone', 'bluetooth', 'clipboard-write', 'clipboard-read']) {
    assert.doesNotMatch(policy, new RegExp('(^|[ ,])' + used + '=\\(\\)'), used + ' is a feature the app uses');
  }
});

test('the one library the app loads from a CDN is an exact version the browser checks before running', () => {
  const html = read('index.html');
  const tags = [...html.matchAll(/<script src="(https:\/\/cdn\.jsdelivr\.net\/[^"]+)"([^>]*)><\/script>/g)];
  assert.equal(tags.length, 1, 'one classic script comes from the CDN');
  const [, src, attrs] = tags[0];
  assert.match(src, /@supabase\/supabase-js@\d+\.\d+\.\d+\/dist\/umd\/supabase\.js$/, 'an exact version, not "@2"');
  assert.match(attrs, / integrity="sha384-[A-Za-z0-9+/]{64}"/, 'with the hash of that file');
  assert.match(attrs, / crossorigin="anonymous"/, 'which a cross-origin integrity check needs');
});

// ------------------------------------------------------------------------------------------------ core.js
test('a toast is one message, said to a screen reader through a region that was already on the page', () => {
  const ctx = loadCore();
  ctx.toast('Saved');
  ctx.toast('Game logged');
  const toasts = ctx.body.querySelectorAll('.toast');
  assert.equal(toasts.length, 1, 'a second toast replaces the first instead of stacking over it');
  assert.equal(toasts[0].textContent, 'Game logged');
  assert.equal(toasts[0].getAttribute('aria-hidden'), 'true', 'the visible copy is not read twice');
  const live = ctx.document.getElementById('ppLive');
  assert.equal(live.getAttribute('role'), 'status');
  assert.equal(ctx.body.querySelectorAll('div').filter(d => d.id === 'ppLive').length, 1, 'one region, reused');
  assert.equal(live.textContent, '', 'emptied first, so the same words twice in a row are still announced');
  ctx.timers.filter(t => t.ms < 500).forEach(t => t.fn());
  assert.equal(live.textContent, 'Game logged');
});

test('a long message stays up longer than a short one', () => {
  const ctx = loadCore();
  ctx.toast('Saved');
  const short = Math.max(...ctx.timers.map(t => t.ms));
  ctx.timers.length = 0;
  ctx.toast('We could not save that game because the connection dropped. It is kept on this phone and will be sent when you are back online.');
  const long = Math.max(...ctx.timers.map(t => t.ms));
  assert.ok(long > short, `${long}ms should be longer than ${short}ms`);
  assert.ok(long <= 7000);
});

test('Enter or Space on a chip presses it once, not twice', () => {
  const ctx = loadCore();
  const press = (target, key = 'Enter', defaultPrevented = false) => {
    const e = { key, target, defaultPrevented, preventDefault() { this.defaultPrevented = true; } };
    for (const fn of ctx.listeners.keydown) fn(e);
    return e;
  };
  const plain = el('div', { class: 'chip', role: 'button', tabindex: '0' });
  press(plain, ' ');
  assert.equal(plain.clicks, 1, 'a chip that is not a button is clicked for the keyboard user');

  const real = el('button', { class: 'chip' });
  press(real);
  assert.equal(real.clicks, 0, 'the browser already clicks a real button; a second click here switched it straight back off');

  const handled = el('div', { class: 'chip', role: 'button', tabindex: '0' });
  press(handled, 'Enter', true);
  assert.equal(handled.clicks, 0, 'a chip whose own handler dealt with the key is left alone');
});

test('a screen drawn into the page gets its error lines announced and its fields labelled', () => {
  const ctx = loadCore();
  const err = el('div', { class: 'err', id: 'lgErr' });
  const named = el('input', { type: 'text' });
  const nameLabel = el('label', {}, ['First name']);
  const chips = el('div', { class: 'chipgrid' }, [el('div', { class: 'chip' }, ['Guard'])]);
  const posLabel = el('label', {}, ['Position']);
  const twoLabel = el('label', {}, ['Score']);
  const a = el('input', { type: 'number' }), b = el('input', { type: 'number' });
  const keptErr = el('div', { class: 'err', role: 'status' });
  const icon = el('div', { class: 'gi' }, ['🗑️']);
  const screen = el('div', { class: 'screen' }, [
    err, keptErr, icon,
    el('div', { class: 'field' }, [nameLabel, named]),
    el('div', { class: 'field' }, [posLabel, chips]),
    el('div', { class: 'field' }, [twoLabel, a, b]),
  ]);
  ctx.body.appendChild(screen);
  ctx.pageChanged([{ addedNodes: [screen] }]);

  assert.equal(err.getAttribute('role'), 'alert', 'a failed save is spoken when the line fills in');
  assert.equal(keptErr.getAttribute('role'), 'status', 'a role a template chose is not overwritten');
  assert.ok(named.id, 'the lone control gets an id');
  assert.equal(nameLabel.htmlFor, named.id, 'and its label points at it');
  assert.equal(chips.getAttribute('role'), 'group');
  assert.equal(chips.getAttribute('aria-labelledby'), posLabel.id, 'a group of chips is named by the label above it');
  assert.equal(twoLabel.htmlFor, '', 'a label over two boxes is not guessed at');
  assert.match(icon.innerHTML, /^<svg /, 'and the emoji in an icon tile is swapped for the line icon');
});

test('a button that shows only a symbol is given a name, and the lists that know what it acts on say so', () => {
  const ctx = loadCore();
  const symbol = el('button', { title: 'Remove' }, ['✕']);
  const emoji = el('button', { title: 'Practice schedule' }, ['📅']);
  const named = el('button', { title: 'Remove', 'aria-label': 'Remove goal: Speed' }, ['✕']);
  const words = el('button', { title: 'More about this' }, ['Details']);
  const untitled = el('button', {}, ['✕']);
  const screen = el('div', { class: 'screen' }, [symbol, emoji, named, words, untitled]);
  ctx.body.appendChild(screen);
  ctx.pageChanged([{ addedNodes: [screen] }]);
  assert.equal(symbol.getAttribute('aria-label'), 'Remove', 'read out as "Remove", not "multiplication sign"');
  assert.equal(emoji.getAttribute('aria-label'), 'Practice schedule');
  assert.equal(named.getAttribute('aria-label'), 'Remove goal: Speed', 'a name a template chose is kept');
  assert.equal(words.hasAttribute('aria-label'), false, 'a button with words already says what it does');
  assert.equal(untitled.hasAttribute('aria-label'), false, 'nothing is invented where there is no title to use');
  // A button added on its own, after the screen was drawn, is named too.
  const late = el('button', { title: 'Mark achieved' }, ['✓']);
  screen.appendChild(late);
  ctx.pageChanged([{ addedNodes: [late] }]);
  assert.equal(late.getAttribute('aria-label'), 'Mark achieved');

  // Where a row has several of these, the name says which row. A list of four "Remove" buttons is no use by ear.
  const growth = read('js/screen-growth.js'), profile = read('js/screen-profile.js'), drills = read('js/admin-drills.js');
  assert.ok(growth.includes('aria-label="Remove goal: ${esc(g.label)}"'));
  assert.ok(growth.includes('aria-label="Mark achieved: ${esc(g.label)}"'));
  for (const label of ['Positions and level: ${esc(nm)}', 'Practice schedule: ${esc(nm)}', 'Make ${esc(nm)} the primary sport', 'Remove ${esc(nm)}'])
    assert.ok(profile.includes('aria-label="' + label + '"'), label);
  assert.ok(drills.includes('aria-label="Remove image ${i+1}"') && drills.includes('aria-label="Move image ${i+1} up"'));
  // No template in the app is left with a symbol-only button that has neither a name nor a title to make one from.
  const bare = [];
  for (const f of fs.readdirSync(path.join(base, 'js')).filter(f => f.endsWith('.js'))) {
    for (const m of read('js/' + f).matchAll(/<button\b([^>]*)>([^<a-zA-Z0-9$]{1,6})<\/button>/g))
      if (!/aria-label=|title=/.test(m[1])) bare.push(f + ': ' + m[0].slice(0, 80));
  }
  assert.deepEqual(bare, []);
});

test('the sport-coloured header keeps a dark wash, so white text holds its contrast on every sport', () => {
  const ctx = { sportColors: () => ['#F2C14E', '#F78154'] };
  vm.createContext(ctx);
  vm.runInContext(/function sportGradient\(sportKey\)\{[^\n]*\}/.exec(read('js/journey.js'))[0], ctx);
  const css = ctx.sportGradient('softball');
  assert.match(css, /^linear-gradient\(rgba\(4,18,14,\.2\d\),rgba\(4,18,14,\.2\d\)\),linear-gradient\(135deg,#F2C14E,#F78154 78%\)$/);
});

test('recording is shown in amber, never red, and form controls have a border that can be seen', () => {
  const css = read('css/app.css');
  const shutter = /\.bs-shutter\.recording\{([^}]*)\}/.exec(css)[1];
  assert.doesNotMatch(shutter, /red|#d[0-9a-f]{2}[0-4]|#e[0-9a-f]{2}[0-4]|#f[0-4]/i, 'no red anywhere, including the record button');
  assert.match(shutter, /var\(--amber/);
  assert.match(css, /--line-strong:\s*#8A867A/i, 'the 3:1 border colour for inputs');
  assert.match(css, /\.field input[^{]*\{[^}]*var\(--line-strong\)/);
});

// -------------------------------------------------------------------------------------------- landing page
test('the first paint guesses "app or marketing page" from the same list the landing script decides with', () => {
  const html = read('index.html'), landing = read('js/landing.js');
  const inline = html.split('\n').find(l => l.includes('var link=/^#('));
  assert.ok(inline, 'the pre-paint script is still in index.html');
  const decided = /function isAppLink\(\)\{[\s\S]*?\n  \}/.exec(landing)[0];
  const markers = [...decided.matchAll(/indexOf\('([^']+)'\)/g)].map(m => m[1]);
  assert.ok(markers.length >= 8, 'found the list in js/landing.js');
  for (const m of markers) assert.ok(inline.includes("indexOf('" + m + "')"), m + ' opens the app, so the first paint must not show the marketing page for it');
  const hashes = /var APP_HASHES = \[([^\]]+)\]/.exec(landing)[1].match(/#[a-z]+/g);
  const painted = /\^#\(([a-z|]+)\)\$/.exec(inline)[1].split('|');
  assert.deepEqual(painted.map(h => '#' + h).sort(), hashes.slice().sort());
});

test('the landing page shows what it says: icons in the step cards, and a practice is not labelled Rest', () => {
  const html = read('index.html');
  const tiles = [...html.matchAll(/<div class="blk" style="background:#[0-9A-F]{6}">([\s\S]*?)<\/div>/gi)];
  assert.equal(tiles.length, 6);
  for (const t of tiles) assert.match(t[1], /^<svg [^>]*aria-hidden="true"/, 'each coloured tile carries an icon, hidden from screen readers');
  for (const row of html.matchAll(/<b>Team practice<\/b>[\s\S]{0,140}?<span class="mk-t ([a-z]+)">([^<]+)<\/span>/g)) {
    assert.equal(row[1], 'team');
    assert.equal(row[2], 'Practice');
  }
  assert.doesNotMatch(html, /no cloud/i, 'scan measurements are saved to the account; only the photos stay on the phone');
  const css = read('css/landing.css');
  assert.match(css, /\.mk-t\.team\{/);
  assert.match(css, /\.lp-foot \.top\{[^}]*align-items:start[^}]*padding:0/, 'the footer does not inherit the app header layout');
  assert.match(css, /\.lp-tick:hover \.run,\.lp-tick:focus-within \.run\{animation-play-state:paused\}/);
  assert.match(read('js/landing.js'), /prefers-reduced-motion: reduce[\s\S]{0,120}behavior: calm \? 'auto' : 'smooth'/);
});

test('the footer year is the current one, not the year the page was written', () => {
  const html = read('index.html');
  assert.match(html, /© <span id="lpYear">\d{4}<\/span> Brown Pig LLC/, 'a year is still written in, for a page whose script never loads');
  const calls = [];
  const el = { textContent: '2026' };
  const src = read('js/landing.js');
  const line = /var yr = document\.getElementById\('lpYear'\);\s*if\(yr\) yr\.textContent = String\(new Date\(\)\.getFullYear\(\)\);/.exec(src);
  assert.ok(line, 'landing.js sets the year');
  vm.runInNewContext(line[0], { document: { getElementById: id => { calls.push(id); return el; } }, Date: class { getFullYear() { return 2031; } }, String });
  assert.deepEqual(calls, ['lpYear']);
  assert.equal(el.textContent, '2031');
});

test('the playbook bar marks a step as the current page only on the screen that step opens', () => {
  const src = read('js/shell.js');
  const from = src.indexOf('function playbookPath(active){');
  const to = src.indexOf('function bindPlaybookPath(){');
  assert.ok(from !== -1 && to > from, 'missing: function playbookPath');
  const ctx = {
    state: { active: { first_name: 'Sam' }, canEdit: true },
    esc: v => String(v),
    H: (strings, ...vals) => strings.reduce((out, str, i) => out + str + (i < vals.length ? vals[i] : ''), ''),
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(from, to), ctx);
  const current = active => Object.fromEntries([...ctx.playbookPath(active).matchAll(/data-flow="(\w+)" class="(\w*)"\s*(?:aria-current="(\w+)")?/g)]
    .map(m => [m[1], { on: m[2] === 'on', current: m[3] || null }]));

  assert.deepEqual(current('week').week, { on: true, current: 'page' });
  assert.deepEqual(current('account').account, { on: true, current: 'page' });
  // Profile lights Settings, and Scan lights Growth, but pressing either goes to a different screen: lit, and
  // not announced as "current page".
  assert.deepEqual(current('profile').account, { on: true, current: 'true' });
  assert.deepEqual(current('scan').growth, { on: true, current: 'true' });
  for (const active of ['week', 'growth', 'journey', 'account', 'profile', 'scan']) {
    const steps = Object.values(current(active));
    assert.equal(steps.filter(x => x.on).length, 1, active + ': one step lit');
    assert.equal(steps.filter(x => x.current).length, 1, active + ': one step marked');
  }
});

// ----------------------------------------------------------------------------------------- standalone pages
const PAGES = ['privacy', 'terms', 'datadeletion', 'organizations', 'coaches', 'youth-basketball-practice-plan'];

test('every standalone page has one main landmark, and links that can be read in dark mode', () => {
  for (const p of PAGES) {
    const html = read(p + '.html');
    assert.equal((html.match(/<main>/g) || []).length, 1, p + ' has one <main>');
    assert.equal((html.match(/<\/main>/g) || []).length, 1, p);
    assert.ok(html.indexOf('<main>') < html.indexOf('<h1') && html.indexOf('</main>') < html.lastIndexOf('<footer'), p + ': the heading is inside it and the footer outside');
    const dark = /@media \(prefers-color-scheme: dark\)\{([\s\S]*?)\n  \}/.exec(html);
    assert.ok(dark, p + ' has a dark theme');
    assert.match(dark[1], /(^|[\s,}])a(,[^{]*)?\{color:#7FD8BF\}/, p + ': the light theme green is 3.2:1 on the dark background');
  }
});

test('the pages that tell a parent how to delete name the path the app really has', () => {
  for (const p of ['privacy', 'terms', 'datadeletion']) {
    const html = read(p + '.html');
    assert.match(html, /Profile → Account &amp; settings/, p);
    assert.doesNotMatch(html, /Profile → <b>Delete my account<\/b>|Profile → Account<\/b>/, p + ' still gives a path that skips Account & settings');
  }
  const account = read('js/account.js');
  assert.match(account, /<h3[^>]*>Account &amp; settings<\/h3>/);
  assert.match(account, /<b>Delete my account<\/b>/);
  assert.match(account, /id="delAthlete"[\s\S]{0,200}<b>Delete \$\{esc\(a\.first_name\)\}'s profile<\/b>/, 'the child-profile delete is on that same screen');
  assert.match(read('js/screen-profile.js'), /id="toAccount"[\s\S]{0,160}<b>Account &amp; settings<\/b>/);
});

test('search engines are told about the deletion page, and the organizations page is described as live', () => {
  assert.match(read('sitemap.xml'), /<loc>https:\/\/playbookbp\.com\/datadeletion<\/loc>/);
  assert.match(read('llms.txt'), /\(https:\/\/playbookbp\.com\/datadeletion\)/);
  // robots.txt is how a crawler finds the sitemap. It blocks nothing: a page kept out of search says so itself.
  const robots = read('robots.txt');
  assert.match(robots, /^Sitemap: https:\/\/playbookbp\.com\/sitemap\.xml$/m);
  assert.doesNotMatch(robots, /^Disallow: \S/m);
  assert.match(read('Dockerfile'), /^COPY [^\n]*\brobots\.txt\b[^\n]* \.\/$/m, 'and the container ships it');
  assert.match(read('emails/invite.html'), /<meta name="robots" content="noindex" \/>/, 'the email template is a public file, not a page to find');
  const org = read('organizations.html');
  assert.match(org, /Live in the app today/);
  for (const m of org.matchAll(/<meta (?:name|property)="(?:og:|twitter:)?description" content="([^"]+)"/g)) {
    assert.doesNotMatch(m[1], /coming|planned/i, 'the description under a search result must not contradict the page');
  }
});

// ---------------------------------------------------------------------------------------------------- emails
test('the emails declare the one colour scheme they are styled for, and the invite has a link to paste', () => {
  for (const f of ['emails/invite.html', 'emails/confirm-email.html', 'emails/reset-password.html']) {
    const html = read(f);
    assert.match(html, /<meta name="color-scheme" content="light only" \/>/, f);
    assert.match(html, /<meta name="supported-color-schemes" content="light only" \/>/, f);
    assert.doesNotMatch(html, /prefers-color-scheme/, f + ' has no dark styles, which is why it must not claim dark support');
    assert.match(html, /Button not working\? Paste this into your browser:/, f);
  }
  const invite = read('emails/invite.html').replace(/<!--[\s\S]*?-->/g, '');
  assert.match(invite, /<a href="\{\{invite_url\}\}"[^>]*>\{\{invite_url\}\}<\/a>/, 'the address is shown as text for a mail app that drops the button');
});

// --------------------------------------------------------------------- shell.js: where a section opens
// renderApp() from its source, over a window that only remembers how far it is scrolled.
function routerOverAWindow(state = { active: { id: 'kid-1' }, canEdit: true, role: 'owner' }, history = { pushState() {}, replaceState() {} }) {
  const source = ['function showAddress(tab, instead){', 'function wholePage(tab, fromPop, draw){', 'async function renderApp(tab, fromPop, opts){']
    .map(header => extract(read('js/shell.js'), header)).join('\n');
  const win = { scrollY: 0, moves: [], scrollTo(x, y) { this.scrollY = y; this.moves.push(y); } };
  const drawn = async () => {};
  const page = { innerHTML: '', querySelector: () => null, classes: new Set(), classList: { toggle(name, on) { if (on) page.classes.add(name); else page.classes.delete(name); } } };
  const stubs = {
    state, root: page, console, window: win,
    H: (strings, ...values) => strings.reduce((out, s, i) => out + s + (values[i] ?? ''), ''),
    adultTrainingOff: () => false, afterLogin: drawn, setAppBg() {}, loadRole: drawn, renderCoachView: drawn,
    document: { body: { classList: { remove() {} } }, querySelector: () => null },
    location: { hash: '', pathname: '/', search: '' }, history,
    navBtn: () => '', bindNav() {}, screenError() {}, $: () => null,
    screenWeek: drawn, screenGrowth: drawn, screenScan: drawn, screenBodyInsights: drawn, screenJourney: drawn,
    screenAccount: drawn, screenAdult: drawn, screenOrganizationAccount: drawn, screenActivity: drawn, screenProfile: drawn,
  };
  const renderApp = new Function(...Object.keys(stubs), source + '\nreturn renderApp;')(...Object.values(stubs));
  return { win, renderApp, page, state };
}

test('a section opens at its top, and coming back returns to where the parent was', async () => {
  const { win, renderApp } = routerOverAWindow();
  await renderApp('week');
  win.scrollY = 1480;                         // down at the reference cards, at the foot of the Week
  await renderApp('activity');                // a drill opened from one of them
  assert.equal(win.scrollY, 0, 'the drill opens at its title, not 1480px down its own page');

  win.scrollY = 300;
  await renderApp('week');                    // the drill's own back arrow, or Mark done
  assert.equal(win.scrollY, 1480, 'and the Week comes back where it was left');

  // The same section drawn again, after a save, keeps its place.
  win.scrollY = 900; win.moves.length = 0;
  await renderApp('week');
  assert.deepEqual(win.moves, []);

  // A tab tapped in the bar is a fresh start. The browser's Back button is a return.
  await renderApp('growth');
  assert.equal(win.scrollY, 0);
  win.scrollY = 640;
  await renderApp('journey');
  assert.equal(win.scrollY, 0);
  await renderApp('growth', true);
  assert.equal(win.scrollY, 640);
  await renderApp('journey');
  win.scrollY = 200;
  await renderApp('growth');
  assert.equal(win.scrollY, 0, 'tapping Growth again starts at the top, whatever was kept for Back');
});

test('the app looks after the scroll position once it is drawn, and the browser does on the public page', async () => {
  const history = { scrollRestoration: 'auto', pushState() {}, replaceState() {} };
  const { renderApp } = routerOverAWindow(undefined, history);
  assert.equal(history.scrollRestoration, 'auto');
  await renderApp('week');
  assert.equal(history.scrollRestoration, 'manual');
  // js/init.js runs on the public page as well, so it must not decide this for it.
  assert.doesNotMatch(read('js/init.js'), /scrollRestoration/);
  assert.doesNotMatch(read('js/landing.js'), /scrollRestoration/);
});

test('a redraw nobody asked for keeps the place, though drawing empties the page first', async () => {
  const { win, renderApp, page } = routerOverAWindow();
  await renderApp('week');
  // What a browser does when a scrolled page is emptied: there is nothing left to be scrolled down.
  let html = page.innerHTML;
  Object.defineProperty(page, 'innerHTML', { get: () => html, set(v) { html = v; win.scrollY = 0; } });

  win.scrollY = 900; win.moves.length = 0;
  await renderApp('week', false, { stay: true });             // the outbox finished sending behind them (js/offline.js)
  assert.equal(win.scrollY, 900);
  assert.deepEqual(win.moves, [900], 'put back once, after the section is drawn');

  // It keeps a place, it does not make one: another section still opens at its top.
  win.moves.length = 0;
  await renderApp('journey', false, { stay: true });
  assert.equal(win.scrollY, 0);
  assert.ok(!win.moves.some(y => y > 0));
});

test('the header of the Week and the Journey fills in what is waiting on the phone', () => {
  const src = read('js/shell.js');
  const from = src.indexOf('function bindTop(){'), body = src.slice(from, src.indexOf('\n}\n', from) + 3);
  let asked = 0;
  const bindTop = new Function('$', 'openSwitch', 'renderApp', 'refreshStoryReviewAlert', 'owBadge', body + 'return bindTop;')(() => null, null, null, () => {}, () => { asked++; });
  bindTop();
  assert.equal(asked, 1);
  assert.equal(read('js/screen-week.js').split('<p id="owBadge" class="ow-queued"').length - 1, 1);
  assert.equal(read('js/journey.js').split('<p id="owBadge" class="ow-queued"').length - 1, 2, 'with games on it, and before the first one');
});

test('with no child there is no side rail, and the screen does not keep the gap the rail left', async () => {
  // Your training for a parent who has not added a child: shell.js takes the rail off the page.
  const alone = routerOverAWindow({ active: null, canEdit: true, role: 'owner' });
  await alone.renderApp('adult');
  assert.ok(alone.page.classes.has('no-rail'), 'the page is told there is no rail');
  // A child is added in the same visit: the rail is back, and so is its margin.
  alone.state.active = { id: 'kid-1' };
  await alone.renderApp('week');
  assert.ok(!alone.page.classes.has('no-rail'));

  const css = read('css/app.css');
  assert.match(css, /body:not\(\.auth\) #root\.no-rail #screen,\s*body:not\(\.auth\) #root\.no-rail \.roview\{margin-left:0\}/);
  assert.match(css, /#root\.no-rail #screen > \*\{max-width:760px;margin-left:auto;margin-right:auto\}/, 'and it sits in the middle at a readable width');
});

test('the login card shows no progress bars, because logging in has no steps', () => {
  const auth = read('js/auth.js');
  const card = auth.slice(auth.indexOf('function renderAuth('), auth.indexOf('function renderAuth(') + 2600);
  assert.match(card, /Welcome back/);
  assert.doesNotMatch(card, /class="steps"/);
});
