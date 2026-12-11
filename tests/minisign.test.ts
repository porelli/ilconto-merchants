// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { newKey, readSecretKey, scryptParams, verify } from '../src/minisign.ts';

const minisign = spawnSync('minisign', ['-v']).status === 0;

test('a throwaway key signs an index that verifies, and nothing else does', () => {
  const pair = newKey();
  const signer = readSecretKey(pair.key);
  const pub = pair.pub.split('\n')[1] ?? '';
  assert.equal(signer.publicKey, pub);
  const data = Buffer.from('{"schema_version":1,"packs":[]}\n');
  const sig = signer.sign(data, 'index.json', 1_800_000_000);
  assert.match(sig, /^untrusted comment: .*\n[A-Za-z0-9+/=]+\ntrusted comment: timestamp:1800000000\tfile:index.json\thashed\n[A-Za-z0-9+/=]+\n$/);
  assert.ok(verify(data, sig, pub));
  assert.ok(!verify(Buffer.from('{"schema_version":1,"packs":[1]}\n'), sig, pub), 'a changed index');
  assert.ok(!verify(data, sig.replace('file:index.json', 'file:other.json'), pub), 'a changed trusted comment');
  assert.ok(!verify(data, sig, newKey().pub.split('\n')[1] ?? ''), 'another key');
});

test('refuses what is not a minisign secret key', () => {
  assert.throws(() => readSecretKey('not a key'), /isn't a minisign secret key/);
  const pair = newKey();
  const line = pair.key.split('\n')[1] ?? '';
  const bytes = Buffer.from(line, 'base64');
  bytes[100] = (bytes[100] ?? 0) ^ 1;
  assert.throws(() => readSecretKey(bytes.toString('base64')), /doesn't open/);
});

test('scrypt parameters are minisign\'s', () => {
  // minisign's defaults: opslimit 33554432, memlimit 1073741824.
  assert.deepEqual(scryptParams(33554432, 1073741824), { N: 2 ** 20, r: 8, p: 1 });
});

test('the minisign command accepts the signature', { skip: minisign ? false : 'minisign is not installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minisign-'));
  try {
    const pair = newKey();
    const signer = readSecretKey(pair.key);
    const file = path.join(dir, 'index.json');
    fs.writeFileSync(file, '{"schema_version":1,"packs":[]}\n');
    fs.writeFileSync(`${file}.minisig`, signer.sign(fs.readFileSync(file), 'index.json', 1_800_000_000));
    fs.writeFileSync(path.join(dir, 'key.pub'), pair.pub);
    const run = spawnSync('minisign', ['-V', '-H', '-p', path.join(dir, 'key.pub'), '-m', file], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    // A key minisign writes signs as ours reads it.
    // minisign 2 makes SLH-DSA keys unless asked for Ed25519 (-E), the
    // only kind Il Conto reads; 0.x knows only Ed25519 and has no -E.
    const help = spawnSync('minisign', ['-h'], { encoding: 'utf8' });
    const ed25519 = /^\s*-E\b/m.test(`${help.stdout}${help.stderr}`) ? ['-E'] : [];
    const gen = spawnSync('minisign', ['-G', ...ed25519, '-W', '-f', '-p', path.join(dir, 'm.pub'), '-s', path.join(dir, 'm.key')], { encoding: 'utf8' });
    assert.equal(gen.status, 0, gen.stderr);
    const theirs = readSecretKey(fs.readFileSync(path.join(dir, 'm.key'), 'utf8'));
    fs.writeFileSync(`${file}.minisig`, theirs.sign(fs.readFileSync(file), 'index.json', 1_800_000_000));
    const again = spawnSync('minisign', ['-V', '-H', '-p', path.join(dir, 'm.pub'), '-m', file], { encoding: 'utf8' });
    assert.equal(again.status, 0, again.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
