// SPDX-License-Identifier: AGPL-3.0-or-later
// The packs the builder writes, through the pinned Il Conto's own checker
// and matcher (ADR-0003). Needs its binary: ILCONTO_BIN, or the one
// scripts/ilconto-bin.sh cached. CI always gives one; without, these skip
// and say so.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { buildPacks } from '../src/build.ts';
import { runGolden } from '../src/golden.ts';
import { check, match } from '../src/ilconto.ts';
import { ROOT } from '../src/main.ts';
import { packBytes } from '../src/release.ts';
import { entity, inputs, item, lists } from './support.ts';

function binary(): string | undefined {
  if (process.env.ILCONTO_BIN) return process.env.ILCONTO_BIN;
  const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'ilconto-pin.json'), 'utf8')) as { commit: string };
  const cached = path.join(ROOT, '.cache', 'ilconto', pin.commit, 'ilconto');
  return fs.existsSync(cached) ? cached : undefined;
}
const bin = binary();

test('the pin names the script that moves it', () => {
  const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'ilconto-pin.json'), 'utf8')) as { comment: string; commit: string };
  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  const scripts = pin.comment.match(/scripts\/[a-z-]+\.sh/g) ?? [];
  assert.ok(scripts.length > 0, pin.comment);
  for (const s of scripts) assert.ok(fs.existsSync(path.join(ROOT, s)), `${s} is missing`);
});
const skip = bin === undefined ? 'no Il Conto binary: set ILCONTO_BIN or run scripts/ilconto-bin.sh' : false;

function synthetic(dir: string): string {
  const { packs } = buildPacks(
    inputs(
      {
        'shop/supermarket': [item('mm-1', 'Maple Mart', 'Q99900001', ['ca'], { matchNames: ['maple mart foods'] })],
        'shop/department_store': [item('tg-1', 'Targette', 'Q99900002', ['ca']), item('sh-1', 'Shell', 'Q99900005', ['ca'])],
        'amenity/cafe': [item('bh-1', 'Blue Heron Coffee', 'Q99900003', ['001'])],
        'amenity/fuel': [item('pf-1', 'Prairie Fuel', 'Q99900004', ['ca-ab.geojson'])],
      },
      [entity('Q99900001', 'Maple Mart', ['Maple-Mart'], ['https://www.maplemart.example/']), entity('Q99900006', 'Streamly', [], ['https://streamly.example'])],
      {
        countries: ['CA'],
        lists: lists({
          online: [{ brand: 'Streamly', wikidata: 'Q99900006', kinds: ['streaming'], countries: ['CA'] }],
          processors: [
            { prefix: 'SQ *', name: 'Square', role: 'processor' },
            { prefix: 'STRMLY*', wikidata: 'Q99900006', role: 'merchant' },
          ],
        }),
      },
    ),
  );
  const pack = { ...packs.get('CA'), version: '2026.12.0' };
  const file = path.join(dir, 'merchants', 'ca.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, packBytes(pack as never));
  return file;
}

test('Il Conto takes the pack the builder writes', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-'));
  try {
    const file = synthetic(dir);
    const checked = check(bin ?? '', file);
    assert.ok(checked.passed, checked.output);
    // And refuses a broken one, naming the problem.
    const broken = JSON.parse(fs.readFileSync(file, 'utf8'));
    broken.merchants[0].kinds = ['no-such-kind'];
    fs.writeFileSync(file, JSON.stringify(broken));
    const refused = check(bin ?? '', file);
    assert.ok(!refused.passed);
    assert.match(refused.output, /unknown kind "no-such-kind"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Il Conto\'s matcher reads the pack as the builder meant it', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-'));
  try {
    const file = synthetic(dir);
    const got = match(bin ?? '', file, ['SQ *BLUE HERON COFFEE 1234 VANCOUVER', 'MAPLE-MART #3051 TORONTO ON', 'INTERAC PURCHASE PRAIRIE FUEL 0042', 'STRMLY*ABC123', 'WWW.STREAMLY.EXAMPLE', 'SHELL'], true);
    assert.deepEqual(
      got.map((g) => [g.found?.merchant_id ?? null, g.found?.tier ?? null, g.found?.processor ?? null]),
      [
        ['blue-heron-coffee-q99900003', 'exact', 'Square'],
        ['maple-mart-q99900001', 'exact', null],
        ['prairie-fuel-q99900004', 'exact', null],
        ['streamly-q99900006', 'merchant_prefix', null],
        ['streamly-q99900006', 'domain', null],
        ['shell-q99900005', 'exact', null],
      ],
    );
    const golden = runGolden(bin ?? '', file, [
      { line: 'MAPLE MART FOODS 12', merchant: 'maple-mart-q99900001', kind: 'supermarket' },
      { line: 'SHELL COMPANY LTD PAYROLL', none: true },
      { line: 'SHELL', none: true, card: false },
      { line: 'TARGETTE SAVINGS TRANSFER', merchant: 'targette-q99900002' },
      // The bank's code: the kind alone, or in place of the pack's.
      { line: 'CORNER GROCER 12', mcc: '5411', kind: 'supermarket' },
      { line: 'MAPLE MART FOODS 12', mcc: '3000', merchant: 'maple-mart-q99900001', kind: 'airline' },
      { line: 'CORNER GROCER 12', mcc: '6011', none: true },
      // The transaction type decides the card line.
      { line: 'SHELL', type: 'POS', merchant: 'shell-q99900005' },
      { line: 'SHELL', type: 'XFER', none: true },
    ]);
    assert.deepEqual([golden.expected, golden.matched, golden.falseMatches, golden.misses], [5, 5, [], []]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
