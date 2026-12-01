# ADR-0008: Versions, the change guard and the golden sets

- Status: Accepted
- Date: 2026-12-01

## Context

Design §10 and §11.2 step 4: packs are published only when their content
changed, versioned `YYYY.MM.patch`; a pack losing more than 5% of its
merchants or changing more than 15% is not published by itself (vandalism in
NSI or Wikidata must not reach instances); the golden sets fail a build when
a must-not-match line matches or the matched share falls below the last
release's.

## Decision

1. **Versions** are `YYYY.M.patch` (`2026.12.0`, `2027.1.3`; semver has no
   leading zeros), the patch counting changes within the month. A pack whose
   content (all but `version` and `built`) didn't change keeps its version
   and its bytes, so its SHA-256 in the index doesn't move.
2. **The change guard** compares each pack's merchants with the published
   one: lost = removed / previous count; changed = (added + removed +
   changed) / previous count. Over 5% lost or 15% changed, the pack is held
   back: its published version stays in the index, the run exits 3, and the
   workflow opens an issue with the report (`report.md`: what was removed,
   added and changed). A maintainer's manual run with `accept_large_change`
   publishes it. A first release has nothing to compare with.
3. **The golden sets** (`golden/<cc>.jsonl`, CC0-1.0): synthetic lines
   written by hand in the styles banks print (`SQ *`, `#store`, `CB ... DATE
   CITY`, `KARTENZAHLUNG`, `PAGAMENTO POS`, `EFTPOS`), never real statement
   lines, each expecting a merchant id and kind, a kind alone, or `none`.
   They run through Il Conto's matcher (ADR-0003). Any `none` that matches
   fails the run; so does a matched share below the published release's
   (read from its `report.json`). A miss doesn't fail by itself: the report
   lists them, so the share only goes up.
4. **Failed runs publish nothing**: no signature is made and the index is
   removed.

## Consequences

- Most weeks only the index changes (its signature's timestamp); instances
  download it and nothing else.
