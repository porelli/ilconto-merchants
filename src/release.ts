// SPDX-License-Identifier: AGPL-3.0-or-later
// The release folder, in the repository format Il Conto's refresh reads
// (ADR-0096; crates/datapacks/src/refresh.rs at the pin):
//
//   index.json            every pack: type, id, version, schema_version, path, sha256, size
//   index.json.minisig    minisign's prehashed signature of index.json (when given the key)
//   merchants/<cc>.json   one pack per country
//   report.json           the run's report (sizes, golden shares, the guard); not read by Il Conto
//
// A pack whose content didn't change keeps its version and its bytes, so
// instances download only the index most weeks (design §10). A changed
// one gets `YYYY.M.patch`. The change guard (design §11.2 step 4) holds
// back a pack that lost more than 5% of its merchants or changed more than
// 15% of them, unless the run accepts large changes: the previous pack
// stays published.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { Merchant, Pack } from './build.ts';
import { publicKeyId, type Signer, verify } from './minisign.ts';

export const INDEX = 'index.json';
export const SIGNATURE = 'index.json.minisig';
/** Il Conto's limits on what it fetches. */
export const MAX_PACK_BYTES = 4 * 1024 * 1024;
export const MAX_INDEX_BYTES = 1024 * 1024;
export const LOST_LIMIT = 0.05;
export const CHANGED_LIMIT = 0.15;

export interface IndexEntry {
  type: string;
  id: string;
  version: string;
  schema_version: number;
  path: string;
  sha256: string;
  size: number;
}

export interface Previous {
  packs: Map<string, { pack: Pack; bytes: Buffer }>;
  report?: { golden?: Record<string, { share: number }> };
}

/** The release at `dir` (a folder holding a previous release), or none. */
export function readPrevious(dir: string | undefined): Previous {
  const out: Previous = { packs: new Map() };
  if (dir === undefined || !fs.existsSync(path.join(dir, INDEX))) return out;
  const index = JSON.parse(fs.readFileSync(path.join(dir, INDEX), 'utf8')) as { packs: IndexEntry[] };
  for (const entry of index.packs) {
    if (entry.type !== 'merchants') continue;
    const bytes = fs.readFileSync(path.join(dir, entry.path));
    out.packs.set(entry.id.toUpperCase(), { pack: JSON.parse(bytes.toString('utf8')) as Pack, bytes });
  }
  const report = path.join(dir, 'report.json');
  if (fs.existsSync(report)) out.report = JSON.parse(fs.readFileSync(report, 'utf8')) as Previous['report'];
  return out;
}

/** The pack's bytes as published: compact JSON, one line, a final newline. */
export function packBytes(pack: Pack): Buffer {
  return Buffer.from(`${JSON.stringify(pack)}\n`);
}

/** What a pack says, without when it was built or its version: equal when nothing changed. */
export function content(pack: Pack): string {
  const { version: _v, built: _b, ...rest } = pack;
  return JSON.stringify(rest);
}

/** The version after `previous` for a change made at `at`: `YYYY.M.patch`. */
export function nextVersion(previous: string | undefined, at: Date): string {
  const year = at.getUTCFullYear();
  const month = at.getUTCMonth() + 1;
  const [py, pm, pp] = (previous ?? '').split('.').map(Number);
  if (py === year && pm === month && pp !== undefined && Number.isInteger(pp)) return `${year}.${month}.${pp + 1}`;
  return `${year}.${month}.0`;
}

export interface Change {
  previous: number;
  now: number;
  added: string[];
  removed: string[];
  changed: string[];
  /** Share of the previous merchants gone. */
  lost: number;
  /** Share of the previous count added, removed or changed. */
  churn: number;
}

export function diff(before: Merchant[], after: Merchant[]): Change {
  const old = new Map(before.map((m) => [m.id, JSON.stringify(m)]));
  const now = new Map(after.map((m) => [m.id, JSON.stringify(m)]));
  const added = [...now.keys()].filter((id) => !old.has(id));
  const removed = [...old.keys()].filter((id) => !now.has(id));
  const changed = [...now.keys()].filter((id) => old.has(id) && old.get(id) !== now.get(id));
  const base = Math.max(before.length, 1);
  return {
    previous: before.length,
    now: after.length,
    added,
    removed,
    changed,
    lost: removed.length / base,
    churn: (added.length + removed.length + changed.length) / base,
  };
}

/** Why the guard holds a change back, or null. */
export function guard(change: Change): string | null {
  if (change.previous === 0) return null;
  if (change.lost > LOST_LIMIT) return `loses ${(change.lost * 100).toFixed(1)}% of its merchants (more than ${LOST_LIMIT * 100}%)`;
  if (change.churn > CHANGED_LIMIT) return `changes ${(change.churn * 100).toFixed(1)}% of its merchants (more than ${CHANGED_LIMIT * 100}%)`;
  return null;
}

export interface Placed {
  country: string;
  bytes: Buffer;
  pack: Pack;
  status: 'new' | 'changed' | 'unchanged' | 'held back';
  change?: Change;
  held?: string;
}

/** Each pack's version and bytes against the previous release. */
export function place(packs: Map<string, Pack>, previous: Previous, at: Date, acceptLargeChange: boolean): Placed[] {
  const out: Placed[] = [];
  for (const [cc, fresh] of packs) {
    const before = previous.packs.get(cc);
    if (before === undefined) {
      const pack = { ...fresh, version: nextVersion(undefined, at) };
      out.push({ country: cc, pack, bytes: packBytes(pack), status: 'new' });
      continue;
    }
    if (content(before.pack) === content(fresh)) {
      out.push({ country: cc, pack: before.pack, bytes: before.bytes, status: 'unchanged' });
      continue;
    }
    const change = diff(before.pack.merchants, fresh.merchants);
    const held = guard(change);
    if (held !== null && !acceptLargeChange) {
      out.push({ country: cc, pack: before.pack, bytes: before.bytes, status: 'held back', change, held });
      continue;
    }
    const pack = { ...fresh, version: nextVersion(before.pack.version, at) };
    out.push({ country: cc, pack, bytes: packBytes(pack), status: 'changed', change });
  }
  return out;
}

export const sha256 = (bytes: Uint8Array): string => crypto.createHash('sha256').update(bytes).digest('hex');

/** index.json's bytes for `placed`. */
export function indexBytes(placed: Placed[]): Buffer {
  const packs: IndexEntry[] = placed
    .map((p) => ({
      type: 'merchants',
      id: p.pack.id,
      version: p.pack.version,
      schema_version: p.pack.schema_version,
      path: `merchants/${p.pack.id}.json`,
      sha256: sha256(p.bytes),
      size: p.bytes.length,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return Buffer.from(`${JSON.stringify({ schema_version: 1, packs }, null, 2)}\n`);
}

/** Writes the packs and the index into `out` (new or empty). */
export function writeRelease(out: string, placed: Placed[]): void {
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Error(`${out} is not empty`);
  fs.mkdirSync(path.join(out, 'merchants'), { recursive: true });
  for (const p of placed) {
    if (p.bytes.length > MAX_PACK_BYTES) throw new Error(`merchants/${p.pack.id}.json is ${p.bytes.length} bytes, over Il Conto's ${MAX_PACK_BYTES}`);
    fs.writeFileSync(path.join(out, 'merchants', `${p.pack.id}.json`), p.bytes);
  }
  fs.writeFileSync(path.join(out, INDEX), indexBytes(placed));
}

/** Signs `out`'s index.json into index.json.minisig, checking the signature first. */
export function signRelease(out: string, signer: Signer, seconds: number): void {
  const index = fs.readFileSync(path.join(out, INDEX));
  const signature = signer.sign(index, INDEX, seconds);
  if (!verify(index, signature, signer.publicKey)) throw new Error('the index signature does not verify');
  fs.writeFileSync(path.join(out, SIGNATURE), signature);
}

/**
 * What `verify` prints once the release at `dir` checked out with
 * `publicKey`: its index, how many packs it lists, and the key's id.
 */
export function verifiedLine(dir: string, publicKey: string): string {
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, INDEX), 'utf8')) as { packs: IndexEntry[] };
  const count = parsed.packs.length;
  return `verified: index and ${count} ${count === 1 ? 'pack' : 'packs'}, key ${publicKeyId(publicKey) ?? 'unknown'}`;
}

/**
 * Every problem of the release at `dir` as Il Conto's refresh would see
 * it: the index's shape and limits, each pack's path, size and SHA-256,
 * and, given the public key, the signature.
 */
export function checkRelease(dir: string, publicKey?: string): string[] {
  const problems: string[] = [];
  const index = fs.readFileSync(path.join(dir, INDEX));
  if (index.length > MAX_INDEX_BYTES) problems.push(`index.json is over ${MAX_INDEX_BYTES} bytes`);
  const parsed = JSON.parse(index.toString('utf8')) as { schema_version: number; packs: IndexEntry[] };
  if (parsed.schema_version !== 1) problems.push('index.json: schema_version is not 1');
  for (const entry of parsed.packs) {
    const where = `index.json ${entry.type}/${entry.id}`;
    if (entry.path !== `${entry.type}/${entry.id}.json`) problems.push(`${where}: path ${entry.path} is not <type>/<id>.json`);
    if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(entry.version)) problems.push(`${where}: ${entry.version} is not a version`);
    const file = path.join(dir, entry.path);
    if (!fs.existsSync(file)) {
      problems.push(`${where}: ${entry.path} is missing`);
      continue;
    }
    const bytes = fs.readFileSync(file);
    if (bytes.length !== entry.size) problems.push(`${where}: size ${entry.size}, the file ${bytes.length}`);
    if (bytes.length > MAX_PACK_BYTES) problems.push(`${where}: over ${MAX_PACK_BYTES} bytes`);
    if (sha256(bytes) !== entry.sha256) problems.push(`${where}: its SHA-256 isn't the file's`);
    const pack = JSON.parse(bytes.toString('utf8')) as Pack;
    if (pack.version !== entry.version || pack.id !== entry.id) problems.push(`${where}: the file is ${pack.id}@${pack.version}`);
  }
  if (publicKey !== undefined) {
    const sig = path.join(dir, SIGNATURE);
    if (!fs.existsSync(sig)) problems.push('index.json.minisig is missing');
    else if (!verify(index, fs.readFileSync(sig, 'utf8'), publicKey)) problems.push("index.json.minisig doesn't verify with the public key");
  }
  return problems;
}
