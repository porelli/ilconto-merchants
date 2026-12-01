# ADR-0006: Which countries a brand is in

- Status: Accepted
- Date: 2026-12-01

## Context

Each NSI entry has a `locationSet`: includes and excludes of country and
region codes (`ca`, `001`, `150`, `eu`, `gb-eng`), points with a radius, and
NSI's own areas (`us-tx.geojson`). A country's pack holds the brands whose
set reaches it, worldwide and regional ones included (design §11.2).

## Decision

With NSI's own libraries, `@rapideditor/location-conflation` (validates the
sets, resolves NSI's areas) and `@rapideditor/country-coder` (borders and
regions), both ISC:

- a code reaches the countries in it, the country it is part of, and a
  country one of whose parts is in it (France's metropolitan part is in
  Europe; its overseas departments aren't);
- a point reaches the country it is in;
- an area reaches the countries a 12 x 12 grid of points inside it falls in
  (a vertex when the area is smaller than a cell), so a Texan chain is in
  the US pack and a border town's in both;
- an exclude takes a country out only when it covers all of it: its own
  code, or a region the country (or its capital) is in. An excluded part
  (`ca-qc.geojson`) leaves the brand in: the pack names brands, not
  branches.

A set the library refuses is skipped and named in the report.

## Consequences

- A brand of one province or state is in that country's pack, at the cost
  of a few names a household elsewhere in the country never sees.
