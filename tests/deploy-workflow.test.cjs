// .github/workflows/deploy.yml is what puts main on playbookbp.com: Railway's own trigger refuses to build
// pushes to this repository. A deploy workflow that ran before the suites finished, ran for a pull request,
// reached for a second secret, or stopped checking the live site would keep looking fine while shipping
// untested code or nothing at all. This pins what it does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the deploy workflow ships main only after CI passes, with one secret, and checks the live site', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/deploy.yml'), 'utf8').replace(/\r\n/g, '\n');
  const ci = fs.readFileSync(path.join(__dirname, '../.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');

  // It waits for the workflow that runs the suites, by that workflow's real name.
  const ciName = /^name: (.+)$/m.exec(ci)[1];
  assert.match(workflow, new RegExp('^on:\\n  workflow_run:\\n    workflows: \\[' + ciName + '\\]\\n    types: \\[completed\\]\\n    branches: \\[main\\]\\n  workflow_dispatch: \\{\\}$', 'm'));
  assert.doesNotMatch(workflow, /^  (push|pull_request|pull_request_target|schedule):/m, 'it must not deploy on its own trigger');

  // Only a passing push to this repository's main may reach the token.
  for (const guard of [
    "github.event.workflow_run.conclusion == 'success'",
    "github.event.workflow_run.event == 'push'",
    "github.event.workflow_run.head_branch == 'main'",
    'github.event.workflow_run.head_repository.full_name == github.repository',
  ]) assert.ok(workflow.includes(guard), guard);

  // It deploys the commit CI tested, not whatever main is by then.
  assert.match(workflow, /^\s+ref: \$\{\{ github\.event\.workflow_run\.head_sha \|\| github\.sha \}\}$/m);

  assert.match(workflow, /^permissions:\n  contents: read$/m, 'read-only repository permissions');
  const secrets = new Set([...workflow.matchAll(/\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/g)].map(m => m[1]));
  assert.deepEqual([...secrets], ['RAILWAY_TOKEN'], 'one secret, the Railway project token');
  assert.match(workflow, /if \[ -z "\$RAILWAY_TOKEN" \]; then\n\s+echo "::error::[^\n]+\n\s+exit 1/, 'a missing token fails the run instead of passing without deploying');

  assert.match(workflow, /^\s+run: railway up --ci --service "\$RAILWAY_SERVICE"$/m);
  // The program that is handed the token is installed at an exact version, not whatever is newest that day.
  assert.match(workflow, /^\s+run: npm install --global @railway\/cli@\d+\.\d+\.\d+$/m);
  assert.doesNotMatch(workflow, /npm install --global @railway\/cli(\s|$)/m, 'an unpinned install');
  assert.match(workflow, /node tools\/deployment-smoke\.cjs https:\/\/playbookbp\.com\//, 'it checks the live site after the build');
  assert.match(workflow, /^concurrency:\n  group: deploy-production\n  cancel-in-progress: false$/m, 'two deploys never overlap and none is cancelled midway');
});
