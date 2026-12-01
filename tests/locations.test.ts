// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Locations, pointsInside } from '../src/locations.ts';
import { nsiDir, readNsi } from '../src/sources/nsi.ts';
import { ROOT } from '../src/main.ts';

const ALL = ['CA', 'US', 'AU', 'NZ', 'IT', 'FR', 'DE', 'LU', 'GB'];
const nsi = readNsi(nsiDir(ROOT));
const at = new Locations(nsi.features, ALL);
const of = (include: unknown[], exclude: unknown[] = []): string[] => [...at.countriesOf({ include, exclude })].sort();

test('codes reach the countries in them and the one they are in', () => {
  assert.deepEqual(of(['001']), [...ALL].sort());
  assert.deepEqual(of(['ca']), ['CA']);
  assert.deepEqual(of(['ca', 'us']), ['CA', 'US']);
  assert.deepEqual(of(['eu']), ['DE', 'FR', 'IT', 'LU']);
  assert.deepEqual(of(['150']), ['DE', 'FR', 'GB', 'IT', 'LU']);
  assert.deepEqual(of(['gb-eng']), ['GB']);
  assert.deepEqual(of(['jp']), []);
});

test('excluding a country, or a region it is in, leaves it out; excluding a part leaves it in', () => {
  assert.deepEqual(of(['001'], ['us']).includes('US'), false);
  assert.deepEqual(of(['001'], ['150']), ['AU', 'CA', 'NZ', 'US']);
  assert.deepEqual(of(['ca'], ['ca-qc.geojson']), ['CA']);
});

test('points and custom areas reach the countries they are in', () => {
  assert.deepEqual(of([[-123.12, 49.28]]), ['CA']);
  assert.deepEqual(of([[6.13, 49.61, 5]]), ['LU']);
  assert.deepEqual(of(['ca-qc.geojson']), ['CA']);
  assert.deepEqual(of(['de-by.geojson']), ['DE']);
  assert.deepEqual(of(['au-nsw.geojson']), ['AU']);
});

test('a set NSI\'s library refuses throws', () => {
  assert.throws(() => at.countriesOf({ include: ['nowhere.geojson'] }));
  assert.ok(Locations.worldwide({ include: ['001'] }));
  assert.ok(!Locations.worldwide({ include: ['001'], exclude: ['us'] }));
});

test('grid points fall inside a polygon, with a vertex for one too small', () => {
  const square = { type: 'Polygon' as const, coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] };
  const points = pointsInside(square, 4);
  assert.equal(points.length, 16);
  assert.ok(points.every(([x, y]) => x > 0 && x < 10 && y > 0 && y < 10));
  const holed = { type: 'Polygon' as const, coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[1, 1], [9, 1], [9, 9], [1, 9], [1, 1]]] };
  assert.ok(pointsInside(holed, 4).every(([x, y]) => x < 1 || x > 9 || y < 1 || y > 9));
  assert.deepEqual(pointsInside(null), []);
});
