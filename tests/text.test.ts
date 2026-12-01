// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { letters, nameKey, slug, wordKey, words } from '../src/text.ts';

test('words fold as Il Conto folds a card line', () => {
  // The examples of crates/merchants/src/text.rs's own test.
  assert.deepEqual(words('SQ *BLUE HERON 1234 VANCOUVER'), ['sq', 'blue', 'heron', '1234', 'vancouver']);
  assert.deepEqual(words("TST* JOE'S"), ['tst', 'joes']);
  assert.deepEqual(words('Maple-Mart #3051'), ['maple', 'mart', '3051']);
  assert.deepEqual(words('Café Crème.'), ['cafe', 'creme']);
  assert.deepEqual(words('ﬁne  food'), ['fine', 'food']);
  assert.deepEqual(words("'quoted' . *"), ['quoted']);
  assert.equal(nameKey('  Wal-Mart  '), 'wal mart');
  assert.equal(wordKey('Non-Registered'), 'nonregistered');
  assert.equal(letters('7-Eleven'), 6);
});

test('slugs are pack slugs', () => {
  assert.equal(slug('Tim Hortons'), 'tim-hortons');
  assert.equal(slug("McDonald's"), 'mcdonalds');
  assert.equal(slug('Société Générale'), 'societe-generale');
  assert.equal(slug('7-Eleven'), '7-eleven');
  assert.equal(slug('全家'), '');
  assert.equal(slug('a'.repeat(70)).length, 64);
  assert.equal(slug('ab-cd-ef', 6), 'ab-cd');
});
