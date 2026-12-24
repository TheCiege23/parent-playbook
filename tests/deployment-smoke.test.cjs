// tools/deployment-smoke.cjs is the check run against production after every release, and now on a
// schedule. Its run() had no test: only EXPECTED_CACHE was imported anywhere. So a required token that
// no longer exists in the source, a cache version bumped here but not in sw.js, or a new required page
// the Dockerfile never copies would all be discovered by a failing check against the live site.
//
// These tests serve the repository exactly as the Dockerfile ships it, with Caddy's clean-URL rule,
// and run the real smoke check against that. The same mistakes now fail here, before a deploy.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { run, required, forbidden, backend, backendTarget } = require('../tools/deployment-smoke.cjs');

const root = path.join(__dirname, '..');
const FAST = { settleAttempts: 1, settleDelayMs: 5 };

// The Dockerfile's COPY lines are an allowlist into /srv. Anything copied elsewhere (the Caddyfile) is
// not part of the web root.
function dockerAllowlist() {
  const files = new Map();
  const dirs = new Map();
  for (const line of fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8').split(/\r?\n/)) {
    if (!/^COPY\s/.test(line)) continue;
    const parts = line.trim().split(/\s+/).slice(1);
    const dest = parts.pop();
    if (!dest.startsWith('./')) continue;
    for (const src of parts) {
      if (src.endsWith('/')) dirs.set('/' + dest.slice(2).replace(/\/$/, ''), src.replace(/\/$/, ''));
      else if (dest === './') files.set('/' + path.posix.basename(src), src);
      else files.set('/' + dest.slice(2), src);
    }
  }
  return { files, dirs };
}

// Caddy: try_files {path} {path}.html {path}/index.html
function resolveServed(allow, pathname) {
  const direct = candidate => {
    if (allow.files.has(candidate)) return path.join(root, allow.files.get(candidate));
    for (const [prefix, dir] of allow.dirs) {
      if (!candidate.startsWith(prefix + '/')) continue;
      const base = path.join(root, dir);
      const file = path.join(base, candidate.slice(prefix.length + 1));
      if (file.startsWith(base + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return file;
    }
    return null;
  };
  return direct(pathname) || direct(pathname + '.html') || direct(pathname.replace(/\/$/, '') + '/index.html');
}

async function serve(t, override) {
  const allow = dockerAllowlist();
  assert.ok(allow.files.has('/sw.js') && allow.dirs.has('/js'), 'the Dockerfile allowlist was not parsed');
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (override && override(pathname, res)) return;
    const file = resolveServed(allow, pathname);
    if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end('Not Found'); }
    res.writeHead(200);
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + server.address().port + '/';
}

test('the site exactly as the Dockerfile ships it passes the deployment smoke', async t => {
  const result = await run(await serve(t), FAST);
  assert.deepEqual(result.checks.filter(check => !check.ok), [], JSON.stringify(result.checks.filter(check => !check.ok), null, 2));
  assert.equal(result.ok, true);
  assert.equal(result.settled, 0);
  assert.equal(result.checks.length, required.length + forbidden.length);
});

test('a private file that becomes public fails the smoke, and a check that recovers is reported as settled', async t => {
  let firstServiceWorker = true;
  const base = await serve(t, (pathname, res) => {
    if (pathname === '/BODY-SDK.md') { res.writeHead(200); res.end('# leaked'); return true; }
    // One failed response, as a request that reached a container mid-swap would get.
    if (pathname === '/sw.js' && firstServiceWorker) { firstServiceWorker = false; res.writeHead(503); res.end(); return true; }
    return false;
  });
  const result = await run(base, FAST);
  assert.equal(result.ok, false);

  const leak = result.checks.find(check => check.pathname === '/BODY-SDK.md');
  assert.deepEqual([leak.expectation, leak.status, leak.ok], ['not-public', 200, false]);

  const recovered = result.checks.find(check => check.pathname === '/sw.js');
  assert.equal(recovered.ok, true);
  assert.equal(recovered.settledAfterMs, FAST.settleDelayMs);
  assert.equal(result.settled, 1);
  assert.match(result.settleNote, /overlapped a rollout/);
});

test('the scheduled monitor runs this smoke against production and needs no secrets', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/production-monitor.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(workflow, /^\s+- cron: '[^']+'$/m, 'the monitor should run on a schedule');
  assert.match(workflow, /^\s+run: node tools\/deployment-smoke\.cjs https:\/\/playbookbp\.com\/$/m);
  assert.match(workflow, /^permissions:\n\s+contents: read$/m, 'the monitor should hold read-only repository permissions');
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\./, 'the monitor must not need a secret');
});

// ---- the backend behind the pages ----
// A stand-in for the two things the backend check talks to: the site, which serves /js/core.js naming the
// backend, and the backend: the sign-in service's health route and one row of the list of sports. `health` decides what
// the first says on each request, and `data` what the second does.
async function fakeSite(t, { health, coreJs, data = () => [200, '[{"key":"football"}]'] } = {}) {
  const seen = [], read = [];
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/js/core.js') {
      const body = coreJs === undefined
        ? 'const SUPABASE_URL = "http://127.0.0.1:' + server.address().port + '";\nconst SUPABASE_KEY = "sb_publishable_TESTKEY-123";\nconst sb = 1;\n'
        : coreJs;
      if (body === null) { res.writeHead(404); return res.end('Not Found'); }
      res.writeHead(200); return res.end(body);
    }
    if (pathname === '/auth/v1/health') {
      seen.push({ apikey: req.headers.apikey });
      const status = health ? health(seen.length) : 200;
      res.writeHead(status); return res.end(status === 200 ? '{"name":"GoTrue"}' : '{"message":"project paused"}');
    }
    if (pathname === '/rest/v1/sports') {
      read.push({ apikey: req.headers.apikey, asked: new URL(req.url, 'http://localhost').search });
      const [status, body] = data(read.length);
      res.writeHead(status); return res.end(body);
    }
    res.writeHead(404); res.end('Not Found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return { base: 'http://127.0.0.1:' + server.address().port + '/', seen, read };
}

test('the backend address and key are read from the file the site really serves', () => {
  const real = backendTarget(fs.readFileSync(path.join(root, 'js/core.js'), 'utf8'));
  assert.ok(real, 'js/core.js no longer names the backend the way the monitor reads it');
  assert.match(real.url, /^https:\/\/[a-z0-9]+\.supabase\.co$/);
  assert.match(real.key, /^sb_publishable_/, 'only the public key belongs in a file every browser downloads');
  assert.equal(backendTarget('const sb = supabase.createClient(a, b);'), null);
  assert.equal(backendTarget('// const SUPABASE_URL = "https://x.supabase.co";\nconst SUPABASE_KEY = "k";'), null, 'a commented-out address is not an address');
});

test('a backend that answers is reported healthy, and was asked with the site\'s own public key', async t => {
  const site = await fakeSite(t);
  const result = await backend(site.base, FAST);
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.schema, 'PP_BACKEND_HEALTH_V1');
  assert.match(result.host, /^127\.0\.0\.1:\d+$/);
  assert.equal(result.error, undefined);
  assert.equal(result.note, undefined);
  assert.deepEqual(site.seen, [{ apikey: 'sb_publishable_TESTKEY-123' }], 'one request, carrying the key from /js/core.js');
  assert.deepEqual(site.read, [{ apikey: 'sb_publishable_TESTKEY-123', asked: '?select=key&limit=1' }], 'and one row of a list every visitor may read');
});

test('a database that does not answer is an outage, although the sign-in service in front of it does', async t => {
  for (const [data, says] of [[() => [503, '{"message":"no connection to the database"}'], /the database answered 503/],
    [() => [200, '[]'], /the database answered without the row it was asked for/], [() => [200, '<html>'], /without the row/]]) {
    const site = await fakeSite(t, { data }), result = await backend(site.base, FAST);
    assert.equal(result.ok, false);
    assert.match(result.error, says);
    assert.match(result.note, /nobody can sign in or read their data/);
    assert.equal(site.read.length, 1 + FAST.settleAttempts, 'it is asked again before being called down');
  }
  const restarting = await backend((await fakeSite(t, { data: n => (n === 1 ? [503, ''] : [200, '[{"key":"football"}]']) })).base, FAST);
  assert.deepEqual([restarting.ok, restarting.status, restarting.error], [true, 200, undefined]);
});

test('a paused backend fails the check even though every page still loads', async t => {
  // What a paused project looks like from outside: an error status ...
  const paused = await fakeSite(t, { health: () => 540 });
  const answered = await backend(paused.base, FAST);
  assert.equal(answered.ok, false);
  assert.equal(answered.status, 540);
  assert.match(answered.error, /answered 540/);
  assert.match(answered.note, /nobody can sign in/);
  assert.equal(paused.seen.length, 1 + FAST.settleAttempts, 'it is asked again before being called down');

  // ... or no answer at all, because the address is gone.
  const gone = http.createServer();
  await new Promise(resolve => gone.listen(0, '127.0.0.1', resolve));
  const deadPort = gone.address().port;
  await new Promise(resolve => gone.close(resolve));
  const silent = await fakeSite(t, { coreJs: 'const SUPABASE_URL = "http://127.0.0.1:' + deadPort + '";\nconst SUPABASE_KEY = "sb_publishable_TESTKEY-123";\n' });
  const unanswered = await backend(silent.base, FAST);
  assert.equal(unanswered.ok, false);
  assert.equal(unanswered.status, null);
  assert.match(unanswered.error, /did not answer/);
});

test('one bad answer during a restart is not an outage, and a site that names no backend is', async t => {
  const flaky = await fakeSite(t, { health: n => (n === 1 ? 503 : 200) });
  const recovered = await backend(flaky.base, FAST);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.error, undefined);

  const unnamed = await backend((await fakeSite(t, { coreJs: 'const sb = 1;\n' })).base, FAST);
  assert.equal(unnamed.ok, false);
  assert.match(unnamed.error, /does not name a backend/);

  const missing = await backend((await fakeSite(t, { coreJs: null })).base, FAST);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /\/js\/core\.js answered 404/);
});

test('the scheduled monitor asks the backend as its own step, whatever the page check said', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/production-monitor.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(workflow, /- name: Sign-in and data backend answers\n\s+if: always\(\)\n\s+run: node tools\/deployment-smoke\.cjs https:\/\/playbookbp\.com\/ --backend\n/);
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\./, 'the key it uses is the public one the site serves');
  // The deploy workflow waits for the new pages only: a paused backend must not make a good deploy look failed.
  assert.doesNotMatch(fs.readFileSync(path.join(root, '.github/workflows/deploy.yml'), 'utf8'), /--backend/);
});
