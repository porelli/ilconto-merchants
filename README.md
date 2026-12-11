# ilconto-merchants

Builds [Il Conto](../ilconto)'s merchant packs: one file per country that
turns a card line (`SQ *BLUE BOTTLE 1234 VANCOUVER`, `WAL-MART #3051`) into a
payee and a kind of shop, so Il Conto can suggest a payee and a category
without anyone writing a rule. Il Conto's side is its ADR-1130 and its merchant
pack design (`docs/superpowers/specs/2026-11-29-merchant-pack-design.md`,
section 11 for this repository); this repository's own decisions are in
[docs/adr](docs/adr/README.md).

The packs come from public, open data only:

- the [Name Suggestion Index](https://github.com/osmlab/name-suggestion-index)'s
  curated brand files (BSD-3-Clause), at the release the lockfile pins, never
  the names it collects from OpenStreetMap (ADR-0002);
- [Wikidata](https://www.wikidata.org/)'s labels, aliases and official
  websites (CC0-1.0);
- the merchant category code list of
  [greggles/mcc-codes](https://github.com/greggles/mcc-codes) (public domain);
- Il Conto's own lists in [lists/](lists) (CC0-1.0): kinds of shop, NSI paths
  to kinds, MCC to kinds, each country's noise words and places, payment
  processors, the stoplist, online merchants and overrides.

Licences: the code is AGPL-3.0-or-later ([LICENSE](LICENSE)), the lists and
golden sets CC0-1.0 ([LICENSES/CC0-1.0.txt](LICENSES/CC0-1.0.txt)), the packs
`BSD-3-Clause AND CC0-1.0` with NSI's notice in each ([NOTICE](NOTICE)).

## Running it

Needs Node 24, and for the checks a build of the pinned Il Conto (Rust; the
first run builds it once from `../ilconto`).

```sh
npm ci
npm run typecheck
npm test                      # the Il Conto tests skip without its binary
scripts/ilconto-bin.sh        # builds (once) and prints the pinned Il Conto's binary
ILCONTO_BIN=$(scripts/ilconto-bin.sh) npm test
scripts/pin-ilconto.sh [commit]   # moves the pin to Il Conto's main (or a commit on it) and builds it

scripts/build.sh --out release [--previous <published release>] [--countries CA,US]
```

`scripts/build.sh` is the whole run (ADR-0001): it reads NSI from
`node_modules`, fetches Wikidata (politely: one request at a time, 50 items
each, `maxlag`, a User-Agent naming only the project, ADR-0005; kept in
`work/` for the day) and the MCC list, builds a pack per country (CA, US,
AU, NZ, IT, FR, DE, LU, GB), runs every pack through `ilconto plugin check`
and the golden sets through `ilconto merchants match`, applies the change
guard against `--previous`, and writes `release/`:

```
release/index.json            the signed index Il Conto's refresh reads
release/index.json.minisig    only when given the key
release/merchants/<cc>.json   the packs
release/report.json, report.md  sizes, golden results, what the guard held back
```

Exit codes: 0 ready, 1 a check failed (nothing to publish), 3 a pack was held
back by the change guard (more than 5% of its merchants lost or 15% changed:
its published version is kept; rerun with `--accept-large-change` once the
change is understood).

Other options: `--countries`, `--maxlag` (default 5), `--pause` (ms between
Wikidata requests, default 6500), `--work` (the cache), `--built-at`.
The cache is one file a day (`work/wikidata-<day>.json`, the day of
`--built-at`) for one set of languages: a run whose `--countries` need other
languages starts it again and replaces it, so give such a run its own
`--work`.
Environment: `ILCONTO_BIN`, `ILCONTO_REPO` (default `../ilconto`),
`NODE24` (a Node 24 bin directory), `MERCHANTS_MINISIGN_KEY` or
`MERCHANTS_MINISIGN_KEY_FILE` (signing; `MERCHANTS_MINISIGN_PASSWORD` for
an encrypted key), `MERCHANTS_REPOSITORY_URL` (the packs' `ilconto` source
URL, default this repository's) and `MERCHANTS_CONTACT_URL` (added to the
User-Agent; the workflow sets both to this repository's URL).

To try a release in Il Conto locally, copy `release/merchants/<cc>.json` into
the instance's packs directory (`<packs>/merchants/<cc>.json`), or run
`ilconto merchants match --pack release/merchants/ca.json lines.txt` on lines of
your own: it runs locally and sends nothing.

Checking a release as Il Conto's refresh would (paths, sizes, SHA-256, the
signature): `node src/main.ts verify release minisign.pub`. It prints the problems
and exits 1, or prints one line and exits 0: `verified: index and 9 packs, key
B5AB757C83A88E86`.

## The golden sets

`golden/<cc>.jsonl`: one synthetic line per object, written by hand in the
styles banks print, never a real statement line (ADR-0008):

```json
{"line": "WAL-MART #3051 TORONTO ON", "merchant": "walmart-q483551", "kind": "supermarket"}
{"line": "TARGET SAVINGS TRANSFER", "none": true}
{"line": "SHELL", "none": true, "card": false}
{"line": "EPICERIE DU COIN 0042", "mcc": "5411", "kind": "supermarket"}
{"line": "SHELL", "type": "XFER", "none": true}
```

`mcc` is the bank's merchant category code and `type` the transaction type
(an OFX `TRNTYPE`, a CAMT code, deciding whether it is a card line): each
line goes to `ilconto merchants match` as an import gives it.

Lines that cross a border (Il Conto ADR-1238) say where they were paid, and
`country` names the pack expected to know the shop:

```json
{"line": "CARREFOUR 1234 METZ", "place_country": "FR", "merchant": "carrefour-q217599", "country": "FR"}
{"line": "FARM BOY 1234 OTTAWA ON", "currency": "CAD", "merchant": "farm-boy-q5435469", "country": "CA"}
{"line": "BIOCOOP 0042 METZ FRA", "merchant": "biocoop-q2904039", "country": "FR"}
```

`place_country` is the merchant's country the bank states, `currency` the
currency charged (`account_currency` defaults to the golden file's
country's). Each file runs with its own country's pack first and every
other built pack "abroad", as an instance holding them all: a stated
country first, then the file's, then the guesses (every country using a
foreign currency, which must agree, and a country code ending the line),
a guess counting only on a strong match.

A `none` line that matches fails the run, as does a matched share below the
published release's. Misses are listed in `report.md`.

## Changing the lists

Edit `lists/*.json` (each says what it holds), run the tests and a build, and
read `report.md`: names several brands share (`collisions` in
`report.json`), noise words left out because they would cut a pack's own
names, online entries refused because their Wikidata item doesn't
name the brand. Fix a wrong match with `lists/overrides.json` and add the line
to the golden set. A wrong match reported from Il Conto arrives as an issue
with the merchant id and pack version, and a made-up description.

## Publishing

The packs are published weekly at
<https://porelli.github.io/ilconto-merchants/>, the address Il Conto compiles
in (`DEFAULT_MERCHANTS_URL`, with this repository's `minisign.pub` as
`DEFAULT_MERCHANTS_KEY`; Il Conto's ADR-1130). The workflow is
[`.github/workflows/build.yml`](.github/workflows/build.yml) (ADR-0009):

1. `checks`, on every push and pull request: typecheck and the tests, with
   the pinned Il Conto's checker built from its commit (checked out with the
   deploy key; a fork's pull request skips it with a notice).
2. `publish`, on main, Sundays at 03:10 UTC or by hand (Actions, Build, Run
   workflow; `accept_large_change` to let held-back packs through): stops at
   once if `MINISIGN_SECRET_KEY` is missing; writes the key to a mode-600
   temporary file and checks it is `minisign.pub`'s; reads back the
   published release and verifies it; runs `scripts/build.sh` (build, Il
   Conto's checker, the golden sets, the change guard, the signature);
   checks the release as Il Conto reads it and with `minisign -V -H`;
   deletes the key file; uploads `release/` as the Pages artifact, and opens
   an issue when the guard held a pack back.
3. `deploy`: the artifact to GitHub Pages.

Any failure publishes nothing: the site keeps the last release.

GitHub settings it needs: Pages built by GitHub Actions; an environment
`publish` (deployments from main only, no required reviewers: publishing is
automatic); the variables `ILCONTO_REPOSITORY` (`porelli/ilconto`) and
`MERCHANTS_SITE_URL`, and `ILCONTO_RUNNER` if the self-hosted pool is used;
the secrets `ILCONTO_DEPLOY_KEY` (a read-only deploy key on Il Conto's
repository) and `MINISIGN_SECRET_KEY`.

## The signing key

`MINISIGN_SECRET_KEY` is the text of the secret key file of an Ed25519
minisign key made without a password; its public half is `minisign.pub`
(key id `B5AB757C83A88E86`). Never commit the secret key (`*.key` is
ignored).

To rotate it (a suspected leak, or a planned change):

1. On a trusted machine: `minisign -G -E -W -p minisign.pub -s merchants.key`
   (minisign 2 needs `-E`: its default SLH-DSA keys are a format neither
   this repository nor Il Conto reads; minisign 0.x has no `-E` and makes
   Ed25519 keys), or `node src/main.ts new-key merchants`.
2. Il Conto first: set `DEFAULT_MERCHANTS_KEY` in
   `crates/datapacks/src/repositories.rs` to the new `minisign.pub`'s second
   line (and its test's pin), and release it. Instances trust only the key
   they were built with, so until they upgrade they keep the packs they
   have and refuse the newly signed index.
3. Here: commit the new `minisign.pub`, and replace the secret
   `MINISIGN_SECRET_KEY` with the new `merchants.key`'s whole text. The
   publish job refuses a secret that isn't `minisign.pub`'s, so the two go
   together. Run the workflow by hand and check the site's `index.json`.
4. Delete `merchants.key` from the machine once the secret is set (keep an
   offline copy only if you want to sign by hand).
