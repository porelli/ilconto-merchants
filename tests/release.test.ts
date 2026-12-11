// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { buildPacks, type Merchant, type Pack } from '../src/build.ts';
import { newKey, publicKeyId, readSecretKey } from '../src/minisign.ts';
import { checkRelease, content, diff, guard, indexBytes, nextVersion, packBytes, place, readPrevious, signRelease, verifiedLine, writeRelease } from '../src/release.ts';
import { inputs, item } from './support.ts';

const m = (id: string, names = [id]): Merchant => ({ id, brand: id, names, domains: [], kinds: ['supermarket'], source: 'nsi', short: false });
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));

function packOf(merchants: Merchant[]): Pack {
  const { packs } = buildPacks(inputs({ 'shop/supermarket': [item('a-1', 'Alpha Grocer', 'Q99900040', ['ca'])] }, [], { countries: ['CA'] }));
  const pack = packs.get('CA');
  assert.ok(pack);
  return { ...pack, merchants };
}

test('versions are YYYY.M.patch', () => {
  const dec = new Date('2026-12-07T04:00:00Z');
  assert.equal(nextVersion(undefined, dec), '2026.12.0');
  assert.equal(nextVersion('2026.12.0', dec), '2026.12.1');
  assert.equal(nextVersion('2026.11.4', dec), '2026.12.0');
  assert.equal(nextVersion('2026.12.9', new Date('2027-01-03T04:00:00Z')), '2027.1.0');
});

test('the change guard: more than 5% lost or 15% changed is held back', () => {
  const before = Array.from({ length: 100 }, (_, i) => m(`m${i}`));
  assert.equal(guard(diff(before, before)), null);
  assert.equal(guard(diff(before, before.slice(0, 95))), null, '5% lost is allowed');
  assert.match(guard(diff(before, before.slice(0, 94))) ?? '', /loses 6.0%/);
  const renamed = before.map((x, i) => (i < 15 ? m(x.id, ['other']) : x));
  assert.equal(guard(diff(before, renamed)), null, '15% changed is allowed');
  const more = before.map((x, i) => (i < 16 ? m(x.id, ['other']) : x));
  assert.match(guard(diff(before, more)) ?? '', /changes 16.0%/);
  assert.equal(guard(diff([], before)), null, 'a first release');
});

test('an unchanged pack keeps its version and bytes; a changed one moves; a held one stays', () => {
  const at = new Date('2026-12-07T04:00:00Z');
  const merchants = Array.from({ length: 40 }, (_, i) => m(`m${i}`));
  const old = { ...packOf(merchants), version: '2026.12.0' };
  const previous = { packs: new Map([['CA', { pack: old, bytes: packBytes(old) }]]) };
  const rebuilt = { ...old, version: '0.0.0', built: { ...old.built, at: '2026-12-14T04:00:00Z' } };
  assert.equal(content(old), content(rebuilt));
  const [same] = place(new Map([['CA', rebuilt]]), previous, at, false);
  assert.equal(same?.status, 'unchanged');
  assert.equal(same?.bytes, previous.packs.get('CA')?.bytes);
  const [moved] = place(new Map([['CA', { ...rebuilt, merchants: [...merchants, m('new')] }]]), previous, at, false);
  assert.deepEqual([moved?.status, moved?.pack.version], ['changed', '2026.12.1']);
  const halved = { ...rebuilt, merchants: merchants.slice(0, 20) };
  const [held] = place(new Map([['CA', halved]]), previous, at, false);
  assert.deepEqual([held?.status, held?.pack.version], ['held back', '2026.12.0']);
  assert.match(held?.held ?? '', /loses 50.0%/);
  const [accepted] = place(new Map([['CA', halved]]), previous, at, true);
  assert.deepEqual([accepted?.status, accepted?.pack.version], ['changed', '2026.12.1']);
});

test('a release: the index Il Conto reads, signed, and checked as its refresh checks it', () => {
  const dir = tmp();
  try {
    const pack = { ...packOf([m('alpha')]), version: '2026.12.0' };
    const placed = [{ country: 'CA', pack, bytes: packBytes(pack), status: 'new' as const }];
    const out = path.join(dir, 'out');
    writeRelease(out, placed);
    const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
    assert.deepEqual(Object.keys(index.packs[0]), ['type', 'id', 'version', 'schema_version', 'path', 'sha256', 'size']);
    assert.equal(index.packs[0].path, 'merchants/ca.json');
    assert.equal(fs.readFileSync(path.join(out, 'index.json'), 'utf8'), indexBytes(placed).toString());
    const pair = newKey();
    const pub = pair.pub.split('\n')[1] ?? '';
    signRelease(out, readSecretKey(pair.key), 1_800_000_000);
    assert.deepEqual(checkRelease(out, pub), []);
    assert.match(checkRelease(out, newKey().pub.split('\n')[1] ?? '').join(), /doesn't verify/);
    fs.appendFileSync(path.join(out, 'merchants', 'ca.json'), ' ');
    assert.match(checkRelease(out).join('\n'), /size .*\n.*SHA-256/);
    assert.throws(() => writeRelease(out, placed), /not empty/);
    // The next run reads it back as its previous release.
    const previous = readPrevious(out);
    assert.equal(previous.packs.get('CA')?.pack.version, '2026.12.0');
    assert.equal(readPrevious(path.join(dir, 'none')).packs.size, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verify prints one line when the release checks out, nothing on stdout when it does not', () => {
  const dir = tmp();
  try {
    const packs = ['CA', 'US'].map((country) => {
      const pack = { ...packOf([m('alpha')]), id: country.toLowerCase(), country, version: '2026.12.0' };
      return { country, pack, bytes: packBytes(pack), status: 'new' as const };
    });
    const out = path.join(dir, 'out');
    writeRelease(out, packs);
    const pair = newKey();
    const signer = readSecretKey(pair.key);
    signRelease(out, signer, 1_800_000_000);
    fs.writeFileSync(path.join(dir, 'key.pub'), pair.pub);
    assert.equal(publicKeyId(pair.pub.split('\n')[1] ?? ''), signer.keyId);
    assert.equal(publicKeyId('not a key'), null);
    const line = `verified: index and 2 packs, key ${signer.keyId}`;
    assert.equal(verifiedLine(out, pair.pub.split('\n')[1] ?? ''), line);
    const main = path.join(import.meta.dirname, '..', 'src', 'main.ts');
    const run = spawnSync(process.execPath, [main, 'verify', out, path.join(dir, 'key.pub')], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, `${line}\n`);
    const other = path.join(dir, 'other.pub');
    fs.writeFileSync(other, newKey().pub);
    const refused = spawnSync(process.execPath, [main, 'verify', out, other], { encoding: 'utf8' });
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, '');
    assert.match(refused.stderr, /doesn't verify/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
