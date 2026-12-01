# ADR-0003: Il Conto's own checker and matcher, pinned

- Status: Accepted
- Date: 2026-12-01

## Context

The design gives Il Conto the authority on the format and on matching:
there is one matcher, Il Conto's. Reimplementing its checks or its matcher
here would let the two drift.

## Decision

1. **`ilconto-pin.json`** names the Il Conto commit whose binary the packs
   are tested with, and the features to build (`cli,plugins`: the command
   line and `ilconto plugin check`).
2. **`scripts/ilconto-bin.sh`** prints that binary: `ILCONTO_BIN` when set
   (CI's, a build host's), else a cached build, else it builds one from the
   pinned commit's tree read from an Il Conto checkout with `git archive`
   (the checkout is only read), a debug build of the server's command line
   alone (`cargo build -p ilconto-server --bin ilconto --no-default-features
   --features cli,plugins`), niced, four jobs by default.
3. **Every pack** goes through `ilconto plugin check` as the server reads a
   pack directory (`merchants/<cc>.json`), and **every golden line** through
   `ilconto merchants match --json` (`--not-card` for lines that aren't card
   payments). The builder only folds text as the matcher does
   (`src/text.ts`) to filter what would confuse it; it never decides a match.
4. Il Conto runs with an empty home and no configuration of the person's.

## Consequences

- A change of Il Conto's format or matcher reaches the packs by moving the
  pin, and the golden sets show what it changed.
- The first build on a host takes some minutes; later runs use the cache.
