// SPDX-License-Identifier: AGPL-3.0-or-later
// The Name Suggestion Index's curated brand files, at the release the
// lockfile pins (ADR-0002). Only these files are ever read:
//
// - dist/json/nsi.json: the curated entries (the repository's data/ built
//   into one file), BSD-3-Clause;
// - dist/json/featureCollection.json: NSI's own custom areas, which
//   locationSets name (`us-tx.geojson`), BSD-3-Clause;
// - LICENSE.md: the notice every copy carries.
//
// Never dist/json/filtered/*, or any "collected" names or OSM tag counts:
// those are names taken from the OpenStreetMap planet, ODbL data. Reading
// any other file of the package is refused.

import fs from 'node:fs';
import path from 'node:path';

import type * as GeoJSON from 'geojson';

export const NSI_FILES = ['dist/json/nsi.json', 'dist/json/featureCollection.json', 'LICENSE.md', 'package.json'] as const;
export type NsiFile = (typeof NSI_FILES)[number];

export interface NsiItem {
  id: string;
  displayName: string;
  locationSet: { include?: unknown[]; exclude?: unknown[] };
  matchNames?: string[];
  tags: Record<string, string>;
}

export interface NsiCategory {
  properties: { path: string };
  items: NsiItem[];
}

export interface Nsi {
  version: string;
  /** Only the `brands/` tree: shops and places people pay at. */
  brands: Map<string, NsiItem[]>;
  features: GeoJSON.FeatureCollection;
  /** LICENSE.md's notice, without its heading. */
  notice: string;
}

/** The package's directory under `root`. */
export const nsiDir = (root: string): string => path.join(root, 'node_modules', 'name-suggestion-index');

/** Reads one of NSI's allowed files; any other is refused. */
export function readNsiFile(dir: string, file: string): string {
  if (!(NSI_FILES as readonly string[]).includes(file)) {
    throw new Error(`refusing to read NSI's ${file}: only its curated files are read (ADR-0002)`);
  }
  return fs.readFileSync(path.join(dir, file), 'utf8');
}

/** The notice of NSI's LICENSE.md: the copyright line, conditions and disclaimer. */
export function noticeOf(licence: string): string {
  return licence
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('#'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function readNsi(dir: string): Nsi {
  const pkg = JSON.parse(readNsiFile(dir, 'package.json')) as { version: string; license: string };
  if (pkg.license !== 'BSD-3-Clause') throw new Error(`NSI's licence is now ${pkg.license}: check it before building (ADR-0002)`);
  const data = JSON.parse(readNsiFile(dir, 'dist/json/nsi.json')) as {
    _meta: { version: string };
    nsi: Record<string, NsiCategory>;
  };
  if (data._meta.version !== pkg.version) throw new Error(`nsi.json is ${data._meta.version}, the package ${pkg.version}`);
  const brands = new Map<string, NsiItem[]>();
  for (const [key, category] of Object.entries(data.nsi)) {
    if (!key.startsWith('brands/')) continue;
    brands.set(key.slice('brands/'.length), category.items);
  }
  const notice = noticeOf(readNsiFile(dir, 'LICENSE.md'));
  if (!/Copyright/.test(notice) || !/DISCLAIMED/.test(notice)) throw new Error("NSI's LICENSE.md no longer reads as BSD-3-Clause");
  return {
    version: pkg.version,
    brands,
    features: JSON.parse(readNsiFile(dir, 'dist/json/featureCollection.json')) as GeoJSON.FeatureCollection,
    notice,
  };
}
