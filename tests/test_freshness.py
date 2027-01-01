import unittest

from scraper.run import listing_ok_day, retain_listing, strip_dealer_media, drop_paused_listings, newsletter_safe


class FreshnessTests(unittest.TestCase):
    def test_last_ok_is_separate_from_ls(self):
        listing = {"fetched_at": "2026-12-20T12:00:00+00:00", "last_ok_fetch": "2026-12-20T12:00:00+00:00"}
        state = {"ls": "2026-12-31", "ok": "2026-12-20"}
        self.assertEqual(listing_ok_day(listing, state), "2026-12-20")
        self.assertFalse(retain_listing(listing, "2026-12-31", state))
        self.assertTrue(retain_listing(listing, "2026-12-23", state))

    def test_dealer_photo_is_cleared(self):
        row = strip_dealer_media({"dealer_id": "beauphoto", "source": "dealer", "image": "https://example.test/a.jpg"})
        self.assertIsNone(row["image"])
        ebay = strip_dealer_media({"dealer_id": "ebay", "source": "marketplace", "image": "https://i.ebayimg.com/a.jpg"})
        self.assertEqual(ebay["image"], "https://i.ebayimg.com/a.jpg")

    def test_paused_listings_are_dropped(self):
        rows = [{"dealer_id": "gosselin"}, {"dealer_id": "beauphoto"}, {"dealer_id": "mcbain"}]
        kept = drop_paused_listings(rows)
        self.assertEqual([r["dealer_id"] for r in kept], ["beauphoto"])

    def test_newsletter_drops_descriptions(self):
        row = newsletter_safe({"title": "Lens", "description": "dealer text", "price_cad": 10})
        self.assertEqual(row, {"title": "Lens", "price_cad": 10})


if __name__ == "__main__":
    unittest.main()
