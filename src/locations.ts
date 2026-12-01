// SPDX-License-Identifier: AGPL-3.0-or-later
// Which of our countries an NSI entry's `locationSet` reaches (ADR-0006),
// with NSI's own location library (@rapideditor/location-conflation, which
// validates the sets and resolves NSI's custom areas) and its country
// borders (@rapideditor/country-coder).
//
// A set reaches a country when one of its includes does and no exclude
// covers the whole country:
//
// - a country or region code (`ca`, `001`, `150`, `eu`, `gb-eng`) reaches
//   the countries inside it, and the country it is inside of;
// - a point (`[lon, lat, radius]`) reaches the country it is in;
// - a custom area (`us-tx.geojson`) reaches the countries a grid of points
//   inside it falls in (so a brand of Texas is in the US pack, and one of
//   the border towns of two countries is in both);
// - an exclude covers a whole country when it is that country's code, or a
//   region the country (or its capital: France and the UK have territories
//   outside Europe) is in. Excluded parts of a country (`ca-qc.geojson`)
//   leave the brand in its pack: the pack names brands, not branches.
//
// A region reaches a country when the country, or one of its parts (FR's
// metropolitan France, `fx`), is in it.

import * as countryCoder from '@rapideditor/country-coder';
import { LocationConflation } from '@rapideditor/location-conflation';
import type * as GeoJSON from 'geojson';

/** Each country's capital: where a country spanning several regions is. */
export const CAPITALS: Record<string, [number, number]> = {
  CA: [-75.7, 45.42],
  US: [-77.04, 38.9],
  AU: [149.13, -35.28],
  NZ: [174.78, -41.29],
  IT: [12.5, 41.9],
  FR: [2.35, 48.86],
  DE: [13.4, 52.52],
  LU: [6.13, 49.61],
  GB: [-0.13, 51.51],
};

type Ring = number[][];
type Polygon = Ring[];

/** Whether `point` is inside `ring` (ray casting). */
function inRing([x, y]: [number, number], ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi = 0, yi = 0] = ring[i] ?? [];
    const [xj = 0, yj = 0] = ring[j] ?? [];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(point: [number, number], polygon: Polygon): boolean {
  const [outer, ...holes] = polygon;
  return outer !== undefined && inRing(point, outer) && !holes.some((hole) => inRing(point, hole));
}

function polygons(geometry: GeoJSON.Geometry | null | undefined): Polygon[] {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

/** Up to `n` x `n` grid points inside each polygon of `geometry`, and a vertex of each when none fall inside. */
export function pointsInside(geometry: GeoJSON.Geometry | null | undefined, n = 12): [number, number][] {
  const out: [number, number][] = [];
  for (const polygon of polygons(geometry)) {
    const outer = polygon[0] ?? [];
    const xs = outer.map((p) => p[0] ?? 0);
    const ys = outer.map((p) => p[1] ?? 0);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    let found = 0;
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        const p: [number, number] = [x0 + ((i + 0.5) * (x1 - x0)) / n, y0 + ((j + 0.5) * (y1 - y0)) / n];
        if (inPolygon(p, polygon)) {
          out.push(p);
          found += 1;
        }
      }
    }
    const first = outer[0];
    if (found === 0 && first !== undefined) out.push([first[0] ?? 0, first[1] ?? 0]);
  }
  return out;
}

export class Locations {
  readonly loco: LocationConflation;
  readonly countries: string[];
  #sets = new Map<string, Set<string>>();
  #areas = new Map<string, Set<string>>();

  /** `countries`: the ISO codes built for, upper case. */
  constructor(features: GeoJSON.FeatureCollection, countries: string[]) {
    this.loco = new LocationConflation(features as GeoJSON.FeatureCollection<GeoJSON.Geometry | null>);
    this.countries = countries.map((c) => c.toUpperCase());
  }

  /** The countries (of ours) the area `id` (`us-tx.geojson`) has points in. */
  #area(id: string): Set<string> {
    let found = this.#areas.get(id);
    if (found === undefined) {
      found = new Set();
      const feature = this.loco.resolveLocation(id).feature as GeoJSON.Feature;
      for (const point of pointsInside(feature.geometry)) {
        const code = countryCoder.iso1A2Code(point);
        if (code !== null && this.countries.includes(code)) found.add(code);
      }
      this.#areas.set(id, found);
    }
    return found;
  }

  /** The countries of ours `location` reaches. */
  #reaches(location: unknown): Set<string> {
    const valid = this.loco.validateLocation(location as Parameters<LocationConflation['validateLocation']>[0]);
    if (valid.type === 'point') {
      const [lon = 0, lat = 0] = valid.location as number[];
      const code = countryCoder.iso1A2Code([lon, lat]);
      return new Set(code !== null && this.countries.includes(code) ? [code] : []);
    }
    if (valid.type === 'geojson') return this.#area(String(valid.location));
    const code = String(valid.location);
    return new Set(
      this.countries.filter(
        (cc) =>
          countryCoder.isIn(cc, code) === true ||
          countryCoder.isIn(code, cc) === true ||
          countryCoder.featuresIn(cc).some((part) => part.properties.id !== undefined && countryCoder.isIn(part.properties.id, code) === true),
      ),
    );
  }

  /** Whether `location` covers all of `country`. */
  #covers(location: unknown, country: string): boolean {
    const valid = this.loco.validateLocation(location as Parameters<LocationConflation['validateLocation']>[0]);
    if (valid.type !== 'countrycoder') return false;
    const code = String(valid.location);
    const capital = CAPITALS[country];
    return countryCoder.isIn(country, code) === true || (capital !== undefined && countryCoder.isIn(capital, code) === true);
  }

  /** The countries of ours `locationSet` reaches (upper case). Throws on a set NSI's library refuses. */
  countriesOf(locationSet: { include?: unknown[]; exclude?: unknown[] }): Set<string> {
    const key = JSON.stringify(locationSet);
    let found = this.#sets.get(key);
    if (found === undefined) {
      this.loco.validateLocationSet(locationSet as Parameters<LocationConflation['validateLocationSet']>[0]);
      found = new Set();
      for (const include of locationSet.include ?? []) for (const cc of this.#reaches(include)) found.add(cc);
      for (const exclude of locationSet.exclude ?? []) for (const cc of [...found]) if (this.#covers(exclude, cc)) found.delete(cc);
      this.#sets.set(key, found);
    }
    return found;
  }

  /** Whether the set is worldwide (`001`) without exclusions. */
  static worldwide(locationSet: { include?: unknown[]; exclude?: unknown[] }): boolean {
    return (locationSet.include ?? []).some((l) => String(l).toLowerCase() === '001') && (locationSet.exclude ?? []).length === 0;
  }
}
