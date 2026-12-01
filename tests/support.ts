// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic inputs for the tests: made-up brands (Q999000xx items that
// don't name real ones), the real lists and NSI's real areas.

import path from 'node:path';

import type { Inputs } from '../src/build.ts';
import { type Lists, readLists } from '../src/lists.ts';
import { ROOT } from '../src/main.ts';
import type { NsiItem } from '../src/sources/nsi.ts';
import { nsiDir, readNsi } from '../src/sources/nsi.ts';
import type { Entity } from '../src/sources/wikidata.ts';

export const realNsi = readNsi(nsiDir(ROOT));

export function item(id: string, brand: string, qid: string | undefined, include: unknown[], extra: Partial<NsiItem> = {}, tags: Record<string, string> = {}): NsiItem {
  return {
    id,
    displayName: brand,
    locationSet: { include },
    tags: { brand, name: brand, ...(qid ? { 'brand:wikidata': qid } : {}), ...tags },
    ...extra,
  };
}

export function entity(id: string, en: string, aliases: string[] = [], websites: string[] = [], more: Record<string, string> = {}): Entity {
  return { id, labels: { en, ...more }, aliases: { en: aliases }, websites };
}

export function lists(change: Partial<Lists> = {}): Lists {
  return {
    ...readLists(path.join(ROOT, 'lists')),
    online: [],
    overrides: {},
    mcc: { ranges: [{ from: '3000', to: '3299', kind: 'airline', irs: 'Airlines' }], codes: { '5411': 'supermarket' } },
    ...change,
  };
}

export function inputs(brands: Record<string, NsiItem[]>, wikidata: Entity[] = [], change: Partial<Inputs> = {}): Inputs {
  return {
    nsi: { ...realNsi, brands: new Map(Object.entries(brands)) },
    wikidata: new Map(wikidata.map((e) => [e.id, e])),
    wikidataDay: '2026-12-06',
    mcc: [
      { mcc: '5411', description: 'Grocery Stores, Supermarkets', irs: 'Grocery Stores, Supermarkets' },
      { mcc: '3000', description: 'UNITED AIRLINES', irs: 'Airlines' },
      { mcc: '3501', description: 'HOLIDAY INNS', irs: 'Hotels/Motels/Inns/Resorts' },
    ],
    lists: lists(),
    countries: ['CA', 'US', 'FR'],
    builtAt: '2026-12-06T04:10:00Z',
    repositoryUrl: 'https://ilconto.invalid/ilconto-merchants/',
    ...change,
  };
}
