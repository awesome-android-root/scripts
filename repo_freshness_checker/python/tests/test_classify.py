import os
import sys
import unittest
from datetime import datetime, timezone, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from classify import (STATUS_BUCKETS, age_days, age_str, bucket,  # noqa: E402
                      bucket_for_days, status_label, summarize)

NOW = datetime(2024, 6, 1, 12, 0, 0, tzinfo=timezone.utc)


def _rec(days=None, archived=False, stars=0):
    return {
        "name": "o/r",
        "date": (NOW - timedelta(days=days)) if days is not None else None,
        "url": "https://github.com/o/r",
        "archived": archived,
        "stars": stars,
    }


class TestClassify(unittest.TestCase):
    def test_bucket_boundaries(self):
        self.assertEqual(bucket_for_days(365), "active")
        self.assertEqual(bucket_for_days(366), "aging")
        self.assertEqual(bucket_for_days(1095), "aging")
        self.assertEqual(bucket_for_days(1096), "old")
        self.assertEqual(bucket_for_days(1825), "old")
        self.assertEqual(bucket_for_days(1826), "stale")

    def test_bucket_active_today(self):
        rec = _rec(days=0)
        self.assertEqual(bucket(rec, NOW), "active")
        self.assertEqual(age_days(rec, NOW), 0)

    def test_bucket_archived(self):
        self.assertEqual(bucket(_rec(days=10, archived=True), NOW), "archived")

    def test_bucket_unknown_when_no_date(self):
        self.assertEqual(bucket(_rec(days=None, archived=False), NOW), "unknown")

    def test_bucket_unknown_not_archived(self):
        self.assertNotEqual(bucket(_rec(days=None, archived=False), NOW), "archived")

    def test_status_label_unknown(self):
        self.assertEqual(status_label(None, False), "❓ Unknown")

    def test_status_label_archived(self):
        self.assertEqual(status_label(10, True), "📦 Archived")

    def test_status_label_stale(self):
        self.assertEqual(status_label(2000, False), "🔴 Stale")

    def test_age_str_today(self):
        self.assertEqual(age_str(0), "today")

    def test_age_str_years(self):
        self.assertEqual(age_str(365), "1y")
        self.assertEqual(age_str(365 + 60), "1y 2m")

    def test_summarize_health_excludes_archived_and_unknown(self):
        results = [
            _rec(days=10, stars=5),
            _rec(days=2000, stars=3),
            _rec(days=5, archived=True, stars=7),
            _rec(days=None, stars=9),
        ]
        s = summarize(results, [], NOW)
        self.assertEqual(s["counts"]["active"], 1)
        self.assertEqual(s["counts"]["stale"], 1)
        self.assertEqual(s["counts"]["archived"], 1)
        self.assertEqual(s["counts"]["unknown"], 1)
        self.assertEqual(s["live"], 2)
        self.assertEqual(s["fresh"], 1)
        self.assertEqual(s["ratio"], 0.5)
        self.assertEqual(s["health_label"], "Poor")

    def test_summarize_star_total(self):
        results = [_rec(days=1, stars=10), _rec(days=2, stars=20)]
        self.assertEqual(summarize(results, [], NOW)["stars"], 30)

    def test_summarize_median_includes_today(self):
        results = [_rec(days=0, stars=1), _rec(days=2, stars=1)]
        self.assertEqual(summarize(results, [], NOW)["median_days"], 1)

    def test_summarize_median_odd_and_even(self):
        import statistics
        self.assertEqual(1, statistics.median([0, 1, 2]))
        results = [_rec(days=0), _rec(days=2)]
        self.assertEqual(summarize(results, [], NOW)["median_days"], 1)

    def test_summarize_oldest_newest(self):
        results = [_rec(days=100), _rec(days=5), _rec(days=400)]
        s = summarize(results, [], NOW)
        self.assertEqual(s["oldest"]["date"], NOW - timedelta(days=400))
        self.assertEqual(s["newest"]["date"], NOW - timedelta(days=5))

    def test_summarize_unknown_excluded_from_oldest_newest(self):
        results = [_rec(days=None), _rec(days=100)]
        s = summarize(results, [], NOW)
        self.assertIsNotNone(s["oldest"])
        self.assertEqual(s["oldest"]["date"], NOW - timedelta(days=100))

    def test_summarize_error_groups(self):
        errors = [{"name": "a/b", "url": "x", "error": "Timeout"},
                  {"name": "c/d", "url": "x", "error": "Timeout"}]
        s = summarize([], errors, NOW)
        self.assertEqual(s["error_kinds"]["Timeout"], 2)
        self.assertEqual(s["total"], 2)

    def test_status_buckets_present(self):
        keys = [k for k, _, _ in STATUS_BUCKETS]
        self.assertIn("unknown", keys)
        self.assertIn("archived", keys)


if __name__ == "__main__":
    unittest.main()
