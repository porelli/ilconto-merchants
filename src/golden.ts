// SPDX-License-Identifier: AGPL-3.0-or-later
// The golden sets (design §11.4, ADR-0008): golden/<cc>.jsonl, one object
// a line, synthetic descriptions written by hand in the styles banks print,
// never a real statement line:
//
//   {"line": "WAL-MART #3051", "merchant": "walmart-q483551", "kind": "supermarket"}
//   {"line": "COOP 1234", "kind": "supermarket"}              the kind alone (several shops share the name)
//   {"line": "TARGET SAVINGS TRANSFER", "none": true}           must not match
//   {"line": "...", "card": false, ...}                         not a card line (short names never match)
//   {"line": "...", "mcc": "5411", "kind": "supermarket"}       the bank's merchant category code: it gives the kind
//   {"line": "...", "type": "XFER", ...}                        the transaction type: it decides whether it is a card line
//   {"line": "...", "place_country": "FR", "country": "FR", ...}  the merchant's country the bank states; `country`: the pack expected to know it
//   {"line": "...", "currency": "EUR", "account_currency": "EUR", ...}  the currency charged, and the account's (default the pack's country's)
//
// A line crossing a border is matched with every other country's pack
// "abroad", as an instance with all of them (Il Conto ADR-1238): a stated
// country first, then the golden file's own, then the guesses (a foreign
// currency's countries, which must agree, and a country code ending the
// line), a guess only through a strong tier.
//
// Every line goes through the pinned Il Conto's matcher, as an import gives
// it (`description`, `mcc`, `kind` the transaction type, `place_country`,
// `currency`, `account_currency`). A run fails when
// any `none` line matches, or when the share of expected lines matched
// falls below the previous release's.

import fs from 'node:fs';

import { type Matched, match } from './ilconto.ts';

export interface GoldenLine {
  line: string;
  merchant?: string;
  kind?: string;
  none?: boolean;
  card?: boolean;
  /** The bank's merchant category code. */
  mcc?: string;
  /** The transaction type (OFX `TRNTYPE`, a CAMT code); it wins over `card`. */
  type?: string;
  /** The merchant's country the bank states (ISO 3166-1 alpha-2 or alpha-3). */
  place_country?: string;
  /** The currency charged (ISO 4217), and the account's. */
  currency?: string;
  account_currency?: string;
  /** The country whose pack must know it (upper case): a line crossing a border. */
  country?: string;
  note?: string;
}

export function readGolden(file: string): GoldenLine[] {
  if (!fs.existsSync(file)) return [];
  const out: GoldenLine[] = [];
  for (const [i, raw] of fs.readFileSync(file, 'utf8').split('\n').entries()) {
    if (raw.trim() === '') continue;
    const line = JSON.parse(raw) as GoldenLine;
    const where = `${file}:${i + 1}`;
    if (typeof line.line !== 'string' || line.line.trim() === '') throw new Error(`${where}: no line`);
    if (line.none === true && (line.merchant !== undefined || line.kind !== undefined)) throw new Error(`${where}: a none line expects nothing`);
    if (line.none !== true && line.merchant === undefined && line.kind === undefined) throw new Error(`${where}: expects neither a merchant, a kind nor none`);
    if (line.mcc !== undefined && !/^[0-9]{4}$/.test(line.mcc)) throw new Error(`${where}: an mcc is four digits`);
    if (line.type !== undefined && (typeof line.type !== 'string' || line.type.trim() === '')) throw new Error(`${where}: an empty type`);
    if (line.type !== undefined && line.card !== undefined) throw new Error(`${where}: a type decides the card line, so no card`);
    if (line.place_country !== undefined && !/^[A-Z]{2,3}$/.test(line.place_country)) throw new Error(`${where}: a place_country is an ISO code`);
    for (const c of [line.currency, line.account_currency]) if (c !== undefined && !/^[A-Z]{3}$/.test(c)) throw new Error(`${where}: a currency is an ISO 4217 code`);
    if (line.country !== undefined && (line.none === true || !/^[A-Z]{2}$/.test(line.country))) throw new Error(`${where}: a country is the expected pack's code, on a line expecting a match`);
    out.push(line);
  }
  return out;
}

export interface GoldenResult {
  expected: number;
  matched: number;
  share: number;
  /** `none` lines that matched: each fails the build. */
  falseMatches: { line: string; found: string }[];
  misses: { line: string; want: string; got: string }[];
}

/** The line as the report shows it, with its code and type. */
const shown = (l: GoldenLine): string =>
  [l.line, l.mcc && `[MCC ${l.mcc}]`, l.type && `[${l.type}]`, l.place_country && `[in ${l.place_country}]`, l.currency && `[paid in ${l.currency}]`].filter(Boolean).join(' ');

const said = (m: Matched): string =>
  m.found === null
    ? `nothing (cleaned: ${m.cleaned})`
    : `${m.found.merchant_id ?? m.found.brand ?? '-'} ${m.found.kind ?? '-'} (${m.found.tier}${m.found.country ? `, ${m.found.country}` : ''})`;

/** Whether the answer is what the line expects. */
export function meets(want: GoldenLine, got: Matched): boolean {
  if (want.none === true) return got.found === null;
  if (got.found === null) return false;
  if (want.merchant !== undefined && got.found.merchant_id !== want.merchant) return false;
  if (want.merchant === undefined && got.found.merchant_id !== null) return false;
  if (want.country !== undefined && got.found.country !== want.country) return false;
  return want.kind === undefined || got.found.kind === want.kind;
}

/** Scores `answers` (in `lines`' order) against `lines`. */
export function score(lines: GoldenLine[], answers: Matched[]): GoldenResult {
  const result: GoldenResult = { expected: 0, matched: 0, share: 1, falseMatches: [], misses: [] };
  lines.forEach((want, i) => {
    const got = answers[i];
    if (got === undefined) throw new Error(`no answer for ${want.line}`);
    if (want.none === true) {
      if (!meets(want, got)) result.falseMatches.push({ line: shown(want), found: said(got) });
      return;
    }
    result.expected += 1;
    if (meets(want, got)) result.matched += 1;
    else result.misses.push({ line: shown(want), want: `${want.merchant ?? '(kind only)'} ${want.kind ?? ''}`.trim(), got: said(got) });
  });
  result.share = result.expected === 0 ? 1 : result.matched / result.expected;
  return result;
}

/** Runs `lines` through the matcher on `pack`, with the `abroad` packs (card and other lines apart), and scores them. */
export function runGolden(bin: string, pack: string, lines: GoldenLine[], abroad: string[] = []): GoldenResult {
  const card = lines.map((l, i) => [l, i] as const).filter(([l]) => l.card !== false);
  const other = lines.map((l, i) => [l, i] as const).filter(([l]) => l.card === false);
  const answers: Matched[] = new Array(lines.length);
  for (const [set, isCard] of [[card, true], [other, false]] as const) {
    const inputs = set.map(([l]) => ({
      description: l.line,
      mcc: l.mcc,
      kind: l.type,
      place_country: l.place_country,
      currency: l.currency,
      account_currency: l.account_currency,
    }));
    const got = match(bin, pack, inputs, isCard, abroad);
    set.forEach(([, i], j) => {
      const answer = got[j];
      if (answer !== undefined) answers[i] = answer;
    });
  }
  return score(lines, answers);
}
