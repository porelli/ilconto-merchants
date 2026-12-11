# ADR-0001: A repository, a weekly workflow and a key of its own

- Status: Accepted
- Date: 2026-12-01
- Amended by [ADR-0009](0009-publishing-on-pages-and-the-signing-key.md) (publishing, the key's secret, no tags)

## Context

Il Conto's merchant pack design (§11, approved by the user on 2026-11-29)
puts the builder in its own public repository: its weekly job and signing
secret stay away from Il Conto's CI, it publishes data on its own schedule,
its key can only speak for merchant packs (Il Conto's
`RepositoryKind::Merchants`), and real brand names stay out of Il Conto,
which keeps synthetic fixtures only.

## Decision

1. **Node 24 and TypeScript, no build step** (the design's call: NSI and its
   location library are JavaScript). Node runs the `.ts` files itself (type
   stripping); `tsc --noEmit` checks the types; `node --test` runs the tests.
2. **One workflow, `.github/workflows/build.yml`.** `checks` on every push
   and pull request, without secrets: types, tests, and the pinned Il
   Conto's checker built from its commit. `publish` on main only, weekly
   (Sunday 03:10 UTC) or by hand: `scripts/build.sh`, then GitHub Pages and
   a `release-<date>` tag. Every job's `runs-on` reads `ILCONTO_RUNNER` as
   Il Conto's do (else `ubuntu-latest`), so it moves to the self-hosted pool
   with them.
3. **The key** is `MERCHANTS_MINISIGN_KEY` and its password
   `MERCHANTS_MINISIGN_PASSWORD`, repository secrets read only by `publish`,
   which runs only on main, never for a pull request, in the `publish`
   environment (required reviewers there). The public key is `minisign.pub`
   at the root (made when publishing) and compiled into Il Conto as
   `DEFAULT_MERCHANTS_KEY`.
4. **`scripts/build.sh` is the whole run by hand** on any build host, the
   same as the workflow's, and signs only when given the key. Its exit codes:
   0 ready, 1 a check failed (no index left, nothing to publish), 3 ready with
   packs the change guard held back (ADR-0008).
5. **Hosting**: a static site, the repository's GitHub Pages (any mirror
   works): `index.json`, `index.json.minisig`, `merchants/<cc>.json`, and the
   run's `report.json` and `report.md`, which Il Conto doesn't read. Release
   assets can't hold the `<type>/<id>.json` paths Il Conto's refresh needs.

## Consequences

- Nothing here runs on GitHub until the repository is published; the
  workflow is held to the design by `tests/workflow.test.ts`.
- Publishing needs the repository, its Pages site, the key, and the site's
  URL and public key compiled into Il Conto (README, "Publishing").
