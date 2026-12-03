#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Would OpenStreetMap shops help name a household's card transactions?

Run on the Il Conto server with a personal API token: it reads the last
months of transactions through Il Conto's API (never the database), tries
each card line with a stated place against the prototype shops files the
way Il Conto's design of 2026-12-03 (B5.6) would, and, counted apart, each
line without one with the city at the end of its description (the
design's weaker clue, question 4), and prints aggregate
numbers only: counts and shares, never a transaction, payee, amount or
place. A sample of at most 50 candidate matches is written to a local
file (mode 600) for the household to review on the server; it is never
printed.

    ILCONTO_TOKEN=ilc_... python3 measure_shops.py --server http://localhost:8080 \
        --shops shops/ [--months 24] [--sample shops-sample.json]

Python 3.9 or newer, standard library only. See README.md.
"""

from __future__ import annotations

import argparse
import collections
import datetime as dt
import glob
import json
import os
import re
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

# Il Conto's matcher's constants (crates/merchants/src/index.rs).
SHORT_LETTERS = 4
TRUNCATED_LETTERS = 12
PREFIX_LENGTHS = 8
CITY_PREFIX_LETTERS = 8  # B5.6 step 1: a cut city name, 8 letters or more
# The fuzzy pass (not in B5.6): Jaro-Winkler on the cleaned words.
FUZZY_MIN = 0.92
FUZZY_MARGIN = 0.03
SAMPLE_MAX = 50
CARD_ACCOUNTS = {"credit_card", "asset"}
JOINS = {"'", "’", "`", "ʼ"}
MARKS = {"*", "#", "/"}
OSM_TYPES = {"n": "node", "w": "way", "r": "relation"}
# Codes a source may leave after the city ("VANCOUVER BC"): cut once,
# counted apart, as B5.6 matches the place whole.
TRAILING_CODES = {
    "ca", "can", "canada", "bc", "ab", "sk", "mb", "on", "qc", "pq", "nb", "ns", "pe", "pei",
    "nl", "nf", "yt", "nt", "nu",
}
HERE = os.path.dirname(os.path.abspath(__file__))
# Lines the account rule would call card lines that aren't paid at a shop,
# by their description, first pattern that matches. Il Conto's transfer
# signs (crates/rules/src/sorting.rs TRANSFER_SIGNS) less `interac`, which
# Canadian debit purchases carry too ("INTERAC RETAIL PURCHASE", a noise
# word in lists/countries.json), with e-Transfers counted apart.
NOT_SHOP = [
    ("e_transfer", re.compile(
        r"\b(e-?\s?transfers?|e-?tfr|etrf|autodeposit|virement\s+interac|send\s+money)\b", re.I)),
    ("bill_payment", re.compile(
        r"\b(bpay|bill\s*(payment|pmt|pay)|pay\s*bill|online\s+(bill\s+)?payment|pre-?authori[sz]ed"
        r"|paiement\s+de\s+facture|payment\s*-?\s*thank\s+you|pmt)\b", re.I)),
    ("fee", re.compile(
        r"\b(fees?|service\s+charge|nsf|overdraft|od\s+charge|frais|annual\s+charge)\b", re.I)),
    ("interest", re.compile(r"\b(interest|int[eé]r[eê]ts?)\b", re.I)),
    ("transfer_to_own_account", re.compile(
        r"\b(transfers?|xfer|tfr|virements?|sweep|withdrawal\s+to|deposit\s+from|to\s+(savings|chequing|checking))\b",
        re.I)),
]
# A place read from the end of the description: at most this many words.
DESCRIPTION_CITY_WORDS = 3


# ---------------------------------------------------------------- text


def _fold(text: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFKD", text).lower() if not unicodedata.category(c).startswith("M")
    )


def tokens(text: str) -> list[str]:
    """Words of letters and digits, folded as Il Conto folds them, with
    `*`, `#` and `/` kept as marks (crates/merchants/src/text.rs, less its
    website reading)."""
    out: list[str] = []
    word = ""
    for c in _fold(text):
        if c.isalpha() or c.isnumeric():
            word += c
            continue
        if c in JOINS and word:
            continue
        if word:
            out.append(word)
        word = ""
        if c in MARKS:
            out.append(c)
    if word:
        out.append(word)
    return out


def words(text: str) -> list[str]:
    return [t for t in tokens(text) if t not in MARKS]


def key(text: str) -> str:
    return " ".join(words(text))


def letters(text: str) -> int:
    return sum(1 for c in text if c.isalpha())


def jaro_winkler(a: str, b: str) -> float:
    if a == b:
        return 1.0
    la, lb = len(a), len(b)
    if not la or not lb:
        return 0.0
    reach = max(la, lb) // 2 - 1
    ma = [False] * la
    mb = [False] * lb
    m = 0
    for i, c in enumerate(a):
        for j in range(max(0, i - reach), min(lb, i + reach + 1)):
            if not mb[j] and b[j] == c:
                ma[i] = mb[j] = True
                m += 1
                break
    if not m:
        return 0.0
    t = 0
    j = 0
    for i in range(la):
        if ma[i]:
            while not mb[j]:
                j += 1
            if a[i] != b[j]:
                t += 1
            j += 1
    jaro = (m / la + m / lb + (m - t / 2) / m) / 3
    prefix = 0
    for x, y in zip(a[:4], b[:4]):
        if x != y:
            break
        prefix += 1
    return jaro + prefix * 0.1 * (1 - jaro)


# ---------------------------------------------------------------- cleaning


class Cleaner:
    """A card line's words as the merchant matcher's `clean` leaves them
    (crates/merchants/src/matcher.rs): processors cut at the start, store
    numbers and words with digits dropped, the country's noise words
    dropped anywhere, then the trailing places cut one at a time, each
    step a form, longest first."""

    def __init__(self, lists_dir: str, country: str):
        with open(os.path.join(lists_dir, "processors.json"), encoding="utf-8") as f:
            procs = json.load(f)["processors"]
        with open(os.path.join(lists_dir, "countries.json"), encoding="utf-8") as f:
            countries = json.load(f)
        self.prefixes = []
        for p in procs:
            if p.get("countries") and country not in p["countries"]:
                continue
            toks = tokens(p["prefix"])
            if any(t not in MARKS for t in toks):
                self.prefixes.append((toks, p["role"]))
        self.prefixes.sort(key=lambda p: -len(p[0]))
        conf = countries["countries"].get(country, {})
        glob_conf = countries.get("global", {})
        noise = list(conf.get("noise", [])) + list(glob_conf.get("noise", []))
        places = list(conf.get("places", [])) + list(glob_conf.get("places", []))
        self.noise = sorted((words(n) for n in noise if words(n)), key=lambda w: -len(w))
        self.places = sorted((words(p) for p in places if words(p)), key=lambda w: -len(w))

    def forms(self, text: str, place: str | None, digit_words: set[str]) -> list[list[str]]:
        toks = tokens(text)
        start = 0
        while start < len(toks):
            hit = next((p for p in self.prefixes if toks[start:start + len(p[0])] == p[0]), None)
            if hit is None:
                break
            if hit[1] == "merchant":
                return []  # a merchant's own prefix: the merchant pack's answer
            start += len(hit[0])
        toks = toks[start:]
        kept: list[str] = []
        for i, t in enumerate(toks):
            if t in MARKS:
                continue
            after_hash = i > 0 and toks[i - 1] == "#"
            if after_hash or (any(c.isnumeric() for c in t) and t not in digit_words):
                continue
            kept.append(t)
        out: list[str] = []
        i = 0
        while i < len(kept):
            n = next((n for n in self.noise if kept[i:i + len(n)] == n), None)
            if n:
                i += len(n)
            else:
                out.append(kept[i])
                i += 1
        places = list(self.places)
        if place and words(place):
            # The stated place is a place at the line's end too.
            places.append(words(place))
            places.sort(key=lambda w: -len(w))
        forms: list[list[str]] = []
        while out:
            n = next((len(p) for p in places if len(p) <= len(out) and out[-len(p):] == p), None)
            if not n:
                break
            forms.append(list(out))
            out = out[:-n]
        if out:
            forms.append(out)
        elif kept:
            forms.append([kept[-1]])
        return forms


# ---------------------------------------------------------------- shops


class Shops:
    """The shops files of one country: their cities by key, and per city
    its listed shops with their keys (brands listed by city alone carry
    no name: in Il Conto their names come from the merchant pack)."""

    def __init__(self, paths: list[str]):
        self.cities: dict[str, list[int]] = collections.defaultdict(list)
        self.city_names: list[str] = []
        self.by_city: dict[int, list[dict]] = collections.defaultdict(list)
        self.digit_words: set[str] = set()
        self.files = 0
        self.country = None
        for path in sorted(paths):
            with open(path, encoding="utf-8") as f:
                doc = json.load(f)
            if doc.get("type") != "shops":
                continue
            if doc.get("licence") != "ODbL-1.0":
                raise SystemExit(f"{os.path.basename(path)}: not an ODbL shops file")
            self.files += 1
            self.country = doc["country"]
            base = len(self.city_names)
            for i, c in enumerate(doc["cities"]):
                self.city_names.append(c["name"])
                for k in {key(n) for n in [c["name"]] + c.get("names", []) if key(n)}:
                    self.cities[k].append(base + i)
            for ref, name, city, kind, brand in doc["shops"]:
                w = words(name)
                if not w:
                    continue
                for x in w:
                    if any(ch.isnumeric() for ch in x):
                        self.digit_words.add(x)
                compact = "".join(w)
                self.by_city[base + city].append({
                    "ref": ref, "name": name, "kind": kind, "brand": brand,
                    "key": " ".join(w), "compact": compact, "words": len(w),
                    "short": letters(compact) < SHORT_LETTERS,
                })
        self.keys = sorted(self.cities)

    def find_city(self, place: str) -> tuple[list[int], str]:
        """The cities a stated place names (B5.6 step 1): its key exactly,
        else the one city whose key starts with it, for 8 letters or
        more. Several cities of one name (two provinces) are all tried."""
        k = key(place)
        if not k:
            return [], "none"
        exact = self.cities.get(k)
        if exact:
            return sorted(set(exact)), "exact"
        if letters(k) >= CITY_PREFIX_LETTERS:
            # One name the place starts, which every other name it starts
            # begins with: its cities (North Vancouver the city and the
            # district, and an `addr:city` "North Vancouver City") all tried.
            starts = sorted((kk for kk in self.keys if kk.startswith(k) and kk != k), key=len)
            if starts and all(kk.startswith(starts[0]) for kk in starts):
                return sorted({c for kk in starts for c in self.cities[kk]}), "cut"
        return [], "none"

    def find_city_or_cut(self, place: str) -> tuple[list[int], str]:
        found, how = self.find_city(place)
        if found:
            return found, how
        w = words(place)
        if len(w) > 1 and w[-1] in TRAILING_CODES:
            found, how = self.find_city(" ".join(w[:-1]))
            if found:
                return found, how + "_after_cutting_a_province_code"
        return [], "none"


def not_shop(description: str) -> str | None:
    """The first NOT_SHOP pattern the description matches."""
    return next((name for name, pattern in NOT_SHOP if pattern.search(description)), None)


def city_from_description(shops: Shops, description: str) -> tuple[str | None, str]:
    """The design's weaker clue (2026-12-03, question 4): a city the bank
    wrote at the end of the card description ("SOME SHOP TORONTO ON",
    "SOME SHOP NORTH VANCOUV"). Store numbers and one province or
    country code at the end are passed over; then the last three, two or
    one words, longest first, are looked up as a stated place is (exactly,
    or cut short for 8 letters or more). A word must stay before the
    city. The words as written, to be cut from the line, and how found."""
    w = words(description)
    while w and any(c.isnumeric() for c in w[-1]):
        w = w[:-1]
    cut_code = len(w) > 1 and w[-1] in TRAILING_CODES
    if cut_code:
        w = w[:-1]
    for n in range(min(DESCRIPTION_CITY_WORDS, len(w) - 1), 0, -1):
        place = " ".join(w[-n:])
        found, how = shops.find_city(place)
        if found:
            return place, how + ("_after_cutting_a_province_code" if cut_code else "")
    return None, "none"


def resolve(found: list[dict]):
    """One shop; several of one brand item: that one; several of one kind:
    the kind alone; else ambiguous (matcher.rs `resolve`)."""
    uniq = {s["ref"]: s for s in found}
    found = list(uniq.values())
    if not found:
        return None
    if len(found) == 1:
        return ("shop", found[0])
    brands = {s["brand"] for s in found}
    if len(brands) == 1 and None not in brands:
        return ("shop", found[0])
    kinds = {s["kind"] for s in found}
    if len(kinds) == 1 and None not in kinds:
        return ("kind", found[0])
    return ("ambiguous", None)


def match_in(shops: list[dict], forms: list[list[str]]):
    """The strongest tier with an answer, among one city's shops: exact
    (each form whole, short names too), prefix (the line's first words a
    whole name), compact (the first words' letters without spaces), cut
    short (the line's letters the start of one long name)."""
    if not forms or not shops:
        return None, None
    by_key = collections.defaultdict(list)
    by_compact = collections.defaultdict(list)
    most_words = 0
    longest = 0
    for s in shops:
        by_key[s["key"]].append(s)
        most_words = max(most_words, s["words"])
        if not s["short"]:
            by_compact[s["compact"]].append(s)
            longest = max(longest, len(s["compact"]))
    for form in forms:
        hit = by_key.get(" ".join(form))
        if hit:
            return resolve(hit), "exact"
    full = forms[0]
    for n in list(range(min(len(full) - 1, most_words), 0, -1))[:PREFIX_LENGTHS]:
        hit = [s for s in by_key.get(" ".join(full[:n]), []) if not s["short"]]
        if hit:
            return resolve(hit), "prefix"
    tried = 0
    for n in range(len(full), 0, -1):
        k = "".join(full[:n])
        if len(k) > longest:
            continue
        if tried == PREFIX_LENGTHS:
            break
        tried += 1
        if k in by_compact:
            return resolve(by_compact[k]), "compact"
    compact = "".join(forms[-1])
    if letters(compact) >= TRUNCATED_LETTERS:
        hit = [s for c, ss in by_compact.items() if c.startswith(compact) and c != compact for s in ss]
        if hit:
            r = resolve(hit)
            return (r if r and r[0] == "shop" else ("ambiguous", None)), "truncated"
    return None, None


def fuzzy_in(shops: list[dict], forms: list[list[str]]):
    """Not in B5.6: the one shop whose name is nearest the cleaned words
    by Jaro-Winkler, at least FUZZY_MIN and FUZZY_MARGIN above the next."""
    if not forms or not shops:
        return None
    line = " ".join(forms[-1])
    if letters(line) < SHORT_LETTERS:
        return None
    best = []
    for s in shops:
        if s["short"]:
            continue
        score = max(jaro_winkler(line, s["key"]), jaro_winkler(" ".join(forms[0]), s["key"]))
        best.append((score, s))
    best.sort(key=lambda t: -t[0])
    if not best or best[0][0] < FUZZY_MIN:
        return None
    if len(best) > 1 and best[1][0] > best[0][0] - FUZZY_MARGIN and best[1][1]["key"] != best[0][1]["key"]:
        return None
    return best[0][1]


def candidate(shops: Shops, cleaner: Cleaner, description: str, place: str):
    """(city found how, result kind, tier, shop, fuzzy shop)."""
    cities, how = shops.find_city_or_cut(place)
    if not cities:
        return how, None, None, None, None
    forms = cleaner.forms(description, place, shops.digit_words)
    answers = []
    for c in cities:
        r, tier = match_in(shops.by_city[c], forms)
        if r:
            answers.append((r, tier, c))
    shop_answers = [a for a in answers if a[0][0] == "shop"]
    if len(shop_answers) == 1:
        (_, s), tier, c = shop_answers[0]
        return how, "shop", tier, dict(s, city=shops.city_names[c]), None
    if len(shop_answers) > 1 or any(a[0][0] == "ambiguous" for a in answers):
        return how, "ambiguous", None, None, None
    if answers:
        (_, s), tier, c = answers[0]
        return how, "kind", tier, dict(s, city=shops.city_names[c]), None
    fz = [(fuzzy_in(shops.by_city[c], forms), c) for c in cities]
    fz = [(s, c) for s, c in fz if s]
    if len(fz) == 1:
        return how, None, None, None, dict(fz[0][0], city=shops.city_names[fz[0][1]])
    return how, None, None, None, None


# ---------------------------------------------------------------- the API


class Api:
    def __init__(self, server: str, token: str):
        self.server = server.rstrip("/")
        self.token = token
        self.calls = 0

    def get(self, path: str, params: dict | None = None):
        url = self.server + path
        if params:
            url += "?" + urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        req = urllib.request.Request(url, headers={
            "Authorization": f"Bearer {self.token}", "Accept": "application/json",
            "User-Agent": "ilconto-measure-shops/0.2",
        })
        self.calls += 1
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            # The path only: the query may hold transaction ids.
            raise SystemExit(f"Il Conto answered {e.code} to GET {path}") from None
        except urllib.error.URLError as e:
            raise SystemExit(f"could not reach Il Conto at {self.server}: {e.reason}") from None


def transactions(api: Api, start: dt.date, end: dt.date):
    cursor = None
    while True:
        page = api.get("/api/v1/transactions", {
            "from": start.isoformat(), "to": end.isoformat(), "limit": 500, "cursor": cursor,
        })
        yield from page["items"]
        cursor = page.get("next_cursor")
        if not cursor:
            return


def merchant_suggested(api: Api, ids: list[str]) -> set[str]:
    """The transactions with a pending payee suggestion from a merchant
    pack (a brand or a processor named)."""
    out: set[str] = set()
    for i in range(0, len(ids), 200):
        for s in api.get("/api/v1/payee-suggestions", {"transaction_ids": ",".join(ids[i:i + 200])}):
            reason = s.get("reason") or {}
            if reason.get("merchant_id") or reason.get("brand"):
                out.add(s["transaction_id"])
    return out


# ---------------------------------------------------------------- counting


def share(n: float, d: float) -> float:
    return round(n / d, 4) if d else 0.0


class Tally:
    """Counts and spend in one currency, printed as counts and shares."""

    def __init__(self):
        self.n = collections.Counter()
        self.spend = collections.Counter()

    def add(self, name: str, amount: float, main: bool):
        self.n[name] += 1
        if main:
            self.spend[name] += amount


def months_ago(today: dt.date, months: int) -> dt.date:
    y, m = today.year, today.month - months
    while m <= 0:
        y, m = y - 1, m + 12
    day = min(today.day, 28)
    return dt.date(y, m, day)


def agrees(payee: str, shop: str) -> bool:
    a, b = key(payee).replace(" ", ""), key(shop).replace(" ", "")
    if not a or not b:
        return False
    return a == b or a.startswith(b) or b.startswith(a) or jaro_winkler(a, b) >= 0.9


def not_card(t: dict, acct: dict) -> str | None:
    """Why a line isn't a card line, or None for one: a line with an MCC
    is; else a withdrawal, not a transfer, in a credit card or bank
    account, whose description doesn't say it's an e-Transfer, a bill
    payment, a fee, interest or a transfer (NOT_SHOP)."""
    if t.get("mcc"):
        return None
    if t["kind"] != "withdrawal":
        return "not_a_withdrawal"
    if t.get("transfer_id"):
        return "transfer"
    if t.get("transfer_mark"):
        return "marked_as_moved"
    if acct.get("kind") not in CARD_ACCOUNTS:
        return "other_account_kind"
    said = not_shop(t.get("original_description") or "")
    return "description_" + said if said else None


SOURCES = {"stated": "the place the source stated", "description": "the city at the end of the description"}


def measure(api: Api, shops: Shops, cleaner: Cleaner, months: int, today: dt.date, sample_path: str) -> dict:
    accounts = {a["id"]: a for a in api.get("/api/v1/accounts")}
    payees = {p["id"]: p["name"] for p in api.get("/api/v1/payees")}
    start = months_ago(today, months)
    rows = list(transactions(api, start, today))
    card = []
    kinds = collections.Counter()
    excluded = collections.Counter()
    payee_seen = collections.Counter()
    for t in rows:
        acct = accounts.get(t["account_id"]) or {}
        kinds[acct.get("kind", "unknown")] += 1
        why = not_card(t, acct)
        if t.get("payee_id"):
            payee_seen["all_lines_read"] += 1
            payee_seen[why or "card_lines"] += 1
        if why:
            excluded[why] += 1
        else:
            card.append((t, acct))
    currencies = collections.Counter(t["currency"] for t, _ in card)
    main_currency = currencies.most_common(1)[0][0] if currencies else None
    no_payee_ids = [t["id"] for t, _ in card if not t.get("payee_id")]
    suggested = merchant_suggested(api, no_payee_ids)

    tally = Tally()
    tiers = {src: collections.Counter() for src in SOURCES}
    city_how = {src: collections.Counter() for src in SOURCES}
    kinds_found = {src: collections.Counter() for src in SOURCES}
    checks = {src: collections.Counter() for src in SOURCES}
    sample = []

    def try_place(src: str, t: dict, bucket: str, place: str, amount: float, main: bool,
                  found_how: str | None = None) -> None:
        """Counts, under `src`, what the shops files say of one line and
        its place (`found_how`: how the description's city was read)."""
        p = "" if src == "stated" else "desc_"
        how, kind, tier, shop, fuzzy = candidate(shops, cleaner, t["original_description"], place)
        if found_how and how != "none":
            how = found_how
        if bucket == "unattributed":
            city_how[src][how] += 1
        if how == "none":
            tally.add(f"{p}{bucket}_city_unknown", amount, main)
            return
        tally.add(f"{p}{bucket}_city_found", amount, main)
        if kind == "shop":
            tally.add(f"{p}{bucket}_shop_candidate", amount, main)
        elif kind == "kind":
            tally.add(f"{p}{bucket}_kind_only", amount, main)
        elif kind == "ambiguous":
            tally.add(f"{p}{bucket}_ambiguous", amount, main)
        elif fuzzy:
            tally.add(f"{p}{bucket}_fuzzy_candidate_only", amount, main)
        if bucket == "unattributed" and kind in ("shop", "kind"):
            tiers[src][tier] += 1
            kinds_found[src][(shop or {}).get("kind") or "(unmapped)"] += 1
        if bucket == "with_payee" and (kind == "shop" or fuzzy):
            name = (shop or fuzzy)["name"]
            checks[src][("agrees" if agrees(payees.get(t["payee_id"], ""), name) else "differs")
                        + ("" if kind == "shop" else "_fuzzy")] += 1
        if bucket == "unattributed" and (kind == "shop" or fuzzy) and len(sample) < SAMPLE_MAX:
            s = shop or fuzzy
            sample.append({
                "date": t["date"], "description": t["original_description"], "place": place,
                "place_from": SOURCES[src], "amount": t["amount"], "currency": t["currency"],
                "candidate": s["name"], "kind": s["kind"], "city": s["city"],
                "osm": "https://www.openstreetmap.org/" + OSM_TYPES[s["ref"][0]] + "/" + s["ref"][1:],
                "how": tier or "fuzzy (Jaro-Winkler)",
            })

    for t, acct in card:
        main = t["currency"] == main_currency
        amount = abs(float(t["amount"]))
        tally.add("card", amount, main)
        acct_kind = acct.get("kind")
        tally.add(f"card_{acct_kind}", amount, main)
        if t.get("mcc"):
            tally.add("card_with_mcc", amount, main)
        attributed = bool(t.get("payee_id"))
        bucket = "unattributed"
        if attributed:
            bucket = "with_payee"
        elif t["id"] in suggested:
            bucket = "merchant_pack_suggestion"
        tally.add(bucket, amount, main)
        if bucket == "unattributed" and t.get("mcc"):
            tally.add("unattributed_with_mcc", amount, main)
        place = t.get("place")
        if not place:
            # The weaker clue, counted apart: a city at the description's end.
            tally.add(f"{bucket}_without_place", amount, main)
            if (t.get("place_country") or acct.get("country") or shops.country) != shops.country:
                tally.add(f"desc_{bucket}_other_country", amount, main)
                continue
            found, how = city_from_description(shops, t["original_description"])
            if not found:
                if bucket == "unattributed":
                    city_how["description"][how] += 1
                tally.add(f"desc_{bucket}_city_unknown", amount, main)
                continue
            try_place("description", t, bucket, found, amount, main, how)
            continue
        tally.add("card_with_place", amount, main)
        tally.add(f"{bucket}_with_place", amount, main)
        country = t.get("place_country") or acct.get("country") or shops.country
        if country != shops.country:
            tally.add(f"{bucket}_place_other_country", amount, main)
            continue
        try_place("stated", t, bucket, place, amount, main)

    write_sample(sample_path, sample)
    total = tally.n["card"]
    spend_total = tally.spend["card"]

    def block(name: str, of: str) -> dict:
        return {
            "count": tally.n[name],
            "share_of_" + of: share(tally.n[name], tally.n[of]),
            "spend_share_of_" + of: share(tally.spend[name], tally.spend[of]),
        }

    def found_blocks(src: str, p: str, of: str) -> dict:
        return {
            "city_not_in_shops_files": block(f"{p}unattributed_city_unknown", of),
            "city_found": block(f"{p}unattributed_city_found", of),
            "city_found_by": dict(city_how[src]),
            "shop_candidate": block(f"{p}unattributed_shop_candidate", of),
            "kind_only": block(f"{p}unattributed_kind_only", of),
            "ambiguous": block(f"{p}unattributed_ambiguous", of),
            "fuzzy_candidate_only": block(f"{p}unattributed_fuzzy_candidate_only", of),
            "tiers": dict(tiers[src]),
            "kinds": dict(kinds_found[src].most_common()),
        }

    said = {k[len("description_"):]: v for k, v in excluded.items() if k.startswith("description_")}
    return {
        "tool": "ilconto measure-shops 0.2",
        "months": months,
        "shops_files": shops.files,
        "transactions_read": len(rows),
        "transactions_by_account_kind": dict(kinds),
        "card_transactions": total,
        "card_rule": "a withdrawal, not a transfer, in a credit card or bank account, whose description "
                     "doesn't say e-Transfer, bill payment, fee, interest or transfer; or any line with an MCC",
        "not_card_lines": {
            "not_a_withdrawal": excluded["not_a_withdrawal"],
            "transfer": excluded["transfer"],
            "marked_as_moved_outside_il_conto": excluded["marked_as_moved"],
            "other_account_kind": excluded["other_account_kind"],
            "description_says": {name: said.get(name, 0) for name, _ in NOT_SHOP},
        },
        "payee_id_seen": {
            "payees_listed": len(payees),
            "all_lines_read": payee_seen["all_lines_read"],
            "card_lines": payee_seen["card_lines"],
            "not_card_lines_by_reason": {k: v for k, v in sorted(payee_seen.items())
                                         if k not in ("all_lines_read", "card_lines")},
        },
        "card_by_account_kind": {k: tally.n[f"card_{k}"] for k in sorted(CARD_ACCOUNTS)},
        "spend_shares_in": "the main currency's card spend" if main_currency else None,
        "card_in_other_currencies": total - currencies.get(main_currency, 0) if main_currency else 0,
        "with_mcc": block("card_with_mcc", "card"),
        "with_place": block("card_with_place", "card"),
        "with_payee": block("with_payee", "card"),
        "no_payee_but_merchant_pack_suggestion": block("merchant_pack_suggestion", "card"),
        "no_payee_no_merchant": block("unattributed", "card"),
        "no_payee_no_merchant_with_mcc": block("unattributed_with_mcc", "unattributed"),
        "no_payee_no_merchant_with_place": block("unattributed_with_place", "unattributed"),
        "of_those_with_place": {
            "place_in_another_country": block("unattributed_place_other_country", "unattributed_with_place"),
            **found_blocks("stated", "", "unattributed_with_place"),
        },
        "share_of_all_card_lines_given_a_shop": {
            "count": share(tally.n["unattributed_shop_candidate"], total),
            "spend": share(tally.spend["unattributed_shop_candidate"], spend_total),
        },
        "no_payee_no_merchant_without_place": block("unattributed_without_place", "unattributed"),
        "of_those_without_place_city_from_description": {
            "account_in_another_country": block("desc_unattributed_other_country", "unattributed_without_place"),
            **found_blocks("description", "desc_", "unattributed_without_place"),
        },
        "share_of_all_card_lines_given_a_shop_by_description_city": {
            "count": share(tally.n["desc_unattributed_shop_candidate"], total),
            "spend": share(tally.spend["desc_unattributed_shop_candidate"], spend_total),
        },
        "check_against_existing_payees": {
            "with_payee_with_place": tally.n["with_payee_with_place"],
            "city_found": tally.n["with_payee_city_found"],
            "candidates": dict(checks["stated"]),
            "with_payee_without_place": tally.n["with_payee_without_place"],
            "city_found_in_description": tally.n["desc_with_payee_city_found"],
            "candidates_by_description_city": dict(checks["description"]),
        },
        "sample_written": len(sample),
        "api_calls": api.calls,
    }


def write_sample(path: str, sample: list[dict]) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({
            "about": "Candidate shops for card lines without a payee, for the household to review "
                     "here. Private: never send this file. Shops: © OpenStreetMap contributors, ODbL 1.0.",
            "candidates": sample,
        }, f, ensure_ascii=False, indent=1)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--server", required=True, help="Il Conto's URL, e.g. http://localhost:8080")
    ap.add_argument("--shops", required=True, help="the folder of shops files (ca-*.json)")
    ap.add_argument("--lists", default=None, help="the folder holding processors.json and countries.json")
    ap.add_argument("--months", type=int, default=24)
    ap.add_argument("--sample", default="shops-sample.json", help="the private sample's path")
    ap.add_argument("--today", default=None, help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    token = os.environ.get("ILCONTO_TOKEN", "")
    if not token:
        print("set ILCONTO_TOKEN to a personal API token (ilc_...)", file=sys.stderr)
        return 2
    paths = glob.glob(os.path.join(args.shops, "*.json"))
    shops = Shops(paths)
    if not shops.files:
        print(f"no shops files in {args.shops}", file=sys.stderr)
        return 2
    lists_dir = args.lists
    if lists_dir is None:
        lists_dir = next((d for d in (os.path.join(HERE, "lists"), os.path.join(HERE, "..", "..", "lists"))
                          if os.path.exists(os.path.join(d, "processors.json"))), None)
    if lists_dir is None:
        print("no lists folder (processors.json, countries.json): pass --lists", file=sys.stderr)
        return 2
    cleaner = Cleaner(lists_dir, shops.country)
    today = dt.date.fromisoformat(args.today) if args.today else dt.date.today()
    report = measure(Api(args.server, token), shops, cleaner, args.months, today, args.sample)
    json.dump(report, sys.stdout, indent=1)
    print()
    print(f"(the private sample of {report['sample_written']} candidates is in {args.sample}: "
          "review it here, don't send it)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
