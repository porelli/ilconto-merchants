// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { getText, retryAfter, USER_AGENT, userAgent } from '../src/http.ts';
import { readLists } from '../src/lists.ts';
import { ROOT } from '../src/main.ts';
import { parseMcc } from '../src/sources/mcc.ts';
import { NSI_FILES, noticeOf, nsiDir, readNsi, readNsiFile } from '../src/sources/nsi.ts';
import { BATCH, entities, entityOf, fetchEntities, url } from '../src/sources/wikidata.ts';

const noSleep = async (): Promise<void> => {};

test('the User-Agent names the project, never a person', () => {
  assert.equal(userAgent(undefined), USER_AGENT);
  assert.doesNotMatch(USER_AGENT, /@/);
  assert.equal(userAgent('https://example.invalid/ilconto-merchants'), 'ilconto-merchants/0.1 (Il Conto merchant packs builder; https://example.invalid/ilconto-merchants)');
  assert.equal(userAgent('someone@example.org'), USER_AGENT, 'only a URL is added');
});

test('GETs back off on 429 and 503 as the server asks, and fail on other statuses', async () => {
  const waits: number[] = [];
  const answers = [new Response('busy', { status: 429, headers: { 'retry-after': '7' } }), new Response('down', { status: 503 }), new Response('ok')];
  const seen: (string | null)[] = [];
  const fake = (async (_url: string, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get('user-agent'));
    return answers.shift() ?? new Response('none', { status: 500 });
  }) as typeof fetch;
  const { text } = await getText('https://example.invalid/', { fetch: fake, sleep: async (ms) => void waits.push(ms) });
  assert.equal(text, 'ok');
  assert.deepEqual(waits, [7000, 10000]);
  assert.ok(seen.every((ua) => ua === USER_AGENT));
  await assert.rejects(getText('https://example.invalid/', { fetch: (async () => new Response('', { status: 404 })) as typeof fetch, sleep: noSleep }), /HTTP 404/);
  assert.equal(retryAfter('3600', 5), 300);
  assert.equal(retryAfter(null, 5), 5);
});

test('Wikidata: batches of 50 with maxlag, waiting out lag, keeping only names and websites', async () => {
  const ids = Array.from({ length: 120 }, (_, i) => `Q${i + 1}`);
  const asked: string[] = [];
  let lagged = 2;
  const fake = (async (u: string) => {
    asked.push(u);
    if (lagged-- > 0) return Response.json({ error: { code: 'maxlag', info: 'lagged', lag: 7, type: 'db' } }, { headers: { 'retry-after': '5' } });
    const params = new URL(u).searchParams;
    const entities: Record<string, unknown> = {};
    for (const id of params.get('ids')?.split('|') ?? []) {
      entities[id] =
        id === 'Q2'
          ? { id: 'Q2', missing: '' }
          : {
              id,
              labels: { en: { value: `Brand ${id}` } },
              aliases: { fr: [{ value: `Marque ${id}` }] },
              claims: { P856: [{ rank: 'normal', mainsnak: { datavalue: { value: `https://brand-${id}.example/` } } }, { rank: 'deprecated', mainsnak: { datavalue: { value: 'https://old.example/' } } }], P31: [] },
            };
    }
    return Response.json({ entities });
  }) as typeof fetch;
  const waits: number[] = [];
  const got = await fetchEntities(ids, ['en', 'fr'], { fetch: fake, sleep: async (ms) => void waits.push(ms), pause: 6500 });
  assert.equal(asked.length, 2 + Math.ceil(120 / BATCH));
  for (const u of asked) {
    const p = new URL(u).searchParams;
    assert.equal(p.get('maxlag'), '5');
    assert.equal(p.get('action'), 'wbgetentities');
    assert.ok((p.get('ids')?.split('|').length ?? 0) <= BATCH);
  }
  assert.deepEqual(waits, [6500, 6500, 6500, 6500], 'lag waits are never shorter than the pause');
  assert.equal(got.size, 119, 'missing items are left out');
  assert.deepEqual(got.get('Q1'), { id: 'Q1', labels: { en: 'Brand Q1' }, aliases: { fr: ['Marque Q1'] }, websites: ['https://brand-Q1.example/'] });
});

test('Wikidata: only the query service lagging raises maxlag, a little, after a while', async () => {
  const maxlags: string[] = [];
  let refusals = 13;
  const fake = (async (u: string) => {
    maxlags.push(new URL(u).searchParams.get('maxlag') ?? '');
    if (refusals-- > 0 && Number(maxlags.at(-1)) <= 7) return Response.json({ error: { code: 'maxlag', info: 'wdqs', lag: 7.2, type: 'wikibase-queryservice' } });
    return Response.json({ entities: { Q1: { id: 'Q1', labels: {} } } });
  }) as typeof fetch;
  const lines: string[] = [];
  await fetchEntities(['Q1'], ['en'], { fetch: fake, sleep: noSleep, log: (l) => lines.push(l) });
  assert.deepEqual(maxlags.slice(0, 12), Array(12).fill('5'));
  assert.equal(maxlags.at(-1), '9');
  assert.ok(lines.some((l) => l.includes('reading on with maxlag=9')));
});

test('Wikidata: a day\'s answers are kept and not asked again', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-'));
  try {
    let calls = 0;
    const fake = (async (u: string) => {
      calls += 1;
      const id = new URL(u).searchParams.get('ids') ?? '';
      return Response.json({ entities: Object.fromEntries(id.split('|').map((q) => [q, { id: q, labels: { en: { value: q } } }])) });
    }) as typeof fetch;
    await entities(work, '2026-12-06', ['Q1', 'Q2'], ['en'], { fetch: fake, sleep: noSleep });
    const again = await entities(work, '2026-12-06', ['Q2', 'Q1'], ['en'], { fetch: fake, sleep: noSleep });
    assert.equal(calls, 1);
    assert.equal(again.size, 2);
    await entities(work, '2026-12-06', ['Q1', 'Q3'], ['en'], { fetch: fake, sleep: noSleep });
    assert.equal(calls, 2, 'only the new item is asked');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  assert.equal(entityOf({ missing: '' }), null);
  assert.match(url(['Q1', 'Q2'], ['en', 'fr']), /ids=Q1%7CQ2&props=labels%7Caliases%7Cclaims&languages=en%7Cfr/);
});

test('NSI: only its curated files are read, never the names collected from OpenStreetMap', () => {
  const dir = nsiDir(ROOT);
  for (const refused of ['dist/json/filtered/brands_keep.json', 'dist/json/taginfo.json', 'dist/wikidata/wikidata.json', '../x']) {
    assert.throws(() => readNsiFile(dir, refused), /only its curated files/);
  }
  assert.deepEqual([...NSI_FILES], ['dist/json/nsi.json', 'dist/json/featureCollection.json', 'LICENSE.md', 'package.json']);
  const nsi = readNsi(dir);
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(nsi.version, lock.packages['node_modules/name-suggestion-index'].version, 'the release the lockfile pins');
  assert.ok([...nsi.brands.keys()].every((k) => !k.startsWith('brands/')));
  assert.equal(noticeOf('## BSD 3-Clause\n\nCopyright X\n\n\n\nText'), 'Copyright X\n\nText');
});

test('the lists hold, and name every brand path of the pinned NSI', () => {
  const lists = readLists(path.join(ROOT, 'lists'));
  const nsi = readNsi(nsiDir(ROOT));
  const missing = [...nsi.brands.keys()].filter((p) => !(p in lists.nsiPaths));
  assert.deepEqual(missing, []);
  assert.ok(lists.kinds.length <= 200);
  assert.deepEqual(parseMcc('[{"mcc":"5411","edited_description":"Grocery","irs_description":"Grocery"},{"mcc":"x"}]'), [{ mcc: '5411', description: 'Grocery', irs: 'Grocery' }]);
});
