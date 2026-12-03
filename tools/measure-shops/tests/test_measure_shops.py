# SPDX-License-Identifier: AGPL-3.0-or-later
"""The measurement against a mock Il Conto and a synthetic shops file
(made-up cities and shops; no real data)."""

from __future__ import annotations

import contextlib
import io
import json
import os
import stat
import sys
import tempfile
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import measure_shops as m  # noqa: E402

TOKEN = "ilc_test"
LISTS = os.path.join(HERE, "..", "..", "..", "lists")

SHOPS = {
    "schema_version": 1, "type": "shops", "id": "ca-zz", "version": "2026.12.0",
    "licence": "ODbL-1.0", "country": "CA", "subdivision": "CA-ZZ", "part": 1, "parts": 1,
    "built": {"at": "2026-12-03T00:00:00Z", "extract": "2026-12-02"},
    "sources": [{"id": "osm", "name": "OpenStreetMap", "url": "https://www.openstreetmap.org/copyright",
                 "licence": "ODbL-1.0", "notice": "© OpenStreetMap contributors."}],
    "cities": [
        {"name": "Maplefield", "names": ["Maplefield"]},
        {"name": "North Brookhavenshire", "names": ["North Brookhavenshire"]},
        {"name": "Lakeview", "names": ["Lakeview"]},
    ],
    "shops": [
        ["n1", "Café Lumière", 0, "coffee", None],
        ["n2", "Boulangerie Exemplaire", 0, "bakery", None],
        ["w3", "Twin Pines", 0, "restaurant", None],
        ["n4", "Twin Pines", 0, "hardware", None],
        ["n5", "Corner Grocer", 1, "supermarket", None],
        ["n6", "Café Lumiere", 2, "coffee", None],
        ["n7", "Harbourside Fishmongers", 2, "food-shop", None],
    ],
    "brands": [["Q1", [0, 1], "fuel"]],
}

ACCOUNTS = [
    {"id": "a1", "kind": "credit_card", "country": "CA", "currency": "CAD"},
    {"id": "a2", "kind": "asset", "country": "CA", "currency": "CAD"},
    {"id": "a3", "kind": "investment", "country": "CA", "currency": "CAD"},
]
PAYEES = [{"id": "p1", "name": "Cafe Lumiere", "archived": False},
          {"id": "p2", "name": "Sam Example", "archived": False}]


def tx(i, desc, amount, place=None, account="a1", payee=None, mcc=None, kind="withdrawal",
       transfer=None, place_country=None, date="2026-06-01", mark=None):
    return {
        "id": f"t{i}", "account_id": account, "kind": kind, "status": "posted", "date": date,
        "amount": amount, "currency": "CAD", "description": desc, "original_description": desc,
        "place": place, "place_country": place_country, "payee_id": payee, "mcc": mcc,
        "transfer_id": transfer, "transfer_mark": mark, "splits": [], "tag_ids": [],
    }


TXS = [
    tx(1, "SQ *CAFE LUMIERE 0042", "-4.50", "MAPLEFIELD"),                 # exact, after processor
    tx(2, "BOULANGERIE EXEMPLAIRE MAPLEFIELD", "-12.00", "Maplefield"),     # place cut from the line
    tx(3, "TWIN PINES #12", "-30.00", "MAPLEFIELD"),                        # two kinds: ambiguous
    tx(4, "CORNER GROCER", "-55.00", "NORTH BROOKHAV"),                    # cut city name
    tx(5, "CORNER GROCER", "-55.00", "NORTH B"),                           # too short to cut: no city
    tx(6, "BOULANGERIE EXEMPLAIRR", "-8.00", "MAPLEFIELD"),               # fuzzy only
    tx(7, "SOMEWHERE UNKNOWN", "-9.00", "ELSEWHERE"),                      # city unknown
    tx(8, "CAFE LUMIERE", "-3.00", "LAKEVIEW ON"),                         # province code cut
    tx(9, "CAFE LUMIERE", "-3.00", "MAPLEFIELD", payee="p1"),              # agrees with payee
    tx(10, "CAFE CENTRAL", "-3.00", "PARIS", place_country="FR"),          # abroad
    tx(11, "NO PLACE STORE", "-20.00", None, mcc="5411"),                 # no place, MCC
    tx(12, "MERCHANT PACK BRAND", "-20.00", "MAPLEFIELD"),                 # merchant pack suggests
    tx(13, "PAYROLL", "1000.00", None, account="a2", kind="deposit"),      # not a card line
    tx(14, "XFER LEG 0001", "-100.00", None, account="a2", transfer="x1"),      # not a card line
    tx(15, "BUY", "-100.00", None, account="a3"),                           # investment: not a card
    tx(16, "OLD LINE", "-5.00", "MAPLEFIELD", date="2020-01-01"),          # too old
]

# No place stated (as in every import so far): the city read from the end
# of the description, and lines the account rule took that aren't shops.
TXS_NO_PLACE = [
    tx(21, "CORNER GROCER NORTH BROOKHAV", "-21.00"),                      # cut city at the end
    tx(22, "CAFE LUMIERE LAKEVIEW ON", "-4.00"),                           # after a province code
    tx(23, "BOULANGERIE EXEMPLAIRE MAPLEFIELD 0042", "-6.00"),             # store number passed over
    tx(24, "SOMEWHERE UNKNOWN", "-9.00"),                                  # no city
    tx(25, "INTERAC RETAIL PURCHASE CAFE LUMIERE MAPLEFIELD", "-3.50", account="a2"),  # a debit purchase
    tx(26, "CAFE LUMIERE MAPLEFIELD", "-3.00", payee="p1"),               # agrees with payee
    tx(27, "PAD THAI HOUSE", "-15.00"),                                    # kept, no city
    tx(28, "INTERAC E-TRANSFER SAM", "-50.00", account="a2"),              # e-Transfer
    tx(29, "BPAY EXAMPLE SUPER 123456", "-80.00", account="a2"),           # bill payment
    tx(30, "MONTHLY ACCOUNT FEE", "-4.95", account="a2"),                  # fee
    tx(31, "PURCHASE INTEREST", "-12.34"),                                 # interest
    tx(32, "TRANSFER TO SAVINGS 1234", "-200.00", account="a2"),           # own account
    tx(33, "E-TRANSFER SAM", "-25.00", account="a2", payee="p2", mark={"type": "external"}),
]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):  # noqa: N802
        if self.headers.get("Authorization") != f"Bearer {TOKEN}":
            return self.send(401, {"error": "unauthorized"})
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if u.path == "/api/v1/accounts":
            return self.send(200, ACCOUNTS)
        if u.path == "/api/v1/payees":
            return self.send(200, PAYEES)
        if u.path == "/api/v1/transactions":
            rows = [t for t in self.server.txs if q["from"][0] <= t["date"] <= q["to"][0]]
            start = int(q.get("cursor", ["0"])[0])
            size = 5  # pages of five, to test the cursor
            page = {"items": rows[start:start + size], "total": len(rows)}
            if start + size < len(rows):
                page["next_cursor"] = str(start + size)
            return self.send(200, page)
        if u.path == "/api/v1/payee-suggestions":
            ids = q["transaction_ids"][0].split(",")
            return self.send(200, [
                {"id": "s1", "transaction_id": "t12", "name": "Brand", "payee_id": None,
                 "reason": {"pack": "ca", "version": "1", "kind_name": {}, "tier": "exact", "alike": 0,
                            "merchant_id": "brand-q1", "brand": "Brand"}},
            ] if "t12" in ids else [])
        return self.send(404, {})

    def send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class MeasureTest(unittest.TestCase):
    TXS = TXS

    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Handler)
        cls.server.txs = cls.TXS
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def run_tool(self, token=TOKEN):
        tmp = tempfile.mkdtemp()
        shops_dir = os.path.join(tmp, "shops")
        os.mkdir(shops_dir)
        with open(os.path.join(shops_dir, "ca-zz.json"), "w", encoding="utf-8") as f:
            json.dump(SHOPS, f)
        sample = os.path.join(tmp, "sample.json")
        out, err = io.StringIO(), io.StringIO()
        os.environ["ILCONTO_TOKEN"] = token
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = m.main(["--server", self.url, "--shops", shops_dir, "--lists", LISTS,
                           "--sample", sample, "--today", "2026-12-03"])
        return code, out.getvalue(), sample

    def test_counts(self):
        code, out, _ = self.run_tool()
        self.assertEqual(code, 0)
        r = json.loads(out)
        self.assertEqual(r["transactions_read"], 15)
        self.assertEqual(r["card_transactions"], 12)
        self.assertEqual(r["with_mcc"]["count"], 1)
        self.assertEqual(r["with_payee"]["count"], 1)
        self.assertEqual(r["no_payee_but_merchant_pack_suggestion"]["count"], 1)
        self.assertEqual(r["no_payee_no_merchant"]["count"], 10)
        self.assertEqual(r["no_payee_no_merchant_with_place"]["count"], 9)
        w = r["of_those_with_place"]
        self.assertEqual(w["place_in_another_country"]["count"], 1)
        self.assertEqual(w["city_not_in_shops_files"]["count"], 2)
        self.assertEqual(w["city_found"]["count"], 6)
        self.assertEqual(w["city_found_by"],
                         {"exact": 4, "cut": 1, "none": 2, "exact_after_cutting_a_province_code": 1})
        self.assertEqual(w["shop_candidate"]["count"], 4)
        self.assertEqual(w["ambiguous"]["count"], 1)
        self.assertEqual(w["fuzzy_candidate_only"]["count"], 1)
        self.assertEqual(w["tiers"], {"exact": 4})
        self.assertEqual(r["check_against_existing_payees"]["candidates"], {"agrees": 1})
        self.assertEqual(r["sample_written"], 5)
        self.assertAlmostEqual(w["shop_candidate"]["spend_share_of_unattributed_with_place"],
                               round((4.5 + 12 + 55 + 3) / (4.5 + 12 + 30 + 55 + 55 + 8 + 9 + 3 + 3), 4))

    def test_prints_nothing_about_a_transaction(self):
        _, out, _ = self.run_tool()
        text = out.lower()
        for t in self.TXS:
            for value in (t["description"], t["place"], t["amount"].lstrip("-")):
                if value and len(value) > 2:
                    self.assertNotIn(value.lower(), text)
        for s in SHOPS["shops"]:
            self.assertNotIn(s[1].lower(), text)
        for c in SHOPS["cities"]:
            self.assertNotIn(c["name"].lower(), text)
        for p in PAYEES:
            self.assertNotIn(p["name"].lower(), text)

    def test_the_sample_stays_private(self):
        _, _, sample = self.run_tool()
        self.assertEqual(stat.S_IMODE(os.stat(sample).st_mode), 0o600)
        with open(sample, encoding="utf-8") as f:
            data = json.load(f)
        names = sorted(c["candidate"] for c in data["candidates"])
        self.assertEqual(names, ["Boulangerie Exemplaire", "Boulangerie Exemplaire", "Café Lumiere",
                                 "Café Lumière", "Corner Grocer"])
        self.assertTrue(all(c["osm"].startswith("https://www.openstreetmap.org/node/") for c in data["candidates"]))

    def test_a_refused_token_says_only_the_path(self):
        with self.assertRaises(SystemExit) as e:
            self.run_tool(token="ilc_wrong")
        self.assertEqual(str(e.exception), "Il Conto answered 401 to GET /api/v1/accounts")


class DescriptionCityTest(MeasureTest):
    """The same checks, privacy included, on lines with no stated place."""
    TXS = TXS_NO_PLACE

    def test_counts(self):
        code, out, _ = self.run_tool()
        self.assertEqual(code, 0)
        r = json.loads(out)
        self.assertEqual(r["card_transactions"], 7)
        self.assertEqual(r["not_card_lines"]["description_says"], {
            "e_transfer": 1, "bill_payment": 1, "fee": 1, "interest": 1, "transfer_to_own_account": 1})
        self.assertEqual(r["not_card_lines"]["marked_as_moved_outside_il_conto"], 1)
        self.assertEqual(r["payee_id_seen"], {
            "payees_listed": 2, "all_lines_read": 2, "card_lines": 1,
            "not_card_lines_by_reason": {"marked_as_moved": 1}})
        self.assertEqual(r["with_place"]["count"], 0)
        self.assertEqual(r["no_payee_no_merchant_without_place"]["count"], 6)
        d = r["of_those_without_place_city_from_description"]
        self.assertEqual(d["city_found_by"], {
            "cut": 1, "exact_after_cutting_a_province_code": 1, "exact": 2, "none": 2})
        self.assertEqual(d["city_found"]["count"], 4)
        self.assertEqual(d["city_not_in_shops_files"]["count"], 2)
        self.assertEqual(d["shop_candidate"]["count"], 4)
        self.assertEqual(d["tiers"], {"exact": 4})
        self.assertEqual(r["share_of_all_card_lines_given_a_shop_by_description_city"]["count"],
                         round(4 / 7, 4))
        self.assertEqual(r["share_of_all_card_lines_given_a_shop"]["count"], 0)
        self.assertEqual(r["check_against_existing_payees"]["candidates_by_description_city"], {"agrees": 1})

    def test_the_sample_stays_private(self):
        _, _, sample = self.run_tool()
        self.assertEqual(stat.S_IMODE(os.stat(sample).st_mode), 0o600)
        with open(sample, encoding="utf-8") as f:
            data = json.load(f)
        self.assertEqual(sorted(c["candidate"] for c in data["candidates"]),
                         ["Boulangerie Exemplaire", "Café Lumiere", "Café Lumière", "Corner Grocer"])
        self.assertTrue(all(c["place_from"] == "the city at the end of the description"
                            for c in data["candidates"]))


class NotShopTest(unittest.TestCase):
    def test_patterns(self):
        cases = {
            "INTERAC E-TRANSFER SAM": "e_transfer", "E TRANSFER AUTODEPOSIT": "e_transfer",
            "SEND E-TFR ***ABC": "e_transfer", "BPAY 12345 EXAMPLE": "bill_payment",
            "ONLINE BILL PAYMENT HYDRO": "bill_payment", "PRE-AUTHORIZED DEBIT INSURER": "bill_payment",
            "SERVICE CHARGE": "fee", "OVERDRAFT INTEREST": "fee", "CASH ADVANCE INTEREST": "interest",
            "MB-TRANSFER TO 1234": "transfer_to_own_account", "XFER TO CHEQUING": "transfer_to_own_account",
            "INTERAC RETAIL PURCHASE SHOP": None, "PAD THAI HOUSE": None, "THE TRANSFERENCE CAFE": None,
            "SQ *COFFEE BAR": None,
        }
        for text, want in cases.items():
            self.assertEqual(m.not_shop(text), want, text)

    def test_city_from_description(self):
        shops = m.Shops([])
        shops.cities = {"maplefield": [0], "north brookhavenshire": [1]}
        shops.keys = sorted(shops.cities)
        self.assertEqual(m.city_from_description(shops, "SHOP NORTH BROOKHAV"), ("north brookhav", "cut"))
        self.assertEqual(m.city_from_description(shops, "SHOP MAPLEFIELD ON 0042"),
                         ("maplefield", "exact_after_cutting_a_province_code"))
        self.assertEqual(m.city_from_description(shops, "MAPLEFIELD"), (None, "none"))  # nothing before it
        self.assertEqual(m.city_from_description(shops, "SHOP ELSEWHERE"), (None, "none"))


class TextTest(unittest.TestCase):
    def test_jaro_winkler(self):
        self.assertAlmostEqual(m.jaro_winkler("martha", "marhta"), 0.9611, places=4)
        self.assertAlmostEqual(m.jaro_winkler("dixon", "dicksonx"), 0.8133, places=4)
        self.assertEqual(m.jaro_winkler("", "a"), 0.0)

    def test_words_fold_as_il_conto(self):
        self.assertEqual(m.words("JOE'S Café-Bar #12"), ["joes", "cafe", "bar", "12"])


if __name__ == "__main__":
    unittest.main()
