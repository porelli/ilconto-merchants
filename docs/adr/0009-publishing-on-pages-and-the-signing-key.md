# ADR-0009: Publishing on Pages, and the signing key

- Status: Accepted
- Date: 2026-12-11
- Amends [ADR-0001](0001-a-repository-a-weekly-workflow-and-a-key-of-its-own.md) (decisions 2 and 3)

## Context

The repository is public at `https://github.com/porelli/ilconto-merchants`
(an operator mirrors the user's commits there; nothing is pushed from a
workflow). Il Conto compiles in the site's address and the public key
(its ADR-1130, amended 2026-12-11). The user wants publishing automatic,
with no one approving each weekly run. Il Conto, whose pinned commit
builds the checker, is a private repository.

## Decision

1. **The site** is the repository's GitHub Pages,
   `https://porelli.github.io/ilconto-merchants/` (the variable
   `MERCHANTS_SITE_URL`), built from GitHub Actions. It holds `release/`
   as is: `index.json`, `index.json.minisig`, `merchants/<cc>.json` (the
   paths Il Conto's refresh joins to the address) and `report.json`,
   `report.md`.
2. **One workflow, `.github/workflows/build.yml`, three jobs.** `checks` on
   every push and pull request. `publish` on main only (the schedule,
   Sunday 03:10 UTC, or by hand), in the environment `publish` (no
   required reviewers, deployments from main only): it fails at once,
   with an error naming the secret, when `MINISIGN_SECRET_KEY` is missing,
   then builds, runs the golden sets and the change guard, signs, checks
   the release as Il Conto reads it and with the `minisign` command, and
   uploads it as the Pages artifact. `deploy` (environment `github-pages`,
   the only job with `pages: write` and `id-token: write`, concurrency
   group `pages`) deploys it. A failed step anywhere publishes nothing;
   the site keeps the last release. No `release-<date>` tags: the mirror
   owns the repository's refs.
3. **The key** is the secret `MINISIGN_SECRET_KEY`: the text of an
   unencrypted Ed25519 minisign secret key (`minisign -G -W`; minisign 2
   needs `-E`, its default SLH-DSA keys being a format neither this
   repository nor Il Conto's verifier reads). No password secret. The job
   writes it to a file of mode 600 under the runner's temporary folder,
   checks that its public half is `minisign.pub`, signs from it in Node
   (ADR-0004, classic prehashed Ed25519 signatures), and deletes the file
   whatever happened. `minisign.pub` (key id `B5AB757C83A88E86`) is
   committed and is Il Conto's `DEFAULT_MERCHANTS_KEY`.
4. **Il Conto's checkout** uses the read-only deploy key
   `ILCONTO_DEPLOY_KEY` on `ILCONTO_REPOSITORY` (`porelli/ilconto`),
   without persisting credentials. A pull request from a fork gets no
   secrets: `checks` then skips Il Conto with a notice and runs the tests
   that don't need its binary.
5. **The packs' `ilconto` source and the User-Agent's contact** are the
   repository's URL (`MERCHANTS_REPOSITORY_URL`, `MERCHANTS_CONTACT_URL`).

## Consequences

- Rotating the key needs a new Il Conto build: an instance trusts only
  the key it was compiled with (or its operator's `[merchants]
  repository_key`). The README's "The signing key" gives the steps.
- A wrong or missing key stops the run before anything is built; a key
  that isn't `minisign.pub`'s stops it before anything is published.
