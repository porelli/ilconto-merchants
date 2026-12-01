# ADR-0002: Sources pinned, and only their open parts

- Status: Accepted
- Date: 2026-12-01

## Context

The packs are `BSD-3-Clause AND CC0-1.0`. NSI is BSD-3-Clause for its
curated files, but it also publishes names collected from the OpenStreetMap
planet, which are ODbL (share-alike): reading them would put OpenStreetMap
data in the packs. Wikidata's structured data is CC0. The MCC list is in the
public domain. A build must be reproducible from what it pins.

## Decision

1. **NSI is a dependency** (`name-suggestion-index`, the exact version in
   `package.json` and `package-lock.json`, its release), and the builder
   reads **only** `dist/json/nsi.json` (the curated entries),
   `dist/json/featureCollection.json` (NSI's own areas, which locationSets
   name), `LICENSE.md` and `package.json`: `readNsiFile` refuses any other
   file, `dist/json/filtered/*` included (names filtered from the collected
   ones). The build stops if NSI's licence changes. Only the `brands/` tree
   is read.
2. **Wikidata** is read through `wbgetentities` for the items NSI and the
   online list name (labels, aliases, official website); no other property,
   and no text namespace (CC BY-SA).
3. **The MCC list** is read from greggles/mcc-codes at a pinned commit
   (`MCC_COMMIT`), only to check and expand the hand-kept code to kind map;
   no description is published.
4. **Il Conto's own lists** (`lists/`) and the golden sets are CC0-1.0; the
   code is AGPL-3.0-or-later. `NOTICE` carries NSI's notice, and every pack
   carries it in full in its `nsi` source.
5. **Moving a pin** is a reviewed change: the lockfile (`npm install
   name-suggestion-index@<version> --save-exact`), `MCC_COMMIT`, or
   `ilconto-pin.json` (ADR-0003). The change guard (ADR-0008) catches a
   release that changes too much.

## Consequences

- An NSI release is taken by a pull request moving the lockfile, not by the
  weekly run; Wikidata is read fresh each week.
