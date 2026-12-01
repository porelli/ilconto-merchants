// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildPacks, cut, domainOf, mccTable, merchantId, namesBrand } from '../src/build.ts';
import { entity, inputs, item, lists } from './support.ts';

const merchant = (packs: ReturnType<typeof buildPacks>['packs'], cc: string, id: string) =>
  packs.get(cc)?.merchants.find((m) => m.id === id);

test('one merchant per Wikidata item, in the countries its locationSet reaches', () => {
  const { packs, report } = buildPacks(
    inputs(
      {
        'shop/supermarket': [item('maplemart-1', 'Maple Mart', 'Q99900001', ['ca'], { matchNames: ['maple mart foods'] })],
        'shop/department_store': [item('maplemart-2', 'Maple Mart', 'Q99900001', ['ca', 'us'], { displayName: 'Maple Mart Supercentre' })],
        'amenity/cafe': [item('heron-1', 'Blue Heron Coffee', 'Q99900002', ['001'])],
        'amenity/atm': [item('atm-1', 'Lakeside Bank ATM', 'Q99900003', ['001'])],
        'shop/new_thing': [item('new-1', 'Newthing', undefined, ['ca'])],
      },
      [entity('Q99900001', 'Maple Mart', ['Maple-Mart', 'Maple Mart Inc.', 'MM'], ['https://www.maplemart.example/'], { fr: 'Marché Érable' })],
    ),
  );
  const ca = merchant(packs, 'CA', 'maple-mart-q99900001');
  assert.ok(ca);
  assert.deepEqual(ca.kinds, ['supermarket', 'department-store']);
  assert.deepEqual(ca.names, ['Maple Mart', 'Maple Mart Supercentre', 'maple mart foods', 'Marché Érable']);
  assert.deepEqual(ca.domains, ['maplemart.example']);
  assert.equal(ca.source, 'nsi');
  assert.equal(ca.short, false);
  // Only the department store reaches the US.
  assert.deepEqual(merchant(packs, 'US', 'maple-mart-q99900001')?.kinds, ['department-store']);
  assert.equal(merchant(packs, 'FR', 'maple-mart-q99900001'), undefined);
  // Worldwide brands are in every pack; ATMs and unknown paths in none.
  for (const cc of ['CA', 'US', 'FR']) assert.ok(merchant(packs, cc, 'blue-heron-coffee-q99900002'));
  assert.ok(!packs.get('CA')?.merchants.some((m) => m.brand.includes('Lakeside')));
  assert.deepEqual(report.unknownPaths, ['shop/new_thing']);
  assert.equal(report.countries.find((c) => c.country === 'CA')?.worldwide, 1);
});

test('aliases are filtered, brands that are common words are short', () => {
  const { packs } = buildPacks(
    inputs(
      {
        'shop/department_store': [item('target-1', 'Target', 'Q99900010', ['us'])],
        'amenity/fuel': [item('pb-1', 'PB', 'Q99900011', ['us'])],
        'shop/supermarket': [
          item('acorn-1', 'Acorn Foods', 'Q99900012', ['us'], { matchNames: ['acorn', 'savings', 'mt', '1234', 'Pinecone Market'] }),
          item('pine-1', 'Pinecone Market', 'Q99900013', ['us']),
        ],
      },
      [entity('Q99900012', 'Acorn Foods', ['Acorn Foods Corporation', 'A very long alias that is a description of the company, not a name', 'Chicago'])],
    ),
  );
  assert.equal(merchant(packs, 'US', 'target-q99900010')?.short, true, 'a stoplist word');
  assert.equal(merchant(packs, 'US', 'pb-q99900011')?.short, true, 'under four letters');
  // No digits only, at least 3 letters, no stoplist word, no legal name, not too long, not a place, not another brand's name.
  assert.deepEqual(merchant(packs, 'US', 'acorn-foods-q99900012')?.names, ['Acorn Foods', 'acorn']);
});

test('merchants with no Wikidata item take NSI\'s id; ids fit the pack limits', () => {
  assert.equal(merchantId('Maple Mart', 'Q483551', undefined), 'maple-mart-q483551');
  assert.equal(merchantId('全家', 'Q10891564', undefined), 'brand-q10891564');
  assert.equal(merchantId('x', undefined, 'corner-shop-0a1b2c'), 'corner-shop-0a1b2c');
  assert.ok(merchantId('a'.repeat(80), 'Q123456789', undefined).length <= 64);
});

test('names the matcher would clean to less: places never cut one, noise does', () => {
  const { packs, report } = buildPacks(
    inputs(
      {
        'shop/supermarket': [
          item('north-1', 'Northwind Canada', 'Q99900020', ['ca']),
          item('old-1', 'Old Toronto', 'Q99900021', ['ca']),
          item('fisk-1', 'Fisker Inc', 'Q99900023', ['ca']),
          item('mart-1', 'Lakeview Mart', 'Q99900022', ['ca'], { matchNames: ['lakeview mart toronto', 'lakeview mart vancouver bc'] }),
        ],
      },
      [entity('Q99900022', 'Lakeview Mart', ['Lakeview Mart Canada', 'Lakeview Interac'])],
    ),
  );
  const ca = packs.get('CA');
  const r = report.countries.find((c) => c.country === 'CA');
  // The matcher tries Northwind Canada and Old Toronto whole before CANADA
  // and TORONTO go as places: no shortened name, nothing reported, and the
  // places stay.
  assert.deepEqual(merchant(packs, 'CA', 'northwind-canada-q99900020')?.names, ['Northwind Canada']);
  assert.deepEqual(merchant(packs, 'CA', 'old-toronto-q99900021')?.names, ['Old Toronto']);
  assert.ok(ca?.noise.places.includes('CANADA'));
  assert.ok(ca?.noise.places.includes('TORONTO'));
  assert.deepEqual(r?.uncut, []);
  // Noise still cuts: Fisker Inc cleans to `fisker`, which becomes a name too.
  assert.deepEqual(merchant(packs, 'CA', 'fisker-inc-q99900023')?.names, ['Fisker Inc', 'fisker']);
  assert.deepEqual(r?.cutNames, [{ name: 'Fisker Inc', added: 'fisker', merchant: 'fisker-inc-q99900023' }]);
  // Aliases that clean to the brand are harmless; one that cleans to something else goes.
  assert.deepEqual(merchant(packs, 'CA', 'lakeview-mart-q99900022')?.names, ['Lakeview Mart', 'lakeview mart toronto', 'lakeview mart vancouver bc', 'Lakeview Mart Canada']);
  assert.ok(ca?.noise.words.includes('INTERAC'));
});

test('cut is the matcher\'s cleaning of noise and places', () => {
  const noise = [['pos'], ['visa', 'debit']];
  const places = [['on'], ['toronto'], ['new', 'york']];
  assert.deepEqual(cut(['pos', 'tim', 'hortons', 'toronto', 'on'], noise, places), ['tim', 'hortons']);
  assert.deepEqual(cut(['visa', 'debit', 'shop', 'new', 'york'], noise, places), ['shop']);
  assert.deepEqual(cut(['toronto', 'on'], noise, places), ['on'], 'never down to nothing');
  assert.deepEqual(cut(['pos'], noise, places), ['pos']);
});

test('the online list: its kinds first, refused when Wikidata names another item', () => {
  const { packs, report } = buildPacks(
    inputs(
      { 'shop/electronics': [item('fruit-1', 'Fruitco', 'Q99900030', ['001'], { displayName: 'Fruitco Store' })] },
      [entity('Q99900030', 'Fruitco', [], ['https://fruitco.example']), entity('Q99900031', 'Something Else'), entity('Q99900033', 'Streamly', ['Streamly Inc'], ['https://www.streamly.example/ca'])],
      {
        lists: lists({
          online: [
            { brand: 'Fruitco', wikidata: 'Q99900030', kinds: ['software'], countries: ['*'] },
            { brand: 'Wrongly', wikidata: 'Q99900031', kinds: ['streaming'], countries: ['CA'] },
            { brand: 'Missing', wikidata: 'Q99900032', kinds: ['streaming'], countries: ['CA'] },
            { brand: 'Streamly', wikidata: 'Q99900033', kinds: ['streaming'], countries: ['CA'], domains: ['streamly.ca'] },
          ],
          processors: [
            { prefix: 'FRUITCO.EXAMPLE/BILL', wikidata: 'Q99900030', role: 'merchant' },
            { prefix: 'NOPE*', wikidata: 'Q99900099', role: 'merchant' },
            { prefix: 'SQ *', name: 'Square', role: 'processor' },
            { prefix: 'LU *', name: 'Only Here', role: 'processor', countries: ['FR'] },
          ],
        }),
      },
    ),
  );
  const fruit = merchant(packs, 'CA', 'fruitco-q99900030');
  assert.deepEqual(fruit?.kinds, ['software', 'electronics']);
  assert.equal(fruit?.source, 'nsi', 'NSI brought it in');
  const streamly = merchant(packs, 'CA', 'streamly-q99900033');
  assert.equal(streamly?.source, 'ilconto');
  assert.deepEqual(streamly?.domains, ['streamly.ca', 'streamly.example']);
  assert.equal(merchant(packs, 'US', 'streamly-q99900033'), undefined);
  assert.deepEqual(report.onlineRefused.map((r) => r.brand), ['Wrongly', 'Missing']);
  assert.deepEqual(packs.get('CA')?.processors, [
    { prefix: 'FRUITCO.EXAMPLE/BILL', merchant: 'fruitco-q99900030', role: 'merchant' },
    { prefix: 'SQ *', name: 'Square', role: 'processor' },
  ]);
  assert.equal(packs.get('FR')?.processors.length, 3);
});

test('overrides drop, rename and re-kind', () => {
  const { packs } = buildPacks(
    inputs(
      { 'shop/supermarket': [item('a-1', 'Alpha Grocer', 'Q99900040', ['ca', 'us']), item('b-1', 'Beta Grocer', undefined, ['ca'])] },
      [],
      {
        lists: lists({
          overrides: {
            Q99900040: { kinds: ['convenience'], add_names: ['ALPHA GRO'], short: true, countries: ['CA'], why: 'test' },
            'nsi:b-1': { drop: true, why: 'test' },
          },
        }),
      },
    ),
  );
  const alpha = merchant(packs, 'CA', 'alpha-grocer-q99900040');
  assert.deepEqual([alpha?.kinds, alpha?.names, alpha?.short], [['convenience'], ['Alpha Grocer', 'ALPHA GRO'], true]);
  assert.deepEqual(merchant(packs, 'US', 'alpha-grocer-q99900040')?.kinds, ['supermarket']);
  assert.equal(merchant(packs, 'CA', 'b-1'), undefined);
});

test('an item merged into another of the same brand where both are in a pack', () => {
  const { packs } = buildPacks(
    inputs(
      {
        'shop/supermarket': [item('w-1', 'Wonder Mart', 'Q99900050', ['ca'])],
        'amenity/fuel': [item('w-2', 'Wonder Mart', 'Q99900051', ['ca', 'us'], { displayName: 'Wonder Mart Fuel' })],
      },
      [],
      { lists: lists({ overrides: { Q99900051: { merge_into: 'Q99900050', why: 'test' } } }) },
    ),
  );
  assert.deepEqual(packs.get('CA')?.merchants.map((m) => [m.id, m.names, m.kinds]), [['wonder-mart-q99900050', ['Wonder Mart', 'Wonder Mart Fuel'], ['supermarket', 'fuel']]]);
  assert.deepEqual(packs.get('US')?.merchants.map((m) => m.id), ['wonder-mart-q99900051'], 'alone where the other is not');
});

test('the pack has its sources, notices, kinds and MCC table', () => {
  const { packs } = buildPacks(inputs({ 'shop/supermarket': [item('a-1', 'Alpha Grocer', 'Q99900040', ['ca'])] }));
  const ca = packs.get('CA');
  assert.equal(ca?.licence, 'BSD-3-Clause AND CC0-1.0');
  assert.match(ca?.sources[0]?.notice ?? '', /^Copyright \d{4}, name-suggestion-index contributors/);
  assert.match(ca?.sources[0]?.notice ?? '', /DISCLAIMED/);
  assert.deepEqual(ca?.sources.map((s) => s.licence), ['BSD-3-Clause', 'CC0-1.0', 'CC0-1.0']);
  assert.deepEqual(ca?.mcc, { '3000': 'airline', '5411': 'supermarket' });
  assert.ok(ca?.kinds.some((k) => k.key === 'marketplace'));
});

test('the MCC table refuses codes the list lacks and ranges whose descriptions differ', () => {
  const l = lists({ mcc: { ranges: [{ from: '3000', to: '3999', kind: 'airline', irs: 'Airlines' }], codes: { '9999': 'supermarket' } } });
  const { problems } = mccTable(l, [
    { mcc: '3000', description: 'UNITED', irs: 'Airlines' },
    { mcc: '3501', description: 'HOLIDAY INNS', irs: 'Hotels/Motels/Inns/Resorts' },
  ]);
  assert.equal(problems.length, 2);
});

test('domains and the online check', () => {
  assert.equal(domainOf('https://www.Netflix.example/ca/'), 'netflix.example');
  assert.equal(domainOf('https://www2.shop.example'), 'shop.example');
  assert.equal(domainOf('not a url'), null);
  assert.equal(domainOf('http://localhost'), null);
  assert.ok(namesBrand(entity('Q1', 'Fruitco Inc.'), 'Fruitco'));
  assert.ok(!namesBrand(entity('Q1', 'Other'), 'Fruitco'));
});
