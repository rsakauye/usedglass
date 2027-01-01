import json
import tempfile
import unittest
from pathlib import Path

from scraper.dealers import PAUSED_DEALERS
from scraper.modelhistory import (
    HistoryFileError,
    apply_daily,
    backfill,
    merge_history,
    merge_listing_map,
    pack_history,
    summarize_observations,
    summarize_prices,
)
from scraper.run import HISTORY_DAYS


def listing(lid, dealer, mk, price):
    return {"id": lid, "dealer_id": dealer, "model_key": mk, "price_cad": price}


class SummaryMathTests(unittest.TestCase):
    def test_odd_count_median_min_max_quartiles(self):
        row = summarize_prices([100, 200, 300, 400, 500], {"mcbain", "ebay"})
        self.assertEqual(row["median"], 300)
        self.assertEqual(row["min"], 100)
        self.assertEqual(row["max"], 500)
        self.assertEqual(row["p25"], 200)
        self.assertEqual(row["p75"], 400)
        self.assertEqual(row["listing_count"], 5)
        self.assertEqual(row["dealer_count"], 2)

    def test_even_count_median_and_quartiles(self):
        row = summarize_prices([100, 200, 300, 400], {"gosselin"})
        self.assertEqual(row["median"], 250)
        self.assertEqual(row["min"], 100)
        self.assertEqual(row["max"], 400)
        self.assertEqual(row["p25"], 175)
        self.assertEqual(row["p75"], 325)
        self.assertEqual(row["listing_count"], 4)
        self.assertEqual(row["dealer_count"], 1)

    def test_single_listing_quartiles_match_price(self):
        row = summarize_prices([199.999], {"camtec"})
        self.assertEqual(row["median"], 200)
        self.assertEqual(row["p25"], 200)
        self.assertEqual(row["p75"], 200)
        self.assertEqual(row["listing_count"], 1)

    def test_groups_by_model_and_skips_bad_rows(self):
        out = summarize_observations([
            ("camera-sony-a7-iii", 1100, "mcbain"),
            ("camera-sony-a7-iii", 1300, "ebay"),
            ("camera-sony-a7-iii", 0, "ebay"),
            ("NOT A KEY", 900, "ebay"),
            ("lens-canon-rf-50", 400, "beauphoto"),
        ])
        self.assertEqual(set(out), {"camera-sony-a7-iii", "lens-canon-rf-50"})
        self.assertEqual(out["camera-sony-a7-iii"]["median"], 1200)
        self.assertEqual(out["camera-sony-a7-iii"]["listing_count"], 2)
        self.assertEqual(out["camera-sony-a7-iii"]["dealer_count"], 2)


class MergeTests(unittest.TestCase):
    def test_history_merge_is_idempotent_and_keeps_existing_dates(self):
        seed = {"days": {"2026-10-17": {"camera-sony-a7-iii": {"median": 1000, "listing_count": 2}}}}
        live = {"days": {"2026-10-17": {"camera-sony-a7-iii": {"median": 999, "listing_count": 3}},
                         "2027-01-01": {"camera-sony-a7-iii": {"median": 980, "listing_count": 4}}}}
        once = merge_history(live, seed)
        twice = merge_history(once, seed)
        self.assertEqual(once["days"], twice["days"])
        self.assertEqual(once["days"]["2026-10-17"]["camera-sony-a7-iii"]["median"], 999)
        self.assertIn("2027-01-01", once["days"])

        filled = merge_history({}, seed)
        self.assertEqual(filled["days"]["2026-10-17"]["camera-sony-a7-iii"]["median"], 1000)
        self.assertEqual(merge_history(filled, seed)["days"], filled["days"])

    def test_today_can_be_replaced_on_rerun(self):
        first = merge_history({}, {"days": {"2027-01-01": {"m": {"median": 1}}}})
        second = merge_history(first, {"days": {"2027-01-01": {"m": {"median": 2}}}}, overwrite_dates={"2027-01-01"})
        self.assertEqual(second["days"]["2027-01-01"]["m"]["median"], 2)

    def test_listing_map_merge_is_idempotent_and_never_deletes(self):
        base = {"listings": {"mcbain-aaaaaaaaaa": "camera-sony-a7-iii"}}
        seed = {"listings": {"mcbain-aaaaaaaaaa": "camera-other", "ebay-bbbbbbbbbb": "lens-canon-rf-50"}}
        once = merge_listing_map(base, seed)
        twice = merge_listing_map(once, seed)
        self.assertEqual(once["listings"], twice["listings"])
        self.assertEqual(once["listings"]["mcbain-aaaaaaaaaa"], "camera-sony-a7-iii")
        self.assertEqual(once["listings"]["ebay-bbbbbbbbbb"], "lens-canon-rf-50")
        self.assertEqual(len(merge_listing_map(once, {"listings": {}})["listings"]), 2)


class PausedDealerTests(unittest.TestCase):
    def test_going_forward_summaries_exclude_paused_dealers(self):
        paused = next(iter(PAUSED_DEALERS))
        listings = [
            listing("beauphoto-aaaaaaaaaa", "beauphoto", "camera-sony-a7-iii", 1200),
            listing(f"{paused}-bbbbbbbbbb", paused, "camera-sony-a7-iii", 100),
            listing("ebay-cccccccccc", "ebay", "camera-sony-a7-iii", 1400),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            history, _mapping = apply_daily(data, listings, {}, "2027-01-01", seed_dir=data / "no-seed")
        row = history["days"]["2027-01-01"]["camera-sony-a7-iii"]
        self.assertEqual(row["listing_count"], 2)
        self.assertEqual(row["min"], 1200)
        self.assertEqual(row["max"], 1400)
        self.assertEqual(row["dealer_count"], 2)

    def test_backfill_excludes_paused_dealers(self):
        paused = next(iter(PAUSED_DEALERS))
        paused_id = f"{paused}-bbbbbbbbbb"
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            (data / "history").mkdir()
            (data / "history" / "2026-10-17.json").write_text(json.dumps({
                "date": "2026-10-17",
                "prices": {paused_id: 800, "beauphoto-aaaaaaaaaa": 1200},
            }))
            (data / "state.json").write_text(json.dumps({
                paused_id: {"mk": "camera-sony-a7-iii", "ls": "2026-10-17"},
                "beauphoto-aaaaaaaaaa": {"mk": "camera-sony-a7-iii", "ls": "2026-10-17"},
            }))
            result = backfill(data)
        row = result["history"]["days"]["2026-10-17"]["camera-sony-a7-iii"]
        self.assertEqual(row["listing_count"], 1)
        self.assertEqual(row["min"], 1200)
        self.assertEqual(row["dealer_count"], 1)
        self.assertEqual(result["history"]["paused_dealers_excluded"], sorted(PAUSED_DEALERS))
        self.assertNotIn(paused_id, result["map"]["listings"])
        self.assertIn("beauphoto-aaaaaaaaaa", result["map"]["listings"])


class PruneSafetyTests(unittest.TestCase):
    def test_pruning_state_does_not_lose_history_or_mapping(self):
        old_id = "beauphoto-oldoldold"
        live_id = "ebay-livelyyyyy"
        state = {
            old_id: {"fs": "2026-08-01", "ls": "2026-08-01", "mk": "camera-sony-a7-iii", "p": [["2026-08-01", 1100]]},
            live_id: {"fs": "2027-01-01", "ls": "2027-01-01", "mk": "camera-sony-a7-iii", "p": [["2027-01-01", 1250]]},
        }
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            seed = data / "seed"
            seed.mkdir()
            (seed / "model-history-backfill.json").write_text(json.dumps({
                "days": {"2026-10-17": {"camera-sony-a7-iii": {
                    "median": 1100, "min": 1100, "max": 1100, "p25": 1100, "p75": 1100,
                    "listing_count": 1, "dealer_count": 1,
                }}},
            }))
            (seed / "listing-model-map.json").write_text(json.dumps({
                "listings": {old_id: "camera-sony-a7-iii"},
            }))
            listings = [listing(live_id, "ebay", "camera-sony-a7-iii", 1250)]
            history, mapping = apply_daily(data, listings, state, "2027-01-01", seed_dir=seed)

            # 2027-01-01 minus HISTORY_DAYS (120) is 2026-09-03, so 2026-08-01 is pruned.
            self.assertEqual(HISTORY_DAYS, 120)
            pruned = {k: v for k, v in state.items() if v.get("ls", "") >= "2026-09-03"}
            self.assertNotIn(old_id, pruned)
            self.assertIn(live_id, pruned)

            self.assertEqual(mapping["listings"][old_id], "camera-sony-a7-iii")
            self.assertEqual(mapping["listings"][live_id], "camera-sony-a7-iii")
            self.assertEqual(history["days"]["2026-10-17"]["camera-sony-a7-iii"]["median"], 1100)
            self.assertEqual(history["days"]["2027-01-01"]["camera-sony-a7-iii"]["median"], 1250)

            # A later run with empty state still has the old mapping and the old day.
            (data / "model-history.json").write_text(json.dumps(history))
            (data / "listing-model-map.json").write_text(json.dumps(mapping))
            history2, mapping2 = apply_daily(data, listings, {}, "2027-01-02", seed_dir=seed)
            self.assertEqual(mapping2["listings"][old_id], "camera-sony-a7-iii")
            self.assertIn("2026-10-17", history2["days"])
            self.assertIn("2027-01-01", history2["days"])
            self.assertIn("2027-01-02", history2["days"])

    def test_apply_daily_seed_merge_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            seed = data / "seed"
            seed.mkdir()
            (seed / "model-history-backfill.json").write_text(json.dumps({
                "days": {"2026-12-31": {"lens-canon-rf-50": {
                    "median": 400, "min": 400, "max": 400, "p25": 400, "p75": 400,
                    "listing_count": 1, "dealer_count": 1,
                }}},
            }))
            (seed / "listing-model-map.json").write_text(json.dumps({
                "listings": {"camtec-dddddddddd": "lens-canon-rf-50"},
            }))
            listings = [listing("ebay-eeeeeeeeee", "ebay", "lens-canon-rf-50", 420)]
            state = {"ebay-eeeeeeeeee": {"mk": "lens-canon-rf-50", "ls": "2027-01-01"}}
            h1, m1 = apply_daily(data, listings, state, "2027-01-01", seed_dir=seed)
            (data / "model-history.json").write_text(json.dumps(h1))
            (data / "listing-model-map.json").write_text(json.dumps(m1))
            h2, m2 = apply_daily(data, listings, state, "2027-01-01", seed_dir=seed)
            self.assertEqual(h1["days"], h2["days"])
            self.assertEqual(m1["listings"], m2["listings"])


class GapFillTests(unittest.TestCase):
    def test_catch_up_summarizes_snapshot_days_after_the_last_stored_date(self):
        paused = next(iter(PAUSED_DEALERS))
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            seed = data / "seed"
            hist = data / "history"
            seed.mkdir()
            hist.mkdir()
            (seed / "model-history-backfill.json").write_text(json.dumps({
                "days": {"2026-12-31": {"camera-sony-a7-iii": {
                    "median": 1000, "min": 1000, "max": 1000, "p25": 1000, "p75": 1000,
                    "listing_count": 1, "dealer_count": 1,
                }}},
            }))
            (seed / "listing-model-map.json").write_text(json.dumps({
                "listings": {
                    "beauphoto-aaaaaaaaaa": "camera-sony-a7-iii",
                    "ebay-bbbbbbbbbb": "camera-sony-a7-iii",
                    f"{paused}-cccccccccc": "camera-sony-a7-iii",
                },
            }))
            (hist / "2027-01-01.json").write_text(json.dumps({
                "date": "2027-01-01",
                "prices": {
                    "beauphoto-aaaaaaaaaa": 1100,
                    "ebay-bbbbbbbbbb": 1300,
                    f"{paused}-cccccccccc": 100,
                },
            }))
            (hist / "2027-01-02.json").write_text(json.dumps({
                "date": "2027-01-02",
                "prices": {"beauphoto-aaaaaaaaaa": 1200, "ebay-bbbbbbbbbb": 1400},
            }))
            listings = [listing("ebay-bbbbbbbbbb", "ebay", "camera-sony-a7-iii", 1500)]
            state = {
                "beauphoto-aaaaaaaaaa": {"mk": "camera-sony-a7-iii", "ls": "2027-01-02"},
                "ebay-bbbbbbbbbb": {"mk": "camera-sony-a7-iii", "ls": "2027-01-03"},
            }
            history, mapping = apply_daily(data, listings, state, "2027-01-03", seed_dir=seed)
            self.assertNotIn(f"{paused}-cccccccccc", mapping["listings"])
            self.assertIn("2026-12-31", history["days"])
            self.assertEqual(history["days"]["2027-01-01"]["camera-sony-a7-iii"]["median"], 1200)
            self.assertEqual(history["days"]["2027-01-01"]["camera-sony-a7-iii"]["listing_count"], 2)
            self.assertEqual(history["days"]["2027-01-01"]["camera-sony-a7-iii"]["min"], 1100)
            self.assertEqual(history["days"]["2027-01-02"]["camera-sony-a7-iii"]["median"], 1300)
            self.assertEqual(history["days"]["2027-01-03"]["camera-sony-a7-iii"]["median"], 1500)

            (data / "model-history.json").write_text(json.dumps(pack_history(history)))
            history2, _mapping2 = apply_daily(data, listings, state, "2027-01-03", seed_dir=seed)
            self.assertEqual(history["days"], history2["days"])


class UnreadableFileTests(unittest.TestCase):
    def test_corrupt_permanent_history_fails_and_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            path = data / "model-history.json"
            path.write_text("{not json\n")
            before = path.read_text()
            with self.assertRaises(HistoryFileError) as ctx:
                apply_daily(data, [], {}, "2027-01-01", seed_dir=data / "no-seed")
            self.assertIn("cannot be read or parsed", str(ctx.exception))
            self.assertEqual(path.read_text(), before)

    def test_corrupt_listing_map_fails_and_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            path = data / "listing-model-map.json"
            path.write_text("[]\n")
            before = path.read_text()
            with self.assertRaises(HistoryFileError) as ctx:
                apply_daily(data, [], {}, "2027-01-01", seed_dir=data / "no-seed")
            self.assertIn("not a JSON object", str(ctx.exception))
            self.assertEqual(path.read_text(), before)

    def test_missing_permanent_files_are_treated_as_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            history, mapping = apply_daily(data, [], {}, "2027-01-01", seed_dir=data / "no-seed")
            self.assertEqual(history["days"]["2027-01-01"], {})
            self.assertEqual(mapping["listings"], {})


class WriteOrderTests(unittest.TestCase):
    def test_permanent_history_is_written_before_state_prune(self):
        src = Path(__file__).resolve().parent.parent.joinpath("scraper", "run.py").read_text()
        history_at = src.index('save(DATA / "model-history.json"')
        map_at = src.index('save(DATA / "listing-model-map.json"')
        prune_at = src.index("prune state entries unseen for > HISTORY_DAYS")
        self.assertLess(history_at, prune_at)
        self.assertLess(map_at, prune_at)


if __name__ == "__main__":
    unittest.main()
