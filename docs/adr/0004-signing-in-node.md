# ADR-0004: Signing in Node

- Status: Accepted
- Date: 2026-12-01

## Context

Il Conto's refresh verifies `index.json.minisig`, a minisign **prehashed**
signature (the only kind it takes), against the repository's public key.
The extension already signs its catalogue in Node (its
`scripts/build-catalogue.mjs`, same author, same licence).

## Decision

1. `src/minisign.ts` ports that code: reading a minisign secret key
   (unencrypted, or scrypt-encrypted with a password), signing prehashed
   (BLAKE2b-512, Ed25519, the trusted comment `timestamp:<s>\tfile:index.json\thashed`),
   verifying, and making a new unencrypted key pair
   (`node src/main.ts new-key <path>`). Node's crypto does Ed25519 and
   BLAKE2b-512; `@noble/hashes` (MIT) gives BLAKE2b-256 for the key checksum
   and scrypt. minisign 0.12's unencrypted keys leave the checksum zero;
   they are taken, their public half still checked.
2. The run signs only after every check passed, verifies the signature it
   made, and checks the whole release as Il Conto's refresh would (paths,
   sizes, SHA-256, the signature) before it is published.
3. Tests sign with keys made at test time; when the `minisign` command is
   installed (CI installs it) they check that it accepts our signatures and
   that keys it makes sign here. No real key is ever committed (`*.key` is
   ignored).

## Consequences

- No signing binary on the runner. Since ADR-0009 the workflow holds the
  secret in a mode-600 temporary file for the run, deleted after.
