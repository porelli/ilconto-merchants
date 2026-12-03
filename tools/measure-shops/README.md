# measure-shops

Measures, on a household's own Il Conto, whether OpenStreetMap shops
would name its card transactions (Il Conto's design of 2026-12-03, part
B, ADR-1251, proposed), before anything is built. It reads through Il
Conto's API with a personal token, never the database, and prints
**aggregate numbers only**: counts and shares, never a transaction,
payee, amount, place or shop name. That output can be sent back.

Separately, it writes a **private sample** of at most 50 candidate
matches (date, description, place, amount, the shop proposed and its
OpenStreetMap link) to a local file, mode 600, for the household to
review on the server. Never send that file.

## What to copy

On the builder's machine, after the shops prototype ran
(`tools/shops-prototype/run-on-host.sh`):

```sh
tools/measure-shops/pack.sh          # writes out/measure-shops.tar.gz
```

The archive holds `measure_shops.py`, this README, `lists/processors.json`
and `lists/countries.json` (the cleaning's processors, noise words and
places, CC0) and `shops/ca-*.json` (OpenStreetMap data, ODbL 1.0, with
its NOTICE). Copy it to the server.

## Running it

Python 3.9 or newer, standard library only. Make a token in Il Conto
under Settings › Security › API tokens: scope **Read** (`ledger:read`)
only, **every account** you can see. Then, on the server:

```sh
tar xzf measure-shops.tar.gz && cd measure-shops
read -rs ILCONTO_TOKEN && export ILCONTO_TOKEN     # paste the token; not in the shell history
python3 measure_shops.py --server http://localhost:<port> --shops shops > shops-measure.json
unset ILCONTO_TOKEN
```

`--server` is the URL Il Conto answers on from the server (its own
address and port, or its public URL). Options: `--months 24` (the
period), `--sample shops-sample.json` (the private sample's path),
`--lists lists`. It only reads (`GET`), about one request per 500
transactions; revoke the token afterwards. Send back `shops-measure.json`;
keep `shops-sample.json`, review it there, and delete it when done.

## What it prints

One JSON object. Counts are transactions; `share_of_X` is a share of
the count of `X`, `spend_share_of_X` of their spend, in the currency of
most card lines (lines in other currencies are counted, not summed;
`card_in_other_currencies`). No amount is printed.

- **Card lines** (`card_transactions`): withdrawals that are not a
  transfer (no transfer, no "moved to an account outside Il Conto" mark)
  in a credit card or bank account, and any line with an MCC. The API
  doesn't give the source's transaction type, so a bank account's
  withdrawals include direct debits and bill payments.
  `card_by_account_kind` splits them.
- `with_mcc`, `with_place` (a place stated by the source, ADR-1243),
  `with_payee`.
- `no_payee_but_merchant_pack_suggestion`: no payee, but a merchant pack
  proposed one (a pending payee suggestion naming a brand or processor).
- `no_payee_no_merchant`: neither, the lines the shops stage is for;
  `..._with_mcc` and `..._with_place` among them.
- `of_those_with_place`: the place in another country (no shops file),
  the city not in the shops files, the city found (and how:
  `city_found_by`), and then `shop_candidate` (one shop), `kind_only`
  (several shops of one kind), `ambiguous`, `fuzzy_candidate_only`; the
  tiers and kinds of the candidates.
- `share_of_all_card_lines_given_a_shop`: the bottom line, by count and
  spend.
- `check_against_existing_payees`: the same matching on lines that
  already have a payee: how often the shop proposed agrees with the
  payee the household chose (`agrees`, `differs`; `_fuzzy` for the fuzzy
  pass). A precision check, names never printed.

## How it matches (design B5.6)

1. **The city**: the stated place's key (Il Conto's folding: NFKD,
   accents and case off, words of letters and digits) against every name
   of the shops files' cities (`name`, `name:en`, `name:fr`, `alt_name`,
   `official_name`, `short_name`, the `addr:city` spellings), exactly;
   else, for a place of 8 letters or more (`cut`), the one name it
   starts, or the shortest when every other name it starts begins with
   that one (`NORTH VANCOUV`: North Vancouver the city and the district,
   and an `addr:city` "North Vancouver City", all tried). Then, counted apart, the same after cutting one
   trailing province or country code (`VANCOUVER BC`): B5.6 doesn't do
   this. The place's country is the stated `place_country`, else the
   account's, else the files' (CA).
2. **The line** (the original description) cleaned as the merchant
   matcher cleans it: processors at the start (`SQ *`, `TST*`, from
   `lists/processors.json`), store numbers and words with digits (unless
   a shop's name has them), the country's noise words; then each form as
   its trailing places go, longest first (the country's places, and the
   stated place). Websites aren't read.
3. **Within the city**, Il Conto's tiers, strongest first: exact (a form
   is a shop's whole name; names under 4 letters only so), prefix (the
   line's first words are a whole name), compact (the letters of the
   first words without spaces), cut short (12 letters or more, the start
   of exactly one name). One shop: a candidate; several of one brand
   item: that one; several of one kind: the kind alone; else ambiguous.
   Two cities of one name (two provinces): both tried, a shop in only
   one decides.
4. **The fuzzy pass, not in B5.6**, counted apart: when no tier found
   anything, the city's shop nearest the cleaned words by
   **Jaro-Winkler** (prefix scale 0.1, up to 4 letters), at least 0.92
   and 0.03 above the next different name.

Chains with three shops or more in a file are listed by city only (B5.3,
no name): in Il Conto their names come from the merchant pack, so such a
line is already counted under the merchant pack's suggestion or not at
all.

## Tests

```sh
python3 -m unittest discover -s tools/measure-shops/tests
```

Against a mock Il Conto and made-up shops and lines: the counts, that
the output holds no description, place, amount, shop or payee name, and
that the sample is mode 600.
