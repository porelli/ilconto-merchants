// SPDX-License-Identifier: AGPL-3.0-or-later
// The builder's command line: one run, start to end (design §11.2).
//
//   node src/main.ts build --out <dir> [--previous <dir>] [--work <dir>]
//       [--countries CA,US,...] [--accept-large-change] [--maxlag 5] [--pause 6500]
//   node src/main.ts new-key <path>      writes <path>.key and <path>.pub (minisign -G -W's files)
//   node src/main.ts verify <dir> <pub>  checks a release as Il Conto's refresh would; prints
//       `verified: index and <n> packs, key <id>` when it passes
//   node src/main.ts public-key <key>    prints a secret key file's public key line
//
// Environment: ILCONTO_BIN, the pinned Il Conto's binary (scripts/ilconto-bin.sh);
// MERCHANTS_MINISIGN_KEY (the secret key file's text) and, for an
// encrypted key, MERCHANTS_MINISIGN_PASSWORD to sign; MERCHANTS_REPOSITORY_URL,
// this repository's https URL (the packs' `ilconto` source, default
// REPOSITORY_URL); MERCHANTS_CONTACT_URL, the same, for the User-Agent.
//
// Exit codes: 0 published; 1 a check failed (nothing to publish); 3 a pack
// was held back by the change guard (the rest is ready; the run's report
// says why, for the issue).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { buildPacks, wikidataIds, languagesOf } from './build.ts';
import { runGolden, readGolden, type GoldenResult } from './golden.ts';
import { check } from './ilconto.ts';
import { readLists } from './lists.ts';
import { Locations } from './locations.ts';
import { newKey, readSecretKey } from './minisign.ts';
import { checkRelease, place, readPrevious, signRelease, verifiedLine, writeRelease, INDEX } from './release.ts';
import { fetchMcc, MCC_COMMIT, parseMcc } from './sources/mcc.ts';
import { nsiDir, readNsi } from './sources/nsi.ts';
import { entities } from './sources/wikidata.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const COUNTRIES = ['CA', 'US', 'AU', 'NZ', 'IT', 'FR', 'DE', 'LU', 'GB'];
/** This repository, public since 2026-12-11 (the packs' `ilconto` source). */
export const REPOSITORY_URL = 'https://github.com/porelli/ilconto-merchants';

const log = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

async function mccList(work: string): Promise<ReturnType<typeof parseMcc>> {
  const file = path.join(work, `mcc-${MCC_COMMIT}.json`);
  if (fs.existsSync(file)) return parseMcc(fs.readFileSync(file, 'utf8'));
  const list = await fetchMcc();
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list.map((m) => ({ mcc: m.mcc, edited_description: m.description, irs_description: m.irs }))));
  return list;
}

export async function build(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string' },
      previous: { type: 'string' },
      work: { type: 'string', default: path.join(ROOT, 'work') },
      countries: { type: 'string', default: COUNTRIES.join(',') },
      'accept-large-change': { type: 'boolean', default: false },
      maxlag: { type: 'string', default: '5' },
      pause: { type: 'string', default: process.env.MERCHANTS_CONTACT_URL ? '1000' : '6500' },
      'built-at': { type: 'string' },
    },
  });
  if (values.out === undefined) throw new Error('--out <dir> is needed');
  const bin = process.env.ILCONTO_BIN;
  if (!bin) throw new Error('set ILCONTO_BIN to the pinned Il Conto binary (scripts/ilconto-bin.sh prints it)');
  const countries = values.countries.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
  const at = values['built-at'] ? new Date(values['built-at']) : new Date();
  const builtAt = `${at.toISOString().slice(0, 19)}Z`;
  const day = builtAt.slice(0, 10);
  const work = values.work;

  const lists = readLists(path.join(ROOT, 'lists'));
  const nsi = readNsi(nsiDir(ROOT));
  log(`nsi ${nsi.version}: ${[...nsi.brands.values()].reduce((s, i) => s + i.length, 0)} brand entries`);
  const mcc = await mccList(work);
  log(`mcc: ${mcc.length} codes`);
  const locations = new Locations(nsi.features, countries);
  const ids = wikidataIds(nsi, lists, locations, countries);
  const languages = [...new Set(countries.flatMap((cc) => languagesOf(lists, cc)))].sort();
  log(`wikidata: ${ids.length} items in ${languages.join(', ')}`);
  const wikidata = await entities(work, day, ids, languages, { log, maxlag: Number(values.maxlag), pause: Number(values.pause) });

  const repositoryUrl = process.env.MERCHANTS_REPOSITORY_URL || REPOSITORY_URL;
  const { packs, report } = buildPacks({ nsi, wikidata, wikidataDay: day, mcc, lists, countries, builtAt, repositoryUrl });
  const previous = readPrevious(values.previous);
  const placed = place(packs, previous, at, values['accept-large-change']);
  writeRelease(values.out, placed);

  // Il Conto's checker, then the golden sets through its matcher.
  let failed = false;
  const checks: Record<string, string> = {};
  const golden: Record<string, GoldenResult & { previous?: number }> = {};
  for (const p of placed) {
    const file = path.join(values.out, 'merchants', `${p.pack.id}.json`);
    const checked = check(bin, file);
    checks[p.country] = checked.output;
    if (!checked.passed) {
      failed = true;
      log(`FAIL ${p.country}: ${checked.output}`);
    }
    const lines = readGolden(path.join(ROOT, 'golden', `${p.pack.id}.jsonl`));
    const out = values.out;
    const abroad = placed.filter((o) => o !== p).map((o) => path.join(out, 'merchants', `${o.pack.id}.json`));
    const result: GoldenResult & { previous?: number } = runGolden(bin, file, lines, abroad);
    const before = previous.report?.golden?.[p.country]?.share;
    if (before !== undefined) result.previous = before;
    golden[p.country] = result;
    if (result.falseMatches.length > 0) {
      failed = true;
      for (const f of result.falseMatches) log(`FAIL ${p.country} golden: ${JSON.stringify(f.line)} must not match, matched ${f.found}`);
    }
    if (before !== undefined && result.share + 1e-9 < before) {
      failed = true;
      log(`FAIL ${p.country} golden: ${(result.share * 100).toFixed(1)}% matched, the last release ${(before * 100).toFixed(1)}%`);
    }
  }

  const key = process.env.MERCHANTS_MINISIGN_KEY;
  let signed = false;
  if (!failed && key) {
    const signer = readSecretKey(key, process.env.MERCHANTS_MINISIGN_PASSWORD ?? '');
    signRelease(values.out, signer, Math.floor(at.getTime() / 1000));
    const problems = checkRelease(values.out, signer.publicKey);
    if (problems.length > 0) throw new Error(`the release doesn't hold:\n- ${problems.join('\n- ')}`);
    signed = true;
  } else {
    const problems = checkRelease(values.out);
    if (problems.length > 0) throw new Error(`the release doesn't hold:\n- ${problems.join('\n- ')}`);
  }

  const held = placed.filter((p) => p.status === 'held back');
  const summary = {
    built: builtAt,
    nsi: nsi.version,
    mcc: MCC_COMMIT,
    wikidata: { day, items: wikidata.size, asked: ids.length },
    ilconto: JSON.parse(fs.readFileSync(path.join(ROOT, 'ilconto-pin.json'), 'utf8')).commit as string,
    signed,
    packs: placed.map((p) => ({
      country: p.country,
      version: p.pack.version,
      status: p.status,
      bytes: p.bytes.length,
      merchants: p.pack.merchants.length,
      held: p.held,
      change: p.change && { previous: p.change.previous, now: p.change.now, added: p.change.added.length, removed: p.change.removed.length, changed: p.change.changed.length },
    })),
    golden: Object.fromEntries(Object.entries(golden).map(([cc, g]) => [cc, { share: g.share, matched: g.matched, expected: g.expected, previous: g.previous, false_matches: g.falseMatches, misses: g.misses }])),
    checks,
    build: report,
  };
  fs.writeFileSync(path.join(values.out, 'report.json'), `${JSON.stringify(summary, null, 2)}\n`);
  fs.writeFileSync(path.join(values.out, 'report.md'), reportMarkdown(summary, placed));
  for (const p of summary.packs) {
    const g = golden[p.country];
    log(`${p.country} ${p.version} ${p.status}: ${p.merchants} merchants, ${(p.bytes / 1024).toFixed(0)} KiB; golden ${g?.matched}/${g?.expected}${p.held ? `; HELD BACK: ${p.held}` : ''}`);
  }
  if (failed) {
    // Nothing of a failed run may be published: no signature was made.
    fs.rmSync(path.join(values.out, INDEX));
    return 1;
  }
  return held.length > 0 ? 3 : 0;
}

/** The report a maintainer reads, and the held-back issue's body. */
function reportMarkdown(summary: { built: string; nsi: string; packs: { country: string; version: string; status: string; bytes: number; merchants: number; held?: string }[]; golden: Record<string, { share: number; matched: number; expected: number; false_matches: unknown[]; misses: { line: string; want: string; got: string }[] }> }, placed: ReturnType<typeof place>): string {
  const lines = [`# Merchant packs, ${summary.built}`, '', `NSI ${summary.nsi}.`, '', '| Country | Version | Status | Merchants | Size | Golden |', '|---|---|---|---|---|---|'];
  for (const p of summary.packs) {
    const g = summary.golden[p.country];
    lines.push(`| ${p.country} | ${p.version} | ${p.status} | ${p.merchants} | ${(p.bytes / 1024).toFixed(0)} KiB | ${g ? `${g.matched}/${g.expected}` : '-'} |`);
  }
  for (const p of placed.filter((x) => x.status === 'held back')) {
    lines.push('', `## ${p.country} held back: ${p.held}`, '', 'Run the workflow by hand with `accept_large_change` once the change is understood.', '');
    for (const [what, ids] of [['Removed', p.change?.removed ?? []], ['Added', p.change?.added ?? []], ['Changed', p.change?.changed ?? []]] as const) {
      if (ids.length > 0) lines.push(`- ${what} (${ids.length}): ${ids.slice(0, 200).join(', ')}${ids.length > 200 ? ', ...' : ''}`);
    }
  }
  for (const [cc, g] of Object.entries(summary.golden)) {
    if (g.misses.length === 0) continue;
    lines.push('', `## ${cc}: golden lines not matched`, '');
    for (const m of g.misses) lines.push(`- \`${m.line}\`: wanted ${m.want}, got ${m.got}`);
  }
  return `${lines.join('\n')}\n`;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'build') return build(rest);
  if (command === 'new-key' && rest[0] !== undefined) {
    const pair = newKey();
    fs.writeFileSync(`${rest[0]}.key`, pair.key, { mode: 0o600 });
    fs.writeFileSync(`${rest[0]}.pub`, pair.pub);
    log(`wrote ${rest[0]}.key (secret: never commit it) and ${rest[0]}.pub`);
    return 0;
  }
  if (command === 'public-key' && rest[0] !== undefined) {
    // Unencrypted keys only (the workflow's, `minisign -G -W`).
    process.stdout.write(`${readSecretKey(fs.readFileSync(rest[0], 'utf8')).publicKey}\n`);
    return 0;
  }
  if (command === 'verify' && rest[0] !== undefined && rest[1] !== undefined) {
    const pub = fs.readFileSync(rest[1], 'utf8').split('\n').filter((l) => l && !l.startsWith('untrusted comment:'))[0] ?? '';
    const problems = checkRelease(rest[0], pub);
    for (const p of problems) log(p);
    if (problems.length > 0) return 1;
    process.stdout.write(`${verifiedLine(rest[0], pub)}\n`);
    return 0;
  }
  log('usage: node src/main.ts build --out <dir> [...] | new-key <path> | verify <dir> <key.pub> | public-key <key>');
  return 2;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      log(`ilconto-merchants: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
