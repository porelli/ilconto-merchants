// SPDX-License-Identifier: AGPL-3.0-or-later
// Il Conto's own lists (lists/*.json, CC0-1.0), read and checked: every
// kind they name exists, every country is one we build, every Wikidata id
// looks like one. A list that doesn't hold stops the build before anything
// is fetched.

import fs from 'node:fs';
import path from 'node:path';

import { SLUG } from './text.ts';

export interface KindList {
  key: string;
  name: Record<string, string>;
  categories: Record<string, string[]>;
}

export interface CountryList {
  languages: string[];
  noise: string[];
  places: string[];
}

export interface ProcessorList {
  prefix: string;
  name?: string;
  wikidata?: string;
  role: 'processor' | 'merchant';
  countries?: string[];
}

export interface OnlineEntry {
  /** What the brand is called: the Wikidata label must agree. */
  brand: string;
  wikidata: string;
  kinds: string[];
  /** Upper-case codes, or `*` for every country built. */
  countries: string[];
  /** Names banks print that Wikidata lacks. */
  names?: string[];
  /** Websites banks print that Wikidata lacks (`netflix.com`). */
  domains?: string[];
}

export interface Override {
  /** Leave it out (of `countries`, or everywhere). */
  drop?: boolean;
  countries?: string[];
  brand?: string;
  kinds?: string[];
  short?: boolean;
  add_names?: string[];
  drop_names?: string[];
  add_domains?: string[];
  /** Another item of the same brand (Walmart's fuel stations): its names and kinds join that merchant's where both are in a pack. */
  merge_into?: string;
  why: string;
}

export interface Lists {
  kinds: KindList[];
  nsiPaths: Record<string, string | null>;
  mcc: { ranges: { from: string; to: string; kind: string; irs: string }[]; codes: Record<string, string> };
  globalNoise: string[];
  countries: Record<string, CountryList>;
  processors: ProcessorList[];
  stoplist: Record<string, string[]>;
  online: OnlineEntry[];
  /** By Wikidata id (`Q483551`) or NSI id (`nsi:aldi-d9b2c4`). */
  overrides: Record<string, Override>;
}

const read = (dir: string, file: string): unknown => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
export const QID = /^Q[1-9][0-9]*$/;

export function readLists(dir: string): Lists {
  const kinds = (read(dir, 'kinds.json') as { kinds: KindList[] }).kinds;
  const countries = read(dir, 'countries.json') as { global: { noise: string[] }; countries: Record<string, CountryList> };
  const lists: Lists = {
    kinds,
    nsiPaths: (read(dir, 'nsi-paths.json') as { paths: Record<string, string | null> }).paths,
    mcc: read(dir, 'mcc-kinds.json') as Lists['mcc'],
    globalNoise: countries.global.noise,
    countries: countries.countries,
    processors: (read(dir, 'processors.json') as { processors: ProcessorList[] }).processors,
    stoplist: Object.fromEntries(
      Object.entries(read(dir, 'stoplist.json') as Record<string, unknown>).filter(([k]) => k !== 'comment'),
    ) as Record<string, string[]>,
    online: (read(dir, 'online.json') as { merchants: OnlineEntry[] }).merchants,
    overrides: (read(dir, 'overrides.json') as { merchants: Record<string, Override> }).merchants,
  };
  const problems = checkLists(lists);
  if (problems.length > 0) throw new Error(`lists/ doesn't hold:\n- ${problems.join('\n- ')}`);
  return lists;
}

/** Every problem of `lists`, each with where it is. */
export function checkLists(lists: Lists): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const kind of lists.kinds) {
    if (!SLUG.test(kind.key)) problems.push(`kinds: ${kind.key} is not a slug`);
    if (keys.has(kind.key)) problems.push(`kinds: ${kind.key} twice`);
    keys.add(kind.key);
    if (kind.name.en === undefined) problems.push(`kinds.${kind.key}: no English name`);
  }
  if (!keys.has('marketplace')) problems.push("kinds: Il Conto's multi-purpose kind `marketplace` is missing");
  const kindOk = (where: string, kind: string): void => {
    if (!keys.has(kind)) problems.push(`${where}: unknown kind ${kind}`);
  };
  for (const [p, kind] of Object.entries(lists.nsiPaths)) if (kind !== null) kindOk(`nsi-paths.${p}`, kind);
  for (const [code, kind] of Object.entries(lists.mcc.codes)) {
    if (!/^[0-9]{4}$/.test(code)) problems.push(`mcc-kinds: ${code} is not four digits`);
    kindOk(`mcc-kinds.${code}`, kind);
  }
  for (const range of lists.mcc.ranges) kindOk(`mcc-kinds ${range.from}-${range.to}`, range.kind);
  const built = new Set(Object.keys(lists.countries));
  for (const [cc, country] of Object.entries(lists.countries)) {
    if (!/^[A-Z]{2}$/.test(cc)) problems.push(`countries: ${cc} is not an upper-case ISO code`);
    if (country.languages.length === 0) problems.push(`countries.${cc}: no language`);
  }
  const countriesOk = (where: string, list: string[] | undefined): void => {
    for (const cc of list ?? []) if (cc !== '*' && !built.has(cc)) problems.push(`${where}: ${cc} is not a country built`);
  };
  for (const [i, p] of lists.processors.entries()) {
    const where = `processors[${i}]`;
    if (p.role === 'processor' && (p.name === undefined || p.wikidata !== undefined)) problems.push(`${where}: a processor has a name and no merchant`);
    if (p.role === 'merchant' && (p.wikidata === undefined || !QID.test(p.wikidata))) problems.push(`${where}: a merchant's prefix names its Wikidata item`);
    countriesOk(where, p.countries);
  }
  const seen = new Set<string>();
  for (const [i, m] of lists.online.entries()) {
    const where = `online[${i}] ${m.brand}`;
    if (!QID.test(m.wikidata)) problems.push(`${where}: ${m.wikidata} is not a Wikidata item id`);
    if (seen.has(m.wikidata)) problems.push(`${where}: ${m.wikidata} twice`);
    seen.add(m.wikidata);
    if (m.kinds.length === 0) problems.push(`${where}: no kind`);
    for (const kind of m.kinds) kindOk(where, kind);
    countriesOk(where, m.countries);
  }
  for (const [key, o] of Object.entries(lists.overrides)) {
    if (!QID.test(key) && !key.startsWith('nsi:')) problems.push(`overrides.${key}: neither a Wikidata id nor nsi:<NSI id>`);
    if (!o.why) problems.push(`overrides.${key}: says not why`);
    for (const kind of o.kinds ?? []) kindOk(`overrides.${key}`, kind);
    if (o.merge_into !== undefined && !QID.test(o.merge_into)) problems.push(`overrides.${key}: merge_into ${o.merge_into} is not a Wikidata item id`);
    countriesOk(`overrides.${key}`, o.countries);
  }
  return problems;
}
