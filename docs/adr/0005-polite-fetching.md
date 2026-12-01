# ADR-0005: Polite fetching

- Status: Accepted
- Date: 2026-12-01

## Context

The run reads Wikidata (about 6,800 items for nine countries) and two files
from GitHub. Wikimedia's API rate limits (2026) allow 10 requests a minute to
a client without contact information in its User-Agent, 200 to one with a
compliant User-Agent, and ask clients to honour `Retry-After`. Wikidata's
`maxlag` refuses a request while its replicas lag; it also counts the query
service's lag (in minutes, shown as seconds / 60), which slows down edits
(they feed the query service) but which reads don't affect. On 2026-12-01
that lag stayed between 7 and 13 "seconds" for hours, so `maxlag=5` refused
every read.

## Decision

1. **The User-Agent** is `ilconto-merchants/0.1 (Il Conto merchant packs
   builder)`: the project only, never a person's name or address. Once the
   repository is public, `MERCHANTS_CONTACT_URL` (the workflow sets it to the
   repository's URL) adds its URL, which the policy asks for.
2. **One request at a time.** `wbgetentities` with 50 ids a request, labels,
   aliases and claims in the countries' languages (and `mul`), and
   `maxlag=5`. 6.5 s between requests without a contact URL (under 10 a
   minute), 1 s with one.
3. **Backing off**: HTTP 429 and 503 wait the `Retry-After` named (else 5 s,
   doubling), and so does a `maxlag` refusal, never less than the pause.
   Only when the query service's lag alone has refused 12 requests in a row
   do the reads go on with `maxlag` just above it, at most 15; the
   databases' own lag never raises it.
4. **One run, one read**: Wikidata's answers are kept in
   `work/wikidata-<day>.json`, written after every batch, so a second run
   the same day (or one that stopped) asks only what it lacks. The MCC list
   is kept by its pinned commit. NSI is read from the installed package.
5. No SPARQL: the online list names its items (ADR-0007).

## Consequences

- A weekly run takes about 15 to 40 minutes, mostly waiting, without a
  contact URL; a few minutes once published with one.
