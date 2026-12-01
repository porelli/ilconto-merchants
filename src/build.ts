// SPDX-License-Identifier: AGPL-3.0-or-later
// One merchant pack per country (design §11.2 steps 2 and 3, ADR-0006 and
// ADR-0007): NSI's brands whose locationSet reaches the country (worldwide
// and regional ones included) and the hand-kept online merchants, merged
// by Wikidata item, named as NSI and Wikidata name them in the country's
// languages, filtered, with the country's noise, places and processors,
// the kinds of shop and the MCC table.

import type { Nsi, NsiItem } from './sources/nsi.ts';
import type { Entity } from './sources/wikidata.ts';
import type { Mcc } from './sources/mcc.ts';
import type { Lists, OnlineEntry } from './lists.ts';
import { Locations } from './locations.ts';
import { latinLetters, letters, nameKey, slug, words } from './text.ts';

/** Il Conto's limits (crates/datapacks/src/merchants.rs at the pin). */
export const LIMITS = { merchants: 20_000, names: 20, domains: 20, processors: 400, noise: 5_000, kinds: 200 } as const;
/** Fewer letters than this: Il Conto matches the name only whole. */
export const SHORT_LETTERS = 4;
/** An alias longer than this is a description, not what a bank prints. */
export const MAX_ALIAS = 48;
/** Words that make an alias a company's legal name. */
const LEGAL = new Set(['inc', 'incorporated', 'ltd', 'limited', 'llc', 'gmbh', 'plc', 'corp', 'corporation', 'company', 'holdings', 'spa', 'srl', 'sarl', 'sas', 'ag', 'kg', 'pty', 'nv', 'bv', 'oyj', 'ab', 'asa', 'se']);

export const PACK_LICENCE = 'BSD-3-Clause AND CC0-1.0';

export interface Merchant {
  id: string;
  brand: string;
  wikidata?: string;
  names: string[];
  domains: string[];
  kinds: string[];
  source: 'nsi' | 'wikidata' | 'ilconto';
  short: boolean;
}

export interface Pack {
  schema_version: 1;
  type: 'merchants';
  id: string;
  version: string;
  licence: string;
  country: string;
  built: { at: string; nsi: string; wikidata: string };
  sources: { id: string; name: string; url: string; licence: string; notice?: string }[];
  kinds: { key: string; name: Record<string, string>; categories: Record<string, string[]> }[];
  mcc: Record<string, string>;
  processors: { prefix: string; name?: string; merchant?: string; role: 'processor' | 'merchant' }[];
  noise: { words: string[]; places: string[] };
  merchants: Merchant[];
}

export interface CountryReport {
  country: string;
  merchants: number;
  fromNsi: number;
  worldwide: number;
  online: number;
  names: number;
  short: number;
  /** Names several merchants of different items share (Il Conto's matcher then answers by kind, or not at all). */
  collisions: { name: string; merchants: string[] }[];
  /** Websites several items gave, and the one merchant that kept each (or none). */
  sharedDomains: { domain: string; kept: string | null; dropped: string[] }[];
  /** Noise words and places left out of the pack because a brand would clean to another merchant's name (Petro-Canada to Petro). */
  droppedNoise: { word: string; because: string }[];
  droppedPlaces: { place: string; because: string }[];
  /** Brands Il Conto's matcher cleans to less and no new name could fix: what they clean to, and who else has that name. */
  uncut: { name: string; cleansTo: string; merchant: string; sharedWith: string[] }[];
  droppedNames: number;
  /** Names Il Conto's matcher would clean to less, and the name added for what is left. */
  cutNames: { name: string; added: string; merchant: string }[];
  cappedNames: string[];
}

export interface BuildReport {
  unknownPaths: string[];
  badLocationSets: string[];
  onlineRefused: { brand: string; wikidata: string; why: string }[];
  countries: CountryReport[];
}

export interface Inputs {
  nsi: Nsi;
  wikidata: Map<string, Entity>;
  wikidataDay: string;
  mcc: Mcc[];
  lists: Lists;
  countries: string[];
  builtAt: string;
  /** The https URL of this repository, for the `ilconto` source. */
  repositoryUrl: string;
}

function contains(hay: string[], needle: string[]): boolean {
  for (let i = 0; i + needle.length <= hay.length; i += 1) if (needle.every((w, j) => hay[i + j] === w)) return true;
  return false;
}

function endsWith(hay: string[], tail: string[]): boolean {
  return tail.length <= hay.length && tail.every((w, j) => hay[hay.length - tail.length + j] === w);
}

/**
 * What Il Conto's matcher leaves of `w` (crates/merchants/src/matcher.rs,
 * `without_noise`): noise phrases dropped wherever they start, the longest
 * first, then places from the end, never down to nothing (the last word
 * stays).
 */
export function cut(w: string[], noise: string[][], places: string[][]): string[] {
  const byLength = (a: string[], b: string[]): number => b.length - a.length;
  const sortedNoise = [...noise].sort(byLength);
  const sortedPlaces = [...places].sort(byLength);
  const out: string[] = [];
  let i = 0;
  while (i < w.length) {
    const n = sortedNoise.find((p) => p.length > 0 && p.every((x, j) => w[i + j] === x));
    if (n !== undefined) i += n.length;
    else out.push(w[i++] ?? '');
  }
  for (;;) {
    const p = sortedPlaces.find((x) => x.length > 0 && endsWith(out, x));
    if (p === undefined) break;
    out.length -= p.length;
  }
  const last = w[w.length - 1];
  return out.length === 0 ? (last === undefined ? [] : [last]) : out;
}

/** The languages a country's names are read in (English always). */
export function languagesOf(lists: Lists, cc: string): string[] {
  return [...new Set([...(lists.countries[cc]?.languages ?? []), 'en'])];
}

/** The NSI items' Wikidata ids for `countries`, and the online list's: what to ask Wikidata. */
export function wikidataIds(nsi: Nsi, lists: Lists, locations: Locations, countries: string[]): string[] {
  const ids = new Set<string>();
  for (const [p, items] of nsi.brands) {
    if (!lists.nsiPaths[p]) continue;
    for (const item of items) {
      const qid = item.tags['brand:wikidata'];
      if (qid === undefined) continue;
      let reached: Set<string>;
      try {
        reached = locations.countriesOf(item.locationSet);
      } catch {
        continue;
      }
      if (countries.some((cc) => reached.has(cc))) ids.add(qid);
    }
  }
  for (const m of lists.online) if (m.countries.includes('*') || m.countries.some((cc) => countries.includes(cc))) ids.add(m.wikidata);
  for (const p of lists.processors) if (p.wikidata) ids.add(p.wikidata);
  return [...ids].sort();
}

/** The MCC table: hand-kept codes and ranges, checked against the fetched list. */
export function mccTable(lists: Lists, mcc: Mcc[]): { table: Record<string, string>; problems: string[] } {
  const known = new Map(mcc.map((m) => [m.mcc, m]));
  const table: Record<string, string> = {};
  const problems: string[] = [];
  for (const range of lists.mcc.ranges) {
    for (const m of mcc) {
      if (m.mcc < range.from || m.mcc > range.to) continue;
      // A few of the list's codes have no IRS description (3816 Home2Suites): taken with the range.
      if (m.irs !== range.irs && m.irs !== '') problems.push(`mcc ${m.mcc} (${m.description}) is in ${range.from}-${range.to} but its IRS description is ${JSON.stringify(m.irs)}, not ${JSON.stringify(range.irs)}`);
      else table[m.mcc] = range.kind;
    }
  }
  for (const [code, kind] of Object.entries(lists.mcc.codes)) {
    if (!known.has(code)) problems.push(`mcc ${code} is not in greggles/mcc-codes`);
    else table[code] = kind;
  }
  return { table: Object.fromEntries(Object.entries(table).sort(([a], [b]) => a.localeCompare(b))), problems };
}

/** A website as card lines print it: the host, lower case, without `www.`. */
export function domainOf(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\d*\./, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

interface Group {
  key: string;
  qid?: string;
  nsiIds: string[];
  brand: string;
  /** Primary names: never filtered but for having a letter or digit. */
  primary: string[];
  aliases: string[];
  domains: string[];
  kinds: Set<string>;
  /** Each NSI item's brand (`tags.brand`, else its display name): the commonest names the merchant. */
  brands: string[];
  /** The online list's kinds: hand-picked, so they come first. */
  first: string[];
  source: Merchant['source'];
  worldwide: boolean;
}

/** An NSI item's names in `languages`: the brand's own first, then the rest. */
function nsiNames(item: NsiItem, languages: string[]): { primary: string[]; aliases: string[] } {
  const t = item.tags;
  const primary = [t.brand, item.displayName].filter((n): n is string => n !== undefined);
  const aliases: string[] = [];
  for (const lang of languages) for (const k of [`brand:${lang}`, `name:${lang}`]) if (t[k] !== undefined) aliases.push(t[k]);
  if (t.name !== undefined) aliases.push(t.name);
  for (const n of item.matchNames ?? []) aliases.push(n);
  return { primary, aliases };
}

function entityNames(entity: Entity, languages: string[]): string[] {
  const out: string[] = [];
  for (const lang of [...languages, 'mul']) {
    const label = entity.labels[lang];
    if (label !== undefined) out.push(label);
  }
  for (const lang of [...languages, 'mul']) out.push(...(entity.aliases[lang] ?? []));
  return out;
}

/** Whether `entity`'s labels or aliases name `brand` (the online list's check that its id is the right item). */
export function namesBrand(entity: Entity, brand: string): boolean {
  const want = nameKey(brand).replace(/ /g, '');
  const all = [...Object.values(entity.labels), ...Object.values(entity.aliases).flat()];
  return all.some((n) => {
    const key = nameKey(n).replace(/ /g, '');
    return key === want || key.startsWith(want) || want.startsWith(key);
  });
}

/** The merchant id: brand slug and Wikidata id, else NSI's own id (design §5.2). */
export function merchantId(brand: string, qid: string | undefined, nsiId: string | undefined): string {
  if (qid !== undefined) {
    const tail = `-${qid.toLowerCase()}`;
    const head = slug(brand, 64 - tail.length) || 'brand';
    return `${head}${tail}`;
  }
  return slug(nsiId ?? brand) || 'brand';
}

/** Builds every country's pack (without its version) and the report. */
export function buildPacks(inputs: Inputs): { packs: Map<string, Pack>; report: BuildReport } {
  const { nsi, lists, wikidata } = inputs;
  const locations = new Locations(nsi.features, inputs.countries);
  const priority = new Map(lists.kinds.map((k, i) => [k.key, i]));
  const report: BuildReport = { unknownPaths: [], badLocationSets: [], onlineRefused: [], countries: [] };
  for (const p of nsi.brands.keys()) if (!(p in lists.nsiPaths)) report.unknownPaths.push(p);

  // The online list's entries, checked once against Wikidata.
  const online: OnlineEntry[] = [];
  for (const m of lists.online) {
    const entity = wikidata.get(m.wikidata);
    if (entity === undefined) report.onlineRefused.push({ brand: m.brand, wikidata: m.wikidata, why: 'not on Wikidata (missing or not fetched)' });
    else if (entity.id !== m.wikidata) report.onlineRefused.push({ brand: m.brand, wikidata: m.wikidata, why: `redirects to ${entity.id}: update the list` });
    else if (!namesBrand(entity, m.brand)) report.onlineRefused.push({ brand: m.brand, wikidata: m.wikidata, why: `its labels (${entity.labels.en ?? Object.values(entity.labels)[0] ?? '?'}) don't name it` });
    else online.push(m);
  }

  const { table: mcc, problems: mccProblems } = mccTable(lists, inputs.mcc);
  if (mccProblems.length > 0) throw new Error(`the MCC map doesn't hold:\n- ${mccProblems.join('\n- ')}`);

  const packs = new Map<string, Pack>();
  for (const cc of inputs.countries) {
    const country = lists.countries[cc];
    if (country === undefined) throw new Error(`${cc} is not in lists/countries.json`);
    const languages = languagesOf(lists, cc);
    const stop = new Set([...(lists.stoplist.all ?? []), ...languages.flatMap((l) => lists.stoplist[l] ?? [])].map(nameKey));
    const groups = new Map<string, Group>();

    for (const [p, items] of nsi.brands) {
      const kind = lists.nsiPaths[p];
      if (!kind) continue;
      for (const item of items) {
        let reached: Set<string>;
        try {
          reached = locations.countriesOf(item.locationSet);
        } catch (error) {
          const why = `${item.id}: ${(error as Error).message}`;
          if (!report.badLocationSets.includes(why)) report.badLocationSets.push(why);
          continue;
        }
        if (!reached.has(cc)) continue;
        const qid = item.tags['brand:wikidata'];
        const key = qid ?? `nsi:${item.id}`;
        const { primary, aliases } = nsiNames(item, languages);
        const group = groups.get(key) ?? {
          key,
          qid,
          nsiIds: [],
          brand: primary[0] ?? item.displayName,
          primary: [],
          aliases: [],
          domains: [],
          kinds: new Set<string>(),
          brands: [],
          first: [],
          source: 'nsi' as const,
          worldwide: false,
        };
        group.nsiIds.push(item.id);
        group.primary.push(...primary);
        group.brands.push(item.tags.brand ?? item.displayName);
        group.aliases.push(...aliases);
        group.kinds.add(kind);
        group.worldwide ||= Locations.worldwide(item.locationSet);
        groups.set(key, group);
      }
    }
    let onlineCount = 0;
    for (const m of online) {
      if (!m.countries.includes('*') && !m.countries.includes(cc)) continue;
      onlineCount += 1;
      const group = groups.get(m.wikidata) ?? {
        key: m.wikidata,
        qid: m.wikidata,
        nsiIds: [],
        brand: m.brand,
        primary: [],
        aliases: [],
        domains: [],
        kinds: new Set<string>(),
        brands: [],
        first: [],
        source: 'ilconto' as const,
        worldwide: false,
      };
      group.primary.push(m.brand);
      group.brand = m.brand;
      group.brands = [];
      group.aliases.push(...(m.names ?? []));
      group.domains.push(...(m.domains ?? []));
      for (const kind of m.kinds) group.kinds.add(kind);
      group.first = m.kinds;
      groups.set(m.wikidata, group);
    }

    // The brand: the online list's, else the one most of NSI's items give
    // (BP, not one country's BP Shop), the shortest of equals.
    for (const group of groups.values()) {
      if (group.brands.length === 0) continue;
      const count = new Map<string, number>();
      for (const b of group.brands) count.set(b, (count.get(b) ?? 0) + 1);
      group.brand = [...count].sort(([a, x], [b, y]) => y - x || a.length - b.length || a.localeCompare(b))[0]?.[0] ?? group.brand;
    }
    // Wikidata's names and websites, then the overrides.
    for (const group of groups.values()) {
      const entity = group.qid === undefined ? undefined : wikidata.get(group.qid);
      if (entity !== undefined) {
        group.aliases.push(...entityNames(entity, languages));
        for (const site of entity.websites) {
          const domain = domainOf(site);
          if (domain !== null) group.domains.push(domain);
        }
      }
    }
    for (const [key, o] of Object.entries(lists.overrides)) {
      const group = groups.get(key);
      if (group === undefined || (o.countries !== undefined && !o.countries.includes(cc))) continue;
      if (o.drop) {
        groups.delete(key);
        continue;
      }
      const into = o.merge_into === undefined ? undefined : groups.get(o.merge_into);
      if (into !== undefined) {
        into.aliases.push(...group.primary, ...group.aliases);
        into.domains.push(...group.domains);
        // The merchant stays what it was first: the merged item's kinds come after.
        if (into.first.length === 0) into.first = [...into.kinds].sort((a, b) => (priority.get(a) ?? 999) - (priority.get(b) ?? 999));
        for (const kind of group.kinds) into.kinds.add(kind);
        into.nsiIds.push(...group.nsiIds);
        groups.delete(key);
        continue;
      }
      if (o.brand !== undefined) group.brand = o.brand;
      if (o.kinds !== undefined) {
        group.kinds = new Set(o.kinds);
        group.first = o.kinds;
      }
      // An override's names are the merchant's own: no alias filter.
      group.primary.push(...(o.add_names ?? []));
      group.domains.push(...(o.add_domains ?? []));
      const dropped = new Set((o.drop_names ?? []).map(nameKey));
      group.primary = group.primary.filter((n) => !dropped.has(nameKey(n)));
      group.aliases = group.aliases.filter((n) => !dropped.has(nameKey(n)));
    }

    const placeKeys = new Set(country.places.map(nameKey));
    const noiseKeys = new Set([...lists.globalNoise, ...country.noise].map(nameKey));
    // The brands' own names: an alias that is another item's brand goes (design §11.2).
    const brandOf = new Map<string, Set<string>>();
    for (const g of groups.values()) {
      const k = nameKey(g.brand);
      brandOf.set(k, (brandOf.get(k) ?? new Set()).add(g.key));
    }
    const cReport: CountryReport = {
      country: cc,
      merchants: 0,
      fromNsi: 0,
      worldwide: 0,
      online: onlineCount,
      names: 0,
      short: 0,
      collisions: [],
      uncut: [],
      sharedDomains: [],
      droppedNoise: [],
      droppedPlaces: [],
      droppedNames: 0,
      cutNames: [],
      cappedNames: [],
    };
    const merchants: Merchant[] = [];
    for (const g of groups.values()) {
      const seen = new Set<string>();
      const names: string[] = [];
      const take = (name: string, alias: boolean): void => {
        const key = nameKey(name);
        if (key === '' || seen.has(key)) return;
        seen.add(key);
        if (alias) {
          const w = words(name);
          const others = brandOf.get(key);
          const refused =
            name.length > MAX_ALIAS ||
            latinLetters(name) < 3 ||
            /^[0-9 ]+$/.test(key) ||
            stop.has(key) ||
            placeKeys.has(key) ||
            noiseKeys.has(key) ||
            w.some((x) => LEGAL.has(x)) ||
            (others !== undefined && !others.has(g.key));
          if (refused) {
            cReport.droppedNames += 1;
            return;
          }
        }
        names.push(name.trim());
      };
      for (const n of g.primary) take(n, false);
      for (const n of g.aliases) take(n, true);
      if (names.length === 0) continue;
      if (names.length > LIMITS.names) {
        cReport.cappedNames.push(g.brand);
        names.length = LIMITS.names;
      }
      const brandKey = nameKey(g.brand);
      const short = letters(brandKey.replace(/ /g, '')) < SHORT_LETTERS || stop.has(brandKey);
      const override = lists.overrides[g.key];
      const domains = [...new Set(g.domains)].slice(0, LIMITS.domains);
      const rest = [...g.kinds].filter((k) => !g.first.includes(k)).sort((a, b) => (priority.get(a) ?? 999) - (priority.get(b) ?? 999));
      const kinds = [...g.first, ...rest];
      const id = merchantId(g.brand, g.qid, g.nsiIds[0]);
      merchants.push({
        id,
        brand: g.brand,
        ...(g.qid !== undefined ? { wikidata: g.qid } : {}),
        names,
        domains,
        kinds,
        source: g.source,
        short: override?.short ?? short,
      });
      if (g.source === 'nsi') cReport.fromNsi += 1;
      if (g.worldwide) cReport.worldwide += 1;
    }
    merchants.sort((a, b) => a.id.localeCompare(b.id));
    // Ids are unique by construction (one per item, else per NSI id); two NSI
    // ids slugging alike keep the first.
    const unique = merchants.filter((m, i) => i === 0 || merchants[i - 1]?.id !== m.id);

    // Noise and places that would cut a pack's own names (ADR-0007): Il
    // Conto's matcher drops noise words anywhere and places from the end of
    // a line, so a line that is exactly a name like that cleans to less.
    // That is harmless when what is left is another of its names; an alias
    // goes; the brand's own name gets what is left as a name too when that
    // can't be confused (Fisker Inc: `fisker`); else it is reported (`uncut`:
    // Old Chicago cleans to `old`), and the noise and places stay: the
    // country's cities matter to every line, one brand to a few. Il Conto's
    // matcher would need to try a name before cutting it.
    const noiseList = [...lists.globalNoise, ...country.noise];
    const noiseWords = noiseList.map(words);
    const placeWords = country.places.map(words);
    const owners = new Map<string, Set<string>>();
    for (const m of unique) for (const n of m.names) {
      const k = nameKey(n);
      owners.set(k, (owners.get(k) ?? new Set()).add(m.id));
    }
    for (const m of unique) {
      const keys = new Set(m.names.map(nameKey));
      for (const name of [...m.names]) {
        const w = words(name);
        const left = cut(w, noiseWords, placeWords);
        const leftKey = left.join(' ');
        if (leftKey === w.join(' ') || keys.has(leftKey)) continue;
        if (nameKey(name) !== nameKey(m.brand)) {
          m.names = m.names.filter((n) => n !== name);
          keys.delete(nameKey(name));
          cReport.droppedNames += 1;
          continue;
        }
        const others = [...(owners.get(leftKey) ?? [])].filter((id) => id !== m.id);
        const fine = latinLetters(leftKey) >= 3 && !stop.has(leftKey) && !placeKeys.has(leftKey) && !noiseKeys.has(leftKey) && others.length === 0;
        if (fine && m.names.length < LIMITS.names) {
          m.names.push(leftKey);
          keys.add(leftKey);
          cReport.cutNames.push({ name, added: leftKey, merchant: m.id });
        } else cReport.uncut.push({ name, cleansTo: leftKey, merchant: m.id, sharedWith: others });
      }
    }
    // A brand that would clean to another merchant's name would be matched
    // to the wrong shop: the noise words and places that cut it are left out
    // of this pack (Petro-Canada would be Petro without CANADA a place).
    const droppedNoise = new Set<number>();
    const droppedPlaces = new Set<number>();
    for (const u of cReport.uncut) {
      if (u.sharedWith.length === 0) continue;
      const w = words(u.name);
      noiseWords.forEach((n, i) => {
        if (!droppedNoise.has(i) && contains(w, n)) {
          droppedNoise.add(i);
          cReport.droppedNoise.push({ word: noiseList[i] ?? '', because: u.merchant });
        }
      });
      let rest = w.filter((x) => !noiseWords.some((n) => n.length === 1 && n[0] === x));
      for (;;) {
        const i = placeWords.findIndex((p, j) => !droppedPlaces.has(j) && rest.length > p.length && endsWith(rest, p));
        if (i < 0) break;
        droppedPlaces.add(i);
        cReport.droppedPlaces.push({ place: country.places[i] ?? '', because: u.merchant });
        rest = rest.slice(0, rest.length - (placeWords[i]?.length ?? 0));
      }
    }
    const noise = noiseList.filter((_, i) => !droppedNoise.has(i));
    const places = country.places.filter((_, i) => !droppedPlaces.has(i));

    // A website several items give (Amazon Fresh's amazon.com) stays only with
    // the one whose brand it spells (Amazon), else with none: Il Conto's
    // matcher stops at a domain several shops share.
    const domainOwners = new Map<string, Merchant[]>();
    for (const m of unique) for (const d of m.domains) domainOwners.set(d, [...(domainOwners.get(d) ?? []), m]);
    for (const [domain, owners] of domainOwners) {
      if (owners.length < 2) continue;
      const label = domain.split('.')[0] ?? '';
      const items = new Set(owners.map((m) => m.wikidata ?? m.id));
      if (items.size < 2) continue;
      const spelled = owners.filter((m) => nameKey(m.brand).replace(/ /g, '') === label.replace(/-/g, ''));
      const keep = spelled.length === 1 ? spelled[0] : undefined;
      for (const m of owners) if (m !== keep) m.domains = m.domains.filter((d) => d !== domain);
      cReport.sharedDomains.push({ domain, kept: keep?.id ?? null, dropped: owners.filter((m) => m !== keep).map((m) => m.id) });
    }

    const ids = new Set(unique.map((m) => m.id));
    const byQid = new Map(unique.filter((m) => m.wikidata !== undefined).map((m) => [m.wikidata, m.id]));
    const processors: Pack['processors'] = [];
    for (const p of lists.processors) {
      if (p.countries !== undefined && !p.countries.includes(cc)) continue;
      if (p.role === 'processor') processors.push({ prefix: p.prefix, name: p.name ?? '', role: 'processor' });
      else {
        const id = byQid.get(p.wikidata ?? '');
        if (id !== undefined && ids.has(id)) processors.push({ prefix: p.prefix, merchant: id, role: 'merchant' });
      }
    }

    const byName = new Map<string, Set<string>>();
    for (const m of unique) for (const n of m.names) {
      const k = nameKey(n);
      byName.set(k, (byName.get(k) ?? new Set()).add(m.wikidata ?? m.id));
    }
    for (const [name, items] of byName) {
      if (items.size < 2) continue;
      cReport.collisions.push({ name, merchants: unique.filter((m) => m.names.some((n) => nameKey(n) === name)).map((m) => m.id) });
    }
    cReport.merchants = unique.length;
    cReport.names = unique.reduce((s, m) => s + m.names.length, 0);
    cReport.short = unique.filter((m) => m.short).length;
    report.countries.push(cReport);

    packs.set(cc, {
      schema_version: 1,
      type: 'merchants',
      id: cc.toLowerCase(),
      version: '0.0.0',
      licence: PACK_LICENCE,
      country: cc,
      built: { at: inputs.builtAt, nsi: nsi.version, wikidata: inputs.wikidataDay },
      sources: [
        { id: 'nsi', name: 'Name Suggestion Index', url: 'https://github.com/osmlab/name-suggestion-index', licence: 'BSD-3-Clause', notice: nsi.notice },
        { id: 'wikidata', name: 'Wikidata', url: 'https://www.wikidata.org/', licence: 'CC0-1.0' },
        { id: 'ilconto', name: "Il Conto's merchant lists", url: inputs.repositoryUrl, licence: 'CC0-1.0' },
      ],
      kinds: lists.kinds.map((k) => ({ key: k.key, name: k.name, categories: k.categories })),
      mcc,
      processors,
      noise: { words: noise, places },
      merchants: unique,
    });
  }
  return { packs, report };
}
