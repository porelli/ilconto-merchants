// SPDX-License-Identifier: AGPL-3.0-or-later
// The workflow is written for GitHub and not run here: these tests hold
// what design §11.3 asks of it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { ROOT } from '../src/main.ts';

const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'build.yml'), 'utf8');
const jobs = (workflow.split('\njobs:\n')[1] ?? '').split(/\n(?=  [a-z-]+:\n)/);

test('every job runs where Il Conto\'s do', () => {
  const runsOn = workflow.match(/runs-on: .*/g) ?? [];
  assert.ok(runsOn.length >= 2);
  for (const line of runsOn) assert.equal(line, "runs-on: ${{ vars.ILCONTO_RUNNER && fromJSON(vars.ILCONTO_RUNNER) || 'ubuntu-latest' }}");
});

test('the signing key is only read on main, never on a pull request', () => {
  assert.match(workflow, /schedule:\n\s+- cron: '\d+ \d+ \* \* 0'/, 'weekly, on Sunday');
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /accept_large_change:/);
  const keyed = jobs.filter((j) => j.includes('secrets.MINISIGN_SECRET_KEY'));
  assert.equal(keyed.length, 1);
  const publish = keyed[0] ?? '';
  assert.match(publish, /if: github\.ref == 'refs\/heads\/main' && github\.event_name != 'pull_request'/);
  assert.match(publish, /environment: publish/);
  assert.doesNotMatch(workflow, /MERCHANTS_MINISIGN_PASSWORD|secrets\.MERCHANTS_MINISIGN_KEY/, 'no password: the key is made with -W');
  // Il Conto's deploy key is the only other secret.
  for (const job of jobs.filter((j) => !keyed.includes(j))) {
    for (const secret of job.match(/secrets\.\w+/g) ?? []) assert.equal(secret, 'secrets.ILCONTO_DEPLOY_KEY');
  }
});

test('without the key nothing is built or published', () => {
  const publish = jobs.find((j) => j.includes('secrets.MINISIGN_SECRET_KEY')) ?? '';
  const steps = publish.split('\n      - ');
  const first = steps[1] ?? '';
  assert.match(first, /secrets\.MINISIGN_SECRET_KEY/);
  assert.match(first, /if \[ -z "\$MINISIGN_SECRET_KEY" \]; then[\s\S]*::error::[\s\S]*exit 1/);
  // The key is a file of mode 600 that is removed, whatever happened, and
  // must be the one Il Conto compiles in.
  assert.match(publish, /umask 077/);
  assert.match(publish, /chmod 600 "\$key"/);
  assert.match(publish, /public-key "\$key"[\s\S]*minisign\.pub/);
  assert.match(publish, /if: always\(\)\n\s+run: rm -f "\$RUNNER_TEMP\/minisign\.key"/);
  assert.match(publish, /verify release minisign\.pub/);
  assert.match(publish, /minisign -V -H -p minisign\.pub -m release\/index\.json/);
  assert.match(publish, /upload-pages-artifact@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+path: release/);
});

test('only the deploy job may write to Pages', () => {
  const deploy = jobs.find((j) => j.includes('actions/deploy-pages@')) ?? '';
  assert.match(deploy, /needs: publish/);
  assert.match(deploy, /pages: write/);
  assert.match(deploy, /id-token: write/);
  assert.match(deploy, /concurrency:\n\s+group: pages/);
  for (const job of jobs.filter((j) => j !== deploy)) assert.doesNotMatch(job, /pages: write|id-token: write/);
});

test("Il Conto is checked out with its deploy key, and a fork's pull request skips it", () => {
  const checkouts = workflow.match(/repository: \$\{\{ vars\.ILCONTO_REPOSITORY \}\}[\s\S]*?persist-credentials: false/g) ?? [];
  assert.equal(checkouts.length, 2);
  for (const c of checkouts) assert.match(c, /ssh-key: \$\{\{ secrets\.ILCONTO_DEPLOY_KEY \}\}/);
  const checks = jobs.find((j) => j.startsWith('  checks:')) ?? '';
  assert.match(checks, /::notice::No ILCONTO_DEPLOY_KEY/);
  assert.match(checks, /if: steps\.pin\.outputs\.ilconto == 'true'\n\s+uses: actions\/checkout@/);
});

test('actions are pinned to commits', () => {
  for (const uses of workflow.match(/uses: .*/g) ?? []) assert.match(uses, /@[0-9a-f]{40} # \S+/);
});
