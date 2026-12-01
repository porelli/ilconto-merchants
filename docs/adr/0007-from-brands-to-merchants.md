# ADR-0007: From brands to merchants

- Status: Accepted
- Date: 2026-12-01

## Context

Design §11.2 step 2: NSI's paths become kinds of shop, aliases are filtered,
collisions resolved or left to Il Conto's matcher (§6.4), and a hand-kept
list adds online merchants NSI doesn't have (it lists places).

## Decision

1. **Kinds** (`lists/kinds.json`, 59): a key, a name with its article in
   English, French, Italian and German, and the category names households
   use, the likeliest first. Their order is the priority of a brand's main
   kind when NSI files it under several paths (a supermarket before a
   department store). `marketplace` is Il Conto's multi-purpose kind.
2. **NSI path to kind** (`lists/nsi-paths.json`): every brand path of the
   pinned release, or `null` for what card lines don't name (banks, ATMs,
   offices, public amenities). A path NSI adds is skipped and reported until
   it gets a line (a test fails on a pin that has one unmapped).
3. **One merchant per Wikidata item and country**: NSI's entries with the
   same `brand:wikidata` merge (names, kinds); an entry without one is its own
   merchant. Its id is the brand's slug and the item (`walmart-q483551`),
   else NSI's id, stable across builds.
4. **Names**, at most 20, in this order: NSI's brand and display name
   (kept as they are), then the other names in the country's languages and
   English: NSI's `brand:<lang>`, `name:<lang>`, `name` and match names, and
   Wikidata's labels and aliases (and `mul`). One per folded form. An alias is
   dropped when it is longer than 48 characters, has fewer than 3 Latin
   letters or only digits, is a stoplist word, a place or a noise word of the
   country, names a company's legal form (Inc, GmbH, S.p.A.), or is another
   item's brand.
5. **Short**: a brand with fewer than 4 letters or whose name is a common
   word of the country's languages (`lists/stoplist.json`: Target, Shell,
   Gap, Total) is `short`, so Il Conto matches it only as the whole cleaned
   line, on card lines.
6. **Websites**: Wikidata's official website (P856), the host without
   `www`.
7. **Noise and places** (`lists/countries.json`): a noise word that is a
   word of one of the pack's names is left out of that pack and reported,
   since Il Conto's matcher would cut the name. Places stay (amended
   2026-12-01): Il Conto's matcher tries a name before the trailing places
   go (its ADR-1130, amended 2026-12-01), so `AIR CANADA` and
   `PETRO-CANADA` stay whole without leaving `CANADA` out of the Canadian
   pack, and no shortened names are added for what places would leave. A
   website several brands share stays with each of them: the matcher takes
   the brand it spells (`amazon.com`, Amazon) and else lets the names
   decide.
8. **The online list** (`lists/online.json`): about 150 streaming,
   software, marketplace, ride, delivery, travel, telecom, utility, courier
   and transit merchants, each with its Wikidata item, kinds and countries.
   Its kinds come first when NSI has the item too. An entry whose item's
   labels don't name the brand (a wrong or reused id), or that redirects, is
   refused and reported.
9. **Processors** (`lists/processors.json`): Square, Toast, Shopify, PayPal,
   Zettle, SumUp, Google and others as processors; Apple's, Amazon's and
   Microsoft's own prefixes as merchants, kept only in packs that have the
   merchant.
10. **Overrides** (`lists/overrides.json`), by item or `nsi:<id>`, each with
    why: drop, rename, re-kind, mark short, add or drop names and websites.
11. **Collisions**: names several items share are listed in the report;
    Il Conto's matcher answers them (one kind, or nothing). An override
    resolves one when the report shows it matters.

## Consequences

- The packs are big but well inside Il Conto's limits (ADR-0008 records
  the sizes); the US pack is the largest.
