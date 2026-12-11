// SPDX-License-Identifier: AGPL-3.0-or-later
// minisign keys and prehashed signatures, in Node (ADR-0004): the same
// files `minisign -G` and `minisign -S -H` write, and the only signature
// kind Il Conto's refresh takes (`minisign-verify`, prehashed). Ported from
// the extension's scripts/build-catalogue.mjs (same author, same licence),
// so signing needs no binary on the runner. Tests check the signatures
// with the `minisign` command when it is installed.

import crypto from 'node:crypto';

import { blake2b } from '@noble/hashes/blake2.js';
import { scrypt } from '@noble/hashes/scrypt.js';

const ALG = Buffer.from('Ed');
const KDF_NONE = Buffer.from([0, 0]);
const KDF_SCRYPT = Buffer.from('Sc');
const CHK = Buffer.from('B2');
/** Ed25519's PKCS #8 prefix: the 32-byte seed follows. */
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
/** A key id as minisign prints it: its 8 bytes as a little-endian number, in hex. */
const keyIdText = (bytes: Uint8Array): string => Buffer.from(bytes).reverse().toString('hex').toUpperCase();
/** minisign's key checksum: BLAKE2b-256 of the algorithm, the key id and the secret key. */
const checksum = (keyId: Uint8Array, sk: Uint8Array): Buffer =>
  Buffer.from(blake2b(Buffer.concat([ALG, keyId, sk]), { dkLen: 32 }));

/** libsodium's scrypt parameters for an opslimit and memlimit, as minisign picks them. */
export function scryptParams(opslimit: number, memlimit: number): { N: number; r: number; p: number } {
  const ops = Math.max(32768, opslimit);
  const r = 8;
  let p: number;
  let log2 = 1;
  const grow = (maxN: number): void => {
    while (log2 < 63 && 2 ** log2 <= maxN / 2) log2 += 1;
  };
  if (ops < Math.floor(memlimit / 32)) {
    p = 1;
    grow(Math.floor(ops / (r * 4)));
  } else {
    grow(Math.floor(memlimit / (r * 128)));
    p = Math.floor(Math.min(0x3fffffff, Math.floor(Math.floor(ops / 4) / 2 ** log2)) / r);
  }
  return { N: 2 ** log2, r, p };
}

export interface Signer {
  keyId: string;
  /** The public key's base64 line, as Il Conto's `DEFAULT_MERCHANTS_KEY` takes it. */
  publicKey: string;
  /** minisign's prehashed signature file for `data` named `file`, at `seconds`. */
  sign(data: Uint8Array, file: string, seconds: number): string;
}

/**
 * The minisign secret key file `text` (its base64 line, or the whole file),
 * decrypted with `password` when it is encrypted.
 */
export function readSecretKey(text: string, password = ''): Signer {
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('untrusted comment:'));
  const only = lines.length === 1 ? (lines[0] ?? '') : '';
  const bytes = /^[A-Za-z0-9+/]+={0,2}$/.test(only) ? Buffer.from(only, 'base64') : Buffer.alloc(0);
  if (bytes.length !== 158 || !bytes.subarray(0, 2).equals(ALG) || !bytes.subarray(4, 6).equals(CHK)) {
    throw new Error("MERCHANTS_MINISIGN_KEY isn't a minisign secret key (minisign -G's .key file)");
  }
  const kdf = bytes.subarray(2, 4);
  // keynum_sk: the key id (8 bytes), the secret key (64) and their checksum (32).
  const keynum = Buffer.from(bytes.subarray(54, 158));
  if (kdf.equals(KDF_SCRYPT)) {
    const { N, r, p } = scryptParams(Number(bytes.readBigUInt64LE(38)), Number(bytes.readBigUInt64LE(46)));
    const stream = scrypt(Buffer.from(password), bytes.subarray(6, 38), { N, r, p, dkLen: keynum.length, maxmem: 2 ** 31 });
    for (let i = 0; i < keynum.length; i += 1) keynum[i] = (keynum[i] ?? 0) ^ (stream[i] ?? 0);
  } else if (!kdf.equals(KDF_NONE)) {
    throw new Error("MERCHANTS_MINISIGN_KEY's key is encrypted in a way minisign doesn't write");
  }
  const keyId = keynum.subarray(0, 8);
  const sk = keynum.subarray(8, 72);
  // minisign 0.12's unencrypted keys (`-W`) leave the checksum zero; the
  // public half is still checked below.
  const unchecked = kdf.equals(KDF_NONE) && keynum.subarray(72).every((b) => b === 0);
  if (!unchecked && !checksum(keyId, sk).equals(keynum.subarray(72))) {
    throw new Error("MERCHANTS_MINISIGN_KEY doesn't open: a wrong MERCHANTS_MINISIGN_PASSWORD, or a damaged key");
  }
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([PKCS8, sk.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
  const raw = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);
  if (!raw.equals(sk.subarray(32))) throw new Error("MERCHANTS_MINISIGN_KEY's public half isn't its secret key's");
  return {
    keyId: keyIdText(keyId),
    publicKey: b64(Buffer.concat([ALG, keyId, raw])),
    sign(data, file, seconds) {
      const trusted = `timestamp:${seconds}\tfile:${file}\thashed`;
      const signature = crypto.sign(null, crypto.createHash('blake2b512').update(data).digest(), privateKey);
      const global = crypto.sign(null, Buffer.concat([signature, Buffer.from(trusted)]), privateKey);
      return `untrusted comment: signature from minisign secret key\n${b64(Buffer.concat([Buffer.from('ED'), keyId, signature]))}\ntrusted comment: ${trusted}\n${b64(global)}\n`;
    },
  };
}

/** A new unencrypted key pair, as `minisign -G -W` writes it: the files' text. */
export function newKey(random: (n: number) => Buffer = crypto.randomBytes): { key: string; pub: string } {
  const keyId = random(8);
  const seed = random(32);
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: 'der', type: 'pkcs8' });
  const raw = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);
  const sk = Buffer.concat([seed, raw]);
  const box = Buffer.concat([ALG, KDF_NONE, CHK, Buffer.alloc(32), Buffer.alloc(16), keyId, sk, checksum(keyId, sk)]);
  const id = keyIdText(keyId);
  return {
    key: `untrusted comment: minisign secret key ${id}\n${b64(box)}\n`,
    pub: `untrusted comment: minisign public key ${id}\n${b64(Buffer.concat([ALG, keyId, raw]))}\n`,
  };
}

/**
 * Whether `signature` (a minisign signature file) is a prehashed signature
 * of `data` by the public key `publicKey` (its base64 line), trusted
 * comment included: what Il Conto's refresh checks.
 */
/** The key id of a public key's base64 line, as minisign prints it; `null` for a line that isn't one. */
export function publicKeyId(publicKey: string): string | null {
  const pk = Buffer.from(publicKey.trim(), 'base64');
  if (pk.length !== 42 || !pk.subarray(0, 2).equals(ALG)) return null;
  return keyIdText(pk.subarray(2, 10));
}

export function verify(data: Uint8Array, signature: string, publicKey: string): boolean {
  const pk = Buffer.from(publicKey.trim(), 'base64');
  const lines = signature.split('\n');
  const sig = Buffer.from(lines[1] ?? '', 'base64');
  const trusted = (lines[2] ?? '').replace(/^trusted comment: /, '');
  const global = Buffer.from(lines[3] ?? '', 'base64');
  if (pk.length !== 42 || sig.length !== 74 || !sig.subarray(0, 2).equals(Buffer.from('ED'))) return false;
  if (!sig.subarray(2, 10).equals(pk.subarray(2, 10))) return false;
  const key = crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pk.subarray(10)]),
    format: 'der',
    type: 'spki',
  });
  const prehash = crypto.createHash('blake2b512').update(data).digest();
  return (
    crypto.verify(null, prehash, key, sig.subarray(10)) &&
    crypto.verify(null, Buffer.concat([sig.subarray(10), Buffer.from(trusted)]), key, global)
  );
}
