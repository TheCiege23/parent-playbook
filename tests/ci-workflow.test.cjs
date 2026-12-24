// .github/workflows/ci.yml runs the suites on every pull request. A workflow that quietly stopped running one
// of them, narrowed the test glob, stopped running on pull requests, or started depending on a secret would
// keep showing green while checking less. This pins what it runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('CI runs both suites on every pull request and push to main, read-only and without secrets', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(workflow, /^on:\n  pull_request:\n  push:\n    branches: \[main\]$/m, 'CI should run on every pull request and on pushes to main');
  assert.match(workflow, /^\s+run: node --test "tests\/\*\.test\.cjs"$/m, 'CI should run the whole JavaScript suite, with the same glob the deck counts');
  assert.match(workflow, /^\s+run: node tests\/db\/run\.cjs$/m, 'CI should run the database suite');
  assert.match(workflow, /^permissions:\n  contents: read$/m, 'CI should hold read-only repository permissions');
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\./, 'CI must not need a secret');
});

test('CI builds the image the site ships as, checks its Caddyfile and smokes the running container', () => {
  // Nothing else reads the real Caddyfile before production does: the JavaScript suite serves the repository
  // through a stand-in for Caddy. A workflow that kept the job but dropped one of these steps would stay green.
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
  const workflow = read('.github/workflows/ci.yml');
  const at = workflow.indexOf('\n  container:\n');
  assert.ok(at > 0, 'the container job is gone');
  const job = workflow.slice(at);
  assert.match(job, /^\s+run: docker build --tag pp-site \.$/m, 'the image is built from the repository Dockerfile');
  assert.match(job, /^\s+run: docker run --rm pp-site caddy validate --config \/etc\/caddy\/Caddyfile --adapter caddyfile$/m);
  assert.match(job, /^\s+run: node tools\/deployment-smoke\.cjs http:\/\/localhost:8080\/$/m, 'the same smoke production gets');

  // The job reaches the container on the port the Caddyfile falls back to when Railway's PORT is not set, and
  // starts it the way the Dockerfile does.
  const caddy = read('Caddyfile');
  assert.match(caddy, /^:\{\$PORT:8080\} \{$/m);
  assert.match(job, /docker run --detach --name pp-site --publish 8080:8080 pp-site/);
  assert.match(read('Dockerfile'), /^COPY Caddyfile \/etc\/caddy\/Caddyfile$/m);

  // Every header the Caddyfile promises on every response is looked for on a real one.
  const block = caddy.slice(caddy.indexOf('\theader {\n'), caddy.indexOf('\thandle_errors {'));
  const promised = [...block.matchAll(/^\t\t([A-Z][A-Za-z-]+) "/gm)].map(m => m[1]);
  assert.deepEqual(promised.sort(), ['Content-Security-Policy', 'Permissions-Policy', 'Referrer-Policy',
    'Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options']);
  const looked = job.match(/^\s+for name in ([a-z -]+); do$/m);
  assert.ok(looked, 'the header check is gone');
  assert.deepEqual(looked[1].split(' ').sort(), promised.map(name => name.toLowerCase()).sort());
});
