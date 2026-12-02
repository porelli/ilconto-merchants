// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { meets, readGolden, score } from '../src/golden.ts';
import type { Matched } from '../src/ilconto.ts';
import { COUNTRIES, ROOT } from '../src/main.ts';

const found = (merchant_id: string | null, kind: string | null): Matched => ({
  line: '',
  cleaned: '',
  found: { merchant_id, brand: null, kind, tier: 'exact', processor: null, alike: 0 },
});
const nothing: Matched = { line: '', cleaned: '', found: null };

test('a line meets its expectation', () => {
  assert.ok(meets({ line: 'x', merchant: 'a', kind: 'k' }, found('a', 'k')));
  assert.ok(!meets({ line: 'x', merchant: 'a', kind: 'k' }, found('a', 'other')));
  assert.ok(meets({ line: 'x', merchant: 'a' }, found('a', 'other')));
  assert.ok(meets({ line: 'x', kind: 'k' }, found(null, 'k')), 'the kind alone');
  assert.ok(!meets({ line: 'x', kind: 'k' }, found('a', 'k')), 'a kind-only line wants no payee');
  assert.ok(meets({ line: 'x', none: true }, nothing));
  assert.ok(!meets({ line: 'x', none: true }, found(null, 'k')), 'a kind alone is a match too');
});

test('the score counts expected lines and false matches apart', () => {
  const lines = [
    { line: 'A', merchant: 'a' },
    { line: 'B', merchant: 'b' },
    { line: 'N', none: true },
  ];
  const r = score(lines, [found('a', 'k'), nothing, found('x', 'k')]);
  assert.deepEqual([r.expected, r.matched, r.share, r.falseMatches.length, r.misses.length], [2, 1, 0.5, 1, 1]);
  const abroad: Matched = { line: '', cleaned: '', found: { ...found('a', 'k').found!, country: 'FR', why: { by: 'stated' } } };
  assert.ok(meets({ line: 'x', merchant: 'a', country: 'FR' }, abroad));
  assert.ok(!meets({ line: 'x', merchant: 'a', country: 'LU' }, abroad), 'found in another country');
  const missed = score([{ line: 'C', place_country: 'FR', currency: 'EUR', merchant: 'a', country: 'LU' }], [abroad]);
  assert.equal(missed.misses[0]?.line, 'C [in FR] [paid in EUR]');
  assert.equal(missed.misses[0]?.got, 'a k (exact, FR)');
  const coded = score([{ line: 'C', mcc: '5411', type: 'POS', kind: 'k' }], [nothing]);
  assert.equal(coded.misses[0]?.line, 'C [MCC 5411] [POS]', 'a miss shows its code and type');
});

test('golden files are read strictly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-'));
  try {
    const file = path.join(dir, 'xx.jsonl');
    fs.writeFileSync(file, '{"line": "X", "none": true, "kind": "k"}\n');
    assert.throws(() => readGolden(file), /expects nothing/);
    fs.writeFileSync(file, '{"line": "X"}\n');
    assert.throws(() => readGolden(file), /expects neither/);
    fs.writeFileSync(file, '{"line": "X", "mcc": "541", "kind": "k"}\n');
    assert.throws(() => readGolden(file), /four digits/);
    fs.writeFileSync(file, '{"line": "X", "type": " ", "kind": "k"}\n');
    assert.throws(() => readGolden(file), /empty type/);
    fs.writeFileSync(file, '{"line": "X", "type": "XFER", "card": false, "none": true}\n');
    assert.throws(() => readGolden(file), /no card/);
    fs.writeFileSync(file, '{"line": "X", "place_country": "France", "kind": "k"}\n');
    assert.throws(() => readGolden(file), /ISO code/);
    fs.writeFileSync(file, '{"line": "X", "currency": "eur", "kind": "k"}\n');
    assert.throws(() => readGolden(file), /ISO 4217/);
    fs.writeFileSync(file, '{"line": "X", "account_currency": "EURO", "kind": "k"}\n');
    assert.throws(() => readGolden(file), /ISO 4217/);
    fs.writeFileSync(file, '{"line": "X", "country": "FR", "none": true}\n');
    assert.throws(() => readGolden(file), /expected pack/);
    fs.writeFileSync(file, '{"line": "X", "country": "fra", "kind": "k"}\n');
    assert.throws(() => readGolden(file), /expected pack/);
    fs.writeFileSync(file, '{"line": "X", "mcc": "5411", "type": "POS", "kind": "k"}\n');
    assert.deepEqual(readGolden(file), [{ line: 'X', mcc: '5411', type: 'POS', kind: 'k' }]);
    assert.deepEqual(readGolden(path.join(dir, 'missing.jsonl')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every country has a golden set with must-not-match lines, made-up descriptions only', () => {
  for (const cc of COUNTRIES) {
    const lines = readGolden(path.join(ROOT, 'golden', `${cc.toLowerCase()}.jsonl`));
    assert.ok(lines.length >= 20, `${cc}: ${lines.length} lines`);
    assert.ok(lines.some((l) => l.none === true), `${cc}: no none line`);
    for (const l of lines) {
      if (l.merchant !== undefined) assert.match(l.merchant, /^[a-z0-9]+(-[a-z0-9]+)*$/);
      // No card numbers, IBANs or long references: these are written by hand.
      assert.doesNotMatch(l.line, /[0-9]{9,}|[A-Z]{2}[0-9]{2}[A-Z0-9]{12,}/, `${cc}: ${l.line}`);
    }
  }
});
