import inspect
import unittest

from scraper.dealers import ADAPTERS, DEALERS, PAUSED_DEALERS, cameracanada, dealer_info, downtowncamera, paused_meta
from scraper.run import scrape_picks

PAUSED_IDS = (
    "plotcamera", "cameratraders", "maplecamera",
    "gosselin", "cameratrading", "downtowncamera", "mcbain",
)
ACTIVE_IDS = ("thecamerastore", "beauphoto", "camtec", "cameracanada")


class PausedDealerTests(unittest.TestCase):
    def test_pause_set_keeps_adapters_and_names(self):
        self.assertEqual(set(PAUSED_DEALERS), set(PAUSED_IDS))
        for dealer_id in PAUSED_IDS:
            self.assertIn(dealer_id, ADAPTERS)
            self.assertTrue(callable(ADAPTERS[dealer_id]))
            self.assertIn("name", DEALERS[dealer_id])
            self.assertIn("site", DEALERS[dealer_id])
            meta = paused_meta(dealer_id)
            self.assertEqual(meta["count"], 0)
            self.assertTrue(meta["status"].startswith("paused"))
            info = dealer_info()[dealer_id]
            self.assertEqual(info["name"], DEALERS[dealer_id]["name"])
            self.assertEqual(info["paused"], meta["status"])
        self.assertEqual(PAUSED_DEALERS["gosselin"], "paused (permission pending)")
        self.assertEqual(PAUSED_DEALERS["cameratrading"], "paused (permission pending)")
        self.assertEqual(PAUSED_DEALERS["downtowncamera"], "paused (permission pending)")
        self.assertEqual(PAUSED_DEALERS["mcbain"], "paused (site unavailable)")
        for dealer_id in ("plotcamera", "cameratraders", "maplecamera"):
            self.assertTrue(PAUSED_DEALERS[dealer_id].startswith("paused"))
        for dealer_id in ACTIVE_IDS:
            self.assertIsNone(paused_meta(dealer_id))
            self.assertNotIn("paused", dealer_info()[dealer_id])

    def test_default_run_records_paused_dealers_without_dropping_them_from_the_set(self):
        picks = scrape_picks([])
        self.assertEqual(picks, list(ADAPTERS) + ["ebay"])
        for dealer_id in PAUSED_IDS:
            self.assertIn(dealer_id, picks)
        # A one-dealer run does not invent the paused ids, and "newprices" is not a dealer.
        self.assertEqual(scrape_picks(["beauphoto", "newprices"]), ["beauphoto"])
        # Naming a paused dealer still selects it; paused_meta is what skips the fetch.
        self.assertEqual(scrape_picks(["plotcamera"]), ["plotcamera"])
        self.assertEqual(scrape_picks(["gosselin"]), ["gosselin"])

    def test_downtown_sheet_honours_robots(self):
        src = inspect.getsource(downtowncamera)
        self.assertNotIn("check_robots=False", src)
        self.assertIn("fetch(sheet)", src)

    def test_camera_canada_stops_when_a_page_adds_no_new_ids(self):
        src = inspect.getsource(cameracanada)
        self.assertIn("new_ids == 0", src)


class PublishedDealerCountTests(unittest.TestCase):
    def test_seed_listings_exclude_paused_dealers_and_dealer_photos(self):
        import json
        from pathlib import Path
        listings = json.loads((Path(__file__).resolve().parent.parent / "data" / "listings.json").read_text())
        ids = {row["dealer_id"] for row in listings}
        self.assertTrue(ids <= set(ACTIVE_IDS) | {"ebay"})
        self.assertFalse(ids & set(PAUSED_IDS))
        for dealer_id in ACTIVE_IDS:
            self.assertGreater(sum(1 for row in listings if row["dealer_id"] == dealer_id), 0, dealer_id)
        for row in listings:
            if row.get("source") == "dealer":
                self.assertIsNone(row.get("image"), row["id"])
                self.assertTrue(row.get("last_ok_fetch") or row.get("fetched_at"), row["id"])


if __name__ == "__main__":
    unittest.main()
