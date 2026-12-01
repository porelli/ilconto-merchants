// SPDX-License-Identifier: AGPL-3.0-or-later
// Text as Il Conto's matcher folds it (crates/merchants/src/text.rs and
// crates/datapacks/src/common.rs, at the pinned commit): NFKD, accents and
// case off, words of letters and digits, apostrophes joining. The builder
// compares names, noise and places the way the matcher will, so what it
// filters is what the matcher would have confused. The matcher itself is
// never reimplemented here: the golden sets run Il Conto's own
// (`ilconto merchants match`).

const LETTER_OR_DIGIT = /[\p{Alphabetic}\p{N}]/u;
const MARK = /\p{M}/u;
const JOINS = new Set(["'", '’', '`', 'ʼ']);

/** The words of `text`, folded as the matcher folds a card line. */
export function words(text: string): string[] {
  const out: string[] = [];
  let word = '';
  for (const raw of text.normalize('NFKD')) {
    for (const c of raw.toLowerCase()) {
      if (MARK.test(c)) continue;
      if (LETTER_OR_DIGIT.test(c)) {
        word += c;
        continue;
      }
      if (JOINS.has(c) && word !== '') continue;
      if (word !== '') out.push(word);
      word = '';
    }
  }
  if (word !== '') out.push(word);
  return out;
}

/** A name's key: its words joined by one space (the matcher's exact tier). */
export function nameKey(text: string): string {
  return words(text).join(' ');
}

/** Its letters and digits only, folded: Il Conto's `word_key`. */
export function wordKey(text: string): string {
  return words(text).join('');
}

/** How many letters `text` has. */
export function letters(text: string): number {
  let n = 0;
  for (const c of text) if (/\p{Alphabetic}/u.test(c)) n += 1;
  return n;
}

/** How many Latin letters `text` has. */
export function latinLetters(text: string): number {
  let n = 0;
  for (const c of text.normalize('NFKD')) if (/\p{Script=Latin}/u.test(c)) n += 1;
  return n;
}

/** A pack slug (`^[a-z0-9]+(-[a-z0-9]+)*$`) of `text`, at most `max` long. */
export function slug(text: string, max = 64): string {
  const folded = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’`ʼ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = folded.slice(0, max).replace(/-+$/g, '');
  return cut;
}

export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
