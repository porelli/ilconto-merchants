#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""A prototype of Il Conto's `shops` packs (its design of 2026-12-03, part B,
B5.2 steps 2 to 4 and B5.3), to measure them before anything is built.

Reads what `run-on-host.sh` exported with osmium from one country's
Geofabrik extract:

  shops.geojsonseq   features with shop=* or one of the amenities kept
  bounds.geojsonseq  boundary=administrative areas

and writes, in OUT:

  shops/<cc>-<subdivision>[-<part>].json   the B5.3 files, ODbL-1.0
  report.json                              the counts the design asks for

Not the builder (no checker, no golden set, no change guard, no signing).
Needs Python 3.10+ and shapely 2. The output is OpenStreetMap data under
the ODbL: it stays out of git (`out/` is ignored).
"""

from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import os
import sys
import unicodedata

from shapely import STRtree
from shapely.geometry import Point, shape

AMENITIES = {
    "restaurant", "cafe", "fast_food", "fuel", "bar", "pub", "pharmacy",
    "ice_cream", "marketplace", "car_rental", "cinema",
}
SKIPPED_SHOPS = {"vacant", "no"}
LIFECYCLE = ("disused", "abandoned")
MAX_BYTES = 4 * 1024 * 1024
BRAND_MIN = 3
NOTICE = (
    "© OpenStreetMap contributors. Available under the Open Database "
    "Licence 1.0: https://opendatacommons.org/licenses/odbl/1-0/"
)
# Per country (the CC0 list `lists/shop-countries.json` of B5.2 step 3,
# inline for the prototype): the municipal admin_levels, the first that
# holds a shop giving its city; the levels below whose names are other
# names of that city; the subdivision's level; the languages whose
# `name:<lang>` a city keeps. Canada (measured 2026-12-03): Quebec's and
# BC's municipalities are at 8, but Ontario's, Alberta's, Manitoba's,
# Saskatchewan's and Newfoundland's single-tier cities (Toronto, Calgary,
# Winnipeg) at 6, with Toronto's former boroughs (North York) at 9.
COUNTRIES = {
    "CA": {"municipal": ["8", "6"], "localities": ["9", "10"], "subdivision": "4",
           "languages": ["en", "fr"]},
}
JOINS = {"'", "’", "`", "ʼ"}


def words(text: str) -> list[str]:
    """Il Conto's folding (crates/merchants/src/text.rs): NFKD, marks and
    case off, words of letters and digits, apostrophes joining."""
    out: list[str] = []
    word = ""
    for c in unicodedata.normalize("NFKD", text).lower():
        if unicodedata.category(c).startswith("M"):
            continue
        if c.isalpha() or c.isnumeric():
            word += c
            continue
        if c in JOINS and word:
            continue
        if word:
            out.append(word)
        word = ""
    if word:
        out.append(word)
    return out


def key(text: str) -> str:
    return " ".join(words(text))


def read_seq(path: str):
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip().lstrip("\x1e")
            if line:
                yield json.loads(line)


def osm_ref(feature: dict) -> str | None:
    """`n123`, `w123`, `r123` from osmium's `--add-unique-id=type_id`
    (`n123`, `w123`, `r123`; areas from ways are `w`, from relations `r`)."""
    fid = str(feature.get("id", ""))
    if fid[:1] in ("n", "w", "r") and fid[1:].isdigit():
        return fid
    if fid[:1] == "a" and fid[1:].isdigit():
        # osmium's area ids: 2 * way id, or 2 * relation id + 1.
        n = int(fid[1:])
        return f"r{n // 2}" if n % 2 else f"w{n // 2}"
    return None


def point_of(geometry: dict) -> Point | None:
    if not geometry:
        return None
    if geometry["type"] == "Point":
        return Point(geometry["coordinates"])
    try:
        geom = shape(geometry)
    except Exception:  # noqa: BLE001 - a broken geometry is skipped and counted
        return None
    if geom.is_empty:
        return None
    if geom.geom_type in ("Polygon", "MultiPolygon"):
        return geom.representative_point()
    return geom.interpolate(0.5, normalized=True) if hasattr(geom, "interpolate") else geom.centroid


def load_kinds(path: str) -> dict[str, str | None]:
    """OSM `shop/<v>` and `amenity/<v>` to Il Conto's kinds: the builder's
    own CC0 list (lists/nsi-paths.json uses the same keys, which is what
    B5.2's lists/shop-tags.json will hold). No NSI data is read."""
    with open(path, encoding="utf-8") as f:
        paths = json.load(f)["paths"]
    kinds = {k: v for k, v in paths.items() if k.startswith(("shop/", "amenity/"))}
    kinds.setdefault("amenity/marketplace", "marketplace")
    return kinds


class Areas:
    def __init__(self, items: list[tuple[object, dict]]):
        self.geoms = [g for g, _ in items]
        self.props = [p for _, p in items]
        self.tree = STRtree(self.geoms) if self.geoms else None

    def holding(self, point: Point) -> list[dict]:
        if self.tree is None:
            return []
        idx = self.tree.query(point, predicate="within")
        found = [(self.geoms[i].area, self.props[i]) for i in idx]
        found.sort(key=lambda t: t[0])
        return [p for _, p in found]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--country", default="CA")
    ap.add_argument("--shops", required=True)
    ap.add_argument("--bounds", required=True)
    ap.add_argument("--kinds", required=True, help="lists/nsi-paths.json")
    ap.add_argument("--extract-date", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    cc = args.country.upper()
    conf = COUNTRIES[cc]
    kinds = load_kinds(args.kinds)
    langs = conf["languages"]

    # Boundaries: subdivisions and municipalities.
    subs: list[tuple[object, dict]] = []
    munis: list[tuple[object, dict]] = []
    by_level: dict[str, list] = collections.defaultdict(list)
    for f in read_seq(args.bounds):
        p = f.get("properties") or {}
        level = str(p.get("admin_level", ""))
        if level not in [conf["subdivision"]] + conf["municipal"] + conf["localities"] or not p.get("name"):
            continue
        try:
            geom = shape(f["geometry"])
        except Exception:  # noqa: BLE001
            continue
        if geom.is_empty or geom.geom_type not in ("Polygon", "MultiPolygon"):
            continue
        if level == conf["subdivision"]:
            code = p.get("ISO3166-2") or p.get("ref:ISO3166-2")
            if code and code.upper().startswith(cc + "-"):
                subs.append((geom, {"code": code.upper(), "name": p["name"]}))
        else:
            names = [p["name"]]
            for k in [f"name:{lang}" for lang in langs] + ["alt_name", "official_name", "short_name"]:
                for v in str(p.get(k, "")).split(";"):
                    if v.strip():
                        names.append(v.strip())
            try:
                population = int(str(p.get("population", "")).replace(",", "").replace(" ", ""))
            except ValueError:
                population = None
            area = (geom, {"id": osm_ref(f) or p["name"], "name": p["name"], "names": names,
                           "population": population, "level": level})
            by_level[level].append(area)
            if level in conf["municipal"]:
                munis.append(area)
    sub_areas = Areas(subs)
    muni_levels = [(lv, Areas(by_level[lv])) for lv in conf["municipal"]]
    locality_areas = Areas([a for lv in conf["localities"] for a in by_level[lv]])
    print(f"subdivisions {len(subs)}, areas by level { {lv: len(v) for lv, v in by_level.items()} }",
          file=sys.stderr)

    counts = collections.Counter()
    by_kind = collections.Counter()
    by_tag = collections.Counter()
    unmapped = collections.Counter()
    city_source = collections.Counter()
    city_level = collections.Counter()
    addr_vs_boundary = collections.Counter()
    shops: list[dict] = []
    seen: set[str] = set()
    for f in read_seq(args.shops):
        p = f.get("properties") or {}
        ref = osm_ref(f)
        if ref is None:
            counts["no_id"] += 1
            continue
        if ref in seen:
            # osmium exports a closed way both as a line and as an area.
            counts["duplicate_export"] += 1
            continue
        seen.add(ref)
        counts["features"] += 1
        shop = p.get("shop")
        amenity = p.get("amenity")
        if shop and shop not in SKIPPED_SHOPS:
            tag = f"shop/{shop}"
        elif amenity in AMENITIES:
            tag = f"amenity/{amenity}"
        else:
            counts["not_a_shop"] += 1
            continue
        if any(p.get(k) == "yes" for k in LIFECYCLE):
            # `disused:shop=*` and the like never match the filter (it
            # reads `shop` and `amenity`); a shop marked `disused=yes` does.
            counts["lifecycle"] += 1
            continue
        name = (p.get("name") or "").strip()
        if not name:
            counts["unnamed"] += 1
            continue
        kind = kinds.get(tag, "unmapped")
        if kind is None:
            counts["not_a_card_place"] += 1
            continue
        if kind == "unmapped":
            unmapped[tag] += 1
            kind = None
        point = point_of(f.get("geometry"))
        if point is None:
            counts["no_geometry"] += 1
            continue
        sub = sub_areas.holding(point)
        muni = []
        for _, areas in muni_levels:
            muni = areas.holding(point)
            if muni:
                break
        localities = [n for a in locality_areas.holding(point) for n in a["names"]] if muni else []
        city_level[muni[0]["level"] if muni else "none"] += 1
        addr_city = (p.get("addr:city") or "").strip()
        shops.append({
            "ref": ref, "name": name, "kind": kind, "tag": tag,
            "brand": (p.get("brand:wikidata") or "").split(";")[0].strip() or None,
            "sub": sub[0]["code"] if sub else f"{cc}-XX",
            "muni": muni[0] if muni else None,
            "addr_city": addr_city or None,
            "localities": localities,
        })
        counts["kept"] += 1
        by_kind[kind or "(unmapped)"] += 1
        by_tag[tag] += 1
        if addr_city and muni:
            city_source["addr_city_and_boundary"] += 1
            muni_keys = {key(n) for n in muni[0]["names"] + localities}
            addr_vs_boundary["same" if key(addr_city) in muni_keys else "different"] += 1
        elif addr_city:
            city_source["addr_city_only"] += 1
        elif muni:
            city_source["boundary_only"] += 1
        else:
            city_source["none"] += 1
    print(f"kept {counts['kept']} of {counts['features']}", file=sys.stderr)

    # Cities per subdivision: a shop's addr:city when it has one, else its
    # municipality. An addr:city whose key names the municipality holding
    # it joins that city (and adds its spelling).
    files: dict[str, dict] = {}
    for s in shops:
        sub = files.setdefault(s["sub"], {"cities": {}, "shops": []})
        cities = sub["cities"]
        if s["addr_city"]:
            ck = key(s["addr_city"])
            muni = s["muni"]
            if muni and ck in {key(n) for n in muni["names"] + s["localities"]}:
                cid = ("m", muni["id"])
                c = cities.setdefault(cid, {"name": muni["name"], "names": set(muni["names"])})
                c["names"].add(s["addr_city"])
            else:
                cid = ("a", ck)
                c = cities.setdefault(cid, {"name": s["addr_city"], "names": set()})
                c["names"].add(s["addr_city"])
        elif s["muni"]:
            muni = s["muni"]
            cid = ("m", muni["id"])
            cities.setdefault(cid, {"name": muni["name"], "names": set(muni["names"])})
        else:
            continue
        if cid[0] == "m":
            cities[cid]["names"].update(s["localities"])
        sub["shops"].append((cid, s))
    no_city = sum(1 for s in shops if not s["addr_city"] and not s["muni"])

    built_at = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out_dir = os.path.join(args.out, "shops")
    os.makedirs(out_dir, exist_ok=True)
    report_files = []
    totals = collections.Counter()
    brand_wikidata = 0
    for code in sorted(files):
        sub = files[code]
        shop_list = sub["shops"]
        brand_count = collections.Counter(s["brand"] for _, s in shop_list if s["brand"])
        brand_wikidata += sum(brand_count.values())
        # Cut by city into parts under MAX_BYTES: city ids in order of name.
        city_ids = sorted(sub["cities"], key=lambda c: (key(sub["cities"][c]["name"]), c))
        by_city = collections.defaultdict(list)
        for cid, s in shop_list:
            by_city[cid].append(s)
        parts = [city_ids]
        while True:
            docs = [render(cc, code, i + 1, len(parts), part, sub["cities"], by_city, brand_count,
                           built_at, args.extract_date) for i, part in enumerate(parts)]
            sizes = [len(d) for d in docs]
            if max(sizes) <= MAX_BYTES:
                break
            n = len(parts) + 1
            step = -(-len(city_ids) // n)
            parts = [city_ids[i:i + step] for i in range(0, len(city_ids), step)]
        for i, d in enumerate(docs):
            suffix = f"-{i + 1}" if len(docs) > 1 else ""
            fname = f"{cc.lower()}-{code.split('-', 1)[1].lower()}{suffix}.json"
            with open(os.path.join(out_dir, fname), "wb") as fh:
                fh.write(d)
            parsed = json.loads(d)
            report_files.append({
                "file": fname, "bytes": len(d), "cities": len(parsed["cities"]),
                "shops_listed": len(parsed["shops"]), "brands": len(parsed["brands"]),
            })
            totals["bytes"] += len(d)
            totals["cities"] += len(parsed["cities"])
            totals["shops_listed"] += len(parsed["shops"])
            totals["brands"] += len(parsed["brands"])
        totals["shops_with_city"] += len(shop_list)

    kept = counts["kept"]
    report = {
        "country": cc,
        "extract": args.extract_date,
        "built_at": built_at,
        "features_read": counts["features"],
        "dropped": {k: counts[k] for k in
                    ("not_a_shop", "lifecycle", "unnamed", "no_id", "duplicate_export", "not_a_card_place",
                     "no_geometry")},
        "shops_named": kept,
        "shops_without_city": no_city,
        "shops_in_files": totals["shops_with_city"],
        "city_source": dict(city_source),
        "boundary_level": dict(city_level),
        "addr_city_vs_boundary": dict(addr_vs_boundary),
        "cities": totals["cities"],
        "brand_wikidata": {"shops": brand_wikidata,
                           "share": round(brand_wikidata / totals["shops_with_city"], 4)
                           if totals["shops_with_city"] else 0},
        "listed": {"shop_rows": totals["shops_listed"], "brand_rows": totals["brands"]},
        "bytes": totals["bytes"],
        "files": report_files,
        "by_kind": {k: {"shops": v, "share": round(v / kept, 4)} for k, v in by_kind.most_common()},
        "top_tags": dict(by_tag.most_common(40)),
        "unmapped_tags": dict(unmapped.most_common(40)),
        "unmapped_shops": sum(unmapped.values()),
        "subdivisions": {c: len(files[c]["shops"]) for c in sorted(files)},
        "coverage": coverage(munis, shops),
    }
    with open(os.path.join(args.out, "report.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
    print(json.dumps({k: report[k] for k in ("shops_named", "shops_without_city", "cities", "bytes")}),
          file=sys.stderr)
    return 0


BANDS = [(0, 1_000), (1_000, 10_000), (10_000, 100_000), (100_000, 1_000_000), (1_000_000, None)]


def coverage(munis, shops) -> dict:
    """How OSM's shops spread over municipalities (by the boundary holding
    each shop): how many have any, and shops per 1,000 people by size,
    for the municipalities whose boundary carries `population`."""
    per = collections.Counter(s["muni"]["id"] for s in shops if s["muni"])
    ids = {}
    for _, m in munis:
        ids.setdefault(m["id"], m)
    bands = []
    for lo, hi in BANDS:
        ms = [m for m in ids.values() if m["population"] is not None
              and m["population"] >= lo and (hi is None or m["population"] < hi)]
        people = sum(m["population"] for m in ms)
        n = sum(per[m["id"]] for m in ms)
        bands.append({
            "population": f"{lo}-{hi}" if hi else f"{lo}+", "municipalities": len(ms),
            "with_a_shop": sum(1 for m in ms if per[m["id"]]), "shops": n,
            "shops_per_1000_people": round(1000 * n / people, 2) if people else None,
        })
    top = per.most_common()
    total = sum(per.values())
    return {
        "municipalities": len(ids),
        "with_a_shop": sum(1 for i in ids if per[i]),
        "with_population": sum(1 for m in ids.values() if m["population"] is not None),
        "by_population": bands,
        "share_in_top_10": round(sum(n for _, n in top[:10]) / total, 4) if total else 0,
        "share_in_top_50": round(sum(n for _, n in top[:50]) / total, 4) if total else 0,
    }


def render(cc, code, part, parts, city_ids, cities, by_city, brand_count, built_at, extract) -> bytes:
    city_rows = []
    shop_rows = []
    brand_cities: dict[str, list[int]] = collections.defaultdict(list)
    brand_kinds: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for cid in city_ids:
        c = cities[cid]
        idx = len(city_rows)
        names = sorted({n for n in c["names"] if key(n)}, key=lambda n: (key(n), n))
        city_rows.append({"name": c["name"], "names": names})
        for s in sorted(by_city[cid], key=lambda s: (key(s["name"]), s["ref"])):
            b = s["brand"]
            if b and brand_count[b] >= BRAND_MIN:
                if not brand_cities[b] or brand_cities[b][-1] != idx:
                    brand_cities[b].append(idx)
                brand_kinds[b][s["kind"]] += 1
                continue
            shop_rows.append([s["ref"], s["name"], idx, s["kind"], b])
    brands = [[b, brand_cities[b], brand_kinds[b].most_common(1)[0][0]] for b in sorted(brand_cities)]
    doc = {
        "schema_version": 1, "type": "shops",
        "id": f"{cc.lower()}-{code.split('-', 1)[1].lower()}" + (f"-{part}" if parts > 1 else ""),
        "version": f"{dt.date.today().year}.{dt.date.today().month}.0",
        "licence": "ODbL-1.0",
        "country": cc, "subdivision": code, "part": part, "parts": parts,
        "built": {"at": built_at, "extract": extract},
        "sources": [{
            "id": "osm", "name": "OpenStreetMap", "url": "https://www.openstreetmap.org/copyright",
            "licence": "ODbL-1.0", "notice": NOTICE,
        }],
        "cities": city_rows,
        "shops": shop_rows,
        "brands": brands,
    }
    return json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


if __name__ == "__main__":
    sys.exit(main())
