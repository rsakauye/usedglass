import json
import unittest
from pathlib import Path

from scraper.sourcecheck import SOURCES, SNAP, allowed_urls, compare, normalize, report


class SourceCheckTests(unittest.TestCase):
    def test_each_source_has_only_robots_and_terms(self):
        urls = allowed_urls()
        self.assertEqual(len(urls), len(SOURCES) * 2)
        for row in SOURCES:
            self.assertTrue(row["robots"].endswith("/robots.txt"), row["id"])
            self.assertIn(row["robots"], urls)
            self.assertIn(row["terms"], urls)
            self.assertNotIn("/products.json", row["terms"])
            self.assertNotIn("products.php", row["terms"])

    def test_promo_pages_are_included(self):
        ids = {row["id"] for row in SOURCES}
        self.assertTrue({"canon-promo", "fujifilm-promo", "nikon-promo"} <= ids)

    def test_terms_text_is_not_stored(self):
        self.assertEqual(list(SNAP.glob("*-terms.txt")), [])
        index = json.loads((SNAP / "index.json").read_text())
        for row in SOURCES:
            entry = index[f"{row['id']}-terms"]
            self.assertEqual(set(entry), {"url", "fetched", "status", "sha256"})
            self.assertEqual(entry["url"], row["terms"])
            self.assertRegex(entry["sha256"], r"^[0-9a-f]{64}$")
            self.assertRegex(entry["fetched"], r"^\d{4}-\d{2}-\d{2}$")

    def test_compare_flags_a_changed_page(self):
        def fetcher(url):
            return "ok", "changed-body\n"
        changes = compare(fetcher=fetcher)
        self.assertTrue(changes)
        text = report(changes)
        self.assertIn("changed since", text)
        self.assertNotIn("changed-body", text)

    def test_terms_report_has_url_and_date_only(self):
        text = report([{
            "id": "gosselin", "kind": "terms",
            "url": "https://gosselinphoto.ca/policies/terms-of-service",
            "change": "changed", "status": "ok", "since": "2027-01-01",
        }])
        self.assertIn("https://gosselinphoto.ca/policies/terms-of-service changed since 2027-01-01", text)
        self.assertNotIn("gosselin terms", text)

    def test_normalize_strips_trailing_space(self):
        self.assertEqual(normalize("a  \r\nb\n"), "a\nb\n")

    def test_normalize_html_keeps_visible_text(self):
        html = "<!DOCTYPE html><html><body><script>token=1</script><p>Terms stay here.</p></body></html>"
        self.assertEqual(normalize(html), "Terms stay here.\n")


if __name__ == "__main__":
    unittest.main()
