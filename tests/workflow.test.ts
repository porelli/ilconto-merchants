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
  assert.match(workflow, /accept_large_change:/);
  const keyed = jobs.filter((j) => j.includes('secrets.MERCHANTS_MINISIGN_KEY'));
  assert.equal(keyed.length, 1);
  assert.match(keyed[0] ?? '', /if: github\.ref == 'refs\/heads\/main' && github\.event_name != 'pull_request'/);
  assert.match(keyed[0] ?? '', /environment: publish/);
  for (const job of jobs.filter((j) => !keyed.includes(j))) assert.doesNotMatch(job, /secrets\./);
});

test('actions are pinned to commits', () => {
  for (const uses of workflow.match(/uses: .*/g) ?? []) assert.match(uses, /@[0-9a-f]{40} # \S+/);
});
