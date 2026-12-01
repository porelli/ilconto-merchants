// SPDX-License-Identifier: AGPL-3.0-or-later
// The pinned Il Conto's own checker and matcher (ADR-0003): every pack goes
// through `ilconto plugin check` as the server reads a pack directory, and
// the golden sets through `ilconto merchants match`, so there is one
// matcher, Il Conto's. scripts/ilconto-bin.sh gives the binary.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Checked {
  passed: boolean;
  output: string;
}

/** `ilconto plugin check <pack>`: the pack must sit at `.../merchants/<cc>.json`. */
export function check(bin: string, pack: string): Checked {
  const run = spawnSync(bin, ['plugin', 'check', pack], { encoding: 'utf8', env: isolated() });
  return { passed: run.status === 0, output: `${run.stdout}${run.stderr}`.trim() };
}

export interface Matched {
  line: string;
  cleaned: string;
  found: null | {
    merchant_id: string | null;
    brand: string | null;
    kind: string | null;
    tier: string;
    processor: string | null;
    alike: number;
  };
}

/** `ilconto merchants match --json <pack> <lines>`, each line's answer in order. */
export function match(bin: string, pack: string, lines: string[], card: boolean): Matched[] {
  if (lines.length === 0) return [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-merchants-'));
  try {
    const file = path.join(dir, 'lines.txt');
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    const args = ['merchants', 'match', '--json', ...(card ? [] : ['--not-card']), pack, file];
    const out = execFileSync(bin, args, { encoding: 'utf8', env: isolated(), maxBuffer: 64 * 1024 * 1024 });
    const answers = out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Matched);
    if (answers.length !== lines.length) throw new Error(`ilconto answered ${answers.length} lines of ${lines.length}`);
    return answers;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The environment Il Conto runs in: no configuration of the person's own (an empty home), so only the pack is read. */
function isolated(): NodeJS.ProcessEnv {
  const home = path.join(os.tmpdir(), 'ilconto-merchants-home');
  fs.mkdirSync(home, { recursive: true });
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, LANG: 'C.UTF-8' };
  return env;
}
