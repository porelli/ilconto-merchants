// SPDX-License-Identifier: AGPL-3.0-or-later
// Wikidata's structured data (CC0-1.0) for the brands' items, through the
// `wbgetentities` API (ADR-0005): labels and aliases in the languages of
// the countries built, and the official website (P856). 50 ids a request,
// one request at a time with a pause between, `maxlag=5` so the API can
// turn us away while it is busy, and the project's User-Agent. No SPARQL:
// the hand-kept online list names its items.
//
// What is read is kept in `<work>/wikidata-<day>.json`, so a second run the
// same day (a test of the build, say) asks nothing again.

import fs from 'node:fs';
import path from 'node:path';

import { type GetOptions, getText, retryAfter, sleep } from '../http.ts';

export const API = 'https://www.wikidata.org/w/api.php';
export const BATCH = 50;

export interface Entity {
  /** The item, after any redirect. */
  id: string;
  labels: Record<string, string>;
  aliases: Record<string, string[]>;
  /** P856, preferred and normal ranks. */
  websites: string[];
}

interface RawEntity {
  id?: string;
  missing?: string;
  labels?: Record<string, { value: string }>;
  aliases?: Record<string, { value: string }[]>;
  claims?: Record<string, { rank?: string; mainsnak?: { datavalue?: { value?: unknown } } }[]>;
}

/** The request for `ids`. */
export function url(ids: string[], languages: string[], maxlag = 5): string {
  const params = new URLSearchParams({
    action: 'wbgetentities',
    ids: ids.join('|'),
    props: 'labels|aliases|claims',
    languages: languages.join('|'),
    format: 'json',
    formatversion: '2',
    maxlag: String(maxlag),
  });
  return `${API}?${params}`;
}

/** The part of a raw entity the builder keeps. */
export function entityOf(raw: RawEntity): Entity | null {
  if (raw.missing !== undefined || raw.id === undefined) return null;
  const labels: Record<string, string> = {};
  for (const [lang, label] of Object.entries(raw.labels ?? {})) labels[lang] = label.value;
  const aliases: Record<string, string[]> = {};
  for (const [lang, list] of Object.entries(raw.aliases ?? {})) aliases[lang] = list.map((a) => a.value);
  const websites = (raw.claims?.P856 ?? [])
    .filter((c) => c.rank !== 'deprecated')
    .map((c) => c.mainsnak?.datavalue?.value)
    .filter((v): v is string => typeof v === 'string');
  return { id: raw.id, labels, aliases, websites };
}

export interface FetchOptions extends GetOptions {
  /** Between requests, in ms (default 6500: under the 10 a minute Wikimedia allows a client without a contact URL). */
  pause?: number;
  /** `maxlag`, in seconds (default 5). */
  maxlag?: number;
  /** How many `maxlag` refusals to wait out per request (default 120, each the Retry-After it names, at least `pause`). */
  patience?: number;
  /**
   * After this many refusals in a row for the query service's lag alone
   * (default 12, about 80 s), the reads go on with `maxlag` just above it,
   * up to `maxQueryServiceLag` (default 15): Wikidata counts the query
   * service's lag (in minutes, as seconds / 60) into `maxlag` to slow down
   * edits, which feed it; reads don't. The databases' own lag never
   * raises it.
   */
  queryServiceAfter?: number;
  maxQueryServiceLag?: number;
  log?: (line: string) => void;
  /** Called after each batch with the ids it asked and what came back (so a long run keeps its progress). */
  onBatch?: (asked: string[], got: Map<string, Entity>) => void;
}

interface ApiError {
  code?: string;
  info?: string;
  lag?: number;
  type?: string;
}

/** The entities of `ids` (missing ones absent), keyed by the id asked for. */
export async function fetchEntities(ids: string[], languages: string[], options: FetchOptions = {}): Promise<Map<string, Entity>> {
  const { pause = 6500, patience = 120, queryServiceAfter = 12, maxQueryServiceLag = 15, log = () => {}, sleep: wait = sleep } = options;
  const unique = [...new Set(ids)].sort();
  const out = new Map<string, Entity>();
  let maxlag = options.maxlag ?? 5;
  let queryServiceRefusals = 0;
  for (let at = 0; at < unique.length; at += BATCH) {
    const batch = unique.slice(at, at + BATCH);
    for (let attempt = 0; ; attempt += 1) {
      const { text, headers } = await getText(url(batch, languages, maxlag), options);
      const body = JSON.parse(text) as { error?: ApiError; entities?: Record<string, RawEntity> };
      if (body.error?.code === 'maxlag' && attempt < patience) {
        const lag = body.error.lag ?? 0;
        if (body.error.type === 'wikibase-queryservice') queryServiceRefusals += 1;
        else queryServiceRefusals = 0;
        if (queryServiceRefusals >= queryServiceAfter && Math.ceil(lag) + 1 <= maxQueryServiceLag) {
          maxlag = Math.ceil(lag) + 1;
          queryServiceRefusals = 0;
          log(`wikidata: only the query service lags (${body.error.info ?? lag}); reading on with maxlag=${maxlag}`);
          await wait(pause);
          continue;
        }
        const seconds = Math.max(retryAfter(headers.get('retry-after'), 5), pause / 1000);
        log(`wikidata: lagging (${body.error.info ?? 'maxlag'}), waiting ${seconds} s`);
        await wait(seconds * 1000);
        continue;
      }
      if (body.error !== undefined) throw new Error(`wikidata: ${body.error.code}: ${body.error.info}`);
      queryServiceRefusals = 0;
      const got = new Map<string, Entity>();
      for (const [asked, raw] of Object.entries(body.entities ?? {})) {
        const entity = entityOf(raw);
        if (entity !== null) got.set(asked, entity);
      }
      for (const [id, entity] of got) out.set(id, entity);
      options.onBatch?.(batch, got);
      break;
    }
    log(`wikidata: ${Math.min(at + BATCH, unique.length)}/${unique.length} items`);
    if (at + BATCH < unique.length) await wait(pause);
  }
  return out;
}

/** The entities of `ids`, from today's cache in `work` when it has them all, else fetched (and cached). */
export async function entities(work: string, day: string, ids: string[], languages: string[], options: FetchOptions = {}): Promise<Map<string, Entity>> {
  const file = path.join(work, `wikidata-${day}.json`);
  let cached = new Map<string, Entity>();
  let asked: string[] = [];
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { languages: string[]; asked: string[]; entities: Record<string, Entity> };
    if (saved.languages.join('|') === languages.join('|')) {
      cached = new Map(Object.entries(saved.entities));
      asked = saved.asked;
    }
  }
  const done = new Set(asked);
  const missing = [...new Set(ids)].filter((id) => !done.has(id));
  const save = (): void => {
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ languages, asked: [...done].sort(), entities: Object.fromEntries(cached) }));
    fs.renameSync(`${file}.tmp`, file);
  };
  if (missing.length > 0) {
    await fetchEntities(missing, languages, {
      ...options,
      onBatch: (batch, got) => {
        for (const [id, entity] of got) cached.set(id, entity);
        for (const id of batch) done.add(id);
        save();
      },
    });
  }
  const wanted = new Set(ids);
  return new Map([...cached].filter(([id]) => wanted.has(id)));
}
