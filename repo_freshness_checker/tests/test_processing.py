import os
import sys
import threading
import time
import unittest
from datetime import datetime, timezone
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import processing  # noqa: E402
from processing import process_repos  # noqa: E402

NOW = datetime(2024, 6, 1, tzinfo=timezone.utc)


def _ok(days=1):
    return {"ok": True, "pushed_at": NOW - __import__(
        "datetime").timedelta(days=days), "archived": False, "stars": 1,
            "status": 200, "headers": {}}


def _rate_limited():
    return {"ok": False, "error": "Rate-limited", "rate_limited": True,
            "rl_kind": "rate_limit_primary", "status": 403,
            "headers": {"X-RateLimit-Remaining": "0", "Retry-After": "0",
                        "X-RateLimit-Reset": str(int(time.time()) + 2)}}


class TestProcessing(unittest.TestCase):

    def setUp(self):
        self.patcher_fetch = mock.patch("processing.fetch_repo")
        self.patcher_init = mock.patch("processing.fetch_initial",
                                       return_value=None)
        self.patcher_fetch.start()
        self.patcher_init.start()
        # Make any sleeps instant so rate-limit waits don't slow the tests.
        self.sleep_patch = mock.patch("time.sleep", lambda *a, **k: None)
        self.sleep_patch.start()

    def tearDown(self):
        self.sleep_patch.stop()
        self.patcher_init.stop()
        self.patcher_fetch.stop()

    def test_multiple_repos_aggregated(self):
        processing.fetch_repo.side_effect = lambda s, o, r: _ok()
        repos = [(f"o{i}", f"r{i}") for i in range(10)]
        results, errors, cancelled = process_repos(
            repos, "", max_workers=4)
        self.assertEqual(len(results), 10)
        self.assertEqual(len(errors), 0)
        self.assertFalse(cancelled)

    def test_bounded_in_flight(self):
        counter = {"cur": 0, "max": 0}
        lock = threading.Lock()

        def slow_fetch(session, owner, repo):
            with lock:
                counter["cur"] += 1
                counter["max"] = max(counter["max"], counter["cur"])
            time.sleep(0.001)
            with lock:
                counter["cur"] -= 1
            return _ok()

        processing.fetch_repo.side_effect = slow_fetch
        repos = [(f"o{i}", f"r{i}") for i in range(40)]
        process_repos(repos, "", max_workers=4)
        # In-flight must stay around 2x workers, not all 40 at once.
        self.assertLessEqual(counter["max"], 4 * 2 + 2)

    def test_rate_limit_retry_then_success(self):
        calls = {"n": 0}

        def flaky(session, owner, repo):
            calls["n"] += 1
            if calls["n"] <= 2:
                return _rate_limited()
            return _ok()

        processing.fetch_repo.side_effect = flaky
        results, errors, cancelled = process_repos(
            [("o", "r")], "", max_workers=1)
        self.assertEqual(len(results), 1)
        self.assertEqual(calls["n"], 3)

    def test_rate_limit_retries_exhausted(self):
        processing.fetch_repo.side_effect = lambda s, o, r: _rate_limited()
        results, errors, cancelled = process_repos(
            [("o", "r")], "", max_workers=1)
        self.assertEqual(len(results), 0)
        self.assertEqual(len(errors), 1)
        self.assertIn("retries exhausted", errors[0]["error"])

    def test_cancellation_preserves_completed(self):
        calls = {"n": 0}
        cancel = threading.Event()

        def slow(session, owner, repo):
            calls["n"] += 1
            if calls["n"] == 3:
                cancel.set()
            time.sleep(0.01)
            return _ok()

        processing.fetch_repo.side_effect = slow
        repos = [(f"o{i}", f"r{i}") for i in range(20)]
        results, errors, cancelled = process_repos(
            repos, "", cancel=cancel, max_workers=4)
        self.assertTrue(cancelled)
        # Completed results are preserved; not every repo is processed.
        self.assertGreater(len(results) + len(errors), 0)
        self.assertLess(len(results) + len(errors), 20)

    def test_cancellation_during_rate_limit_wait(self):
        cancel = threading.Event()

        def rate_limited_once(session, owner, repo):
            return _rate_limited()

        processing.fetch_repo.side_effect = rate_limited_once
        # Fire cancellation shortly after the (instant) wait begins.
        threading.Timer(0.05, cancel.set).start()
        repos = [("o", "r")]
        results, errors, cancelled = process_repos(
            repos, "", cancel=cancel, max_workers=1)
        self.assertTrue(cancelled)

    def test_unexpected_worker_exception_is_isolated(self):
        def boom(session, owner, repo):
            if repo == "boom":
                raise RuntimeError("kaboom")
            return _ok()

        processing.fetch_repo.side_effect = boom
        repos = [("o", "ok1"), ("o", "boom"), ("o", "ok2")]
        results, errors, cancelled = process_repos(
            repos, "", max_workers=2)
        self.assertFalse(cancelled)
        names = {r["name"] for r in results}
        self.assertEqual(names, {"o/ok1", "o/ok2"})

    def test_empty_input(self):
        results, errors, cancelled = process_repos([], "")
        self.assertEqual(results, [])
        self.assertEqual(errors, [])
        self.assertFalse(cancelled)


if __name__ == "__main__":
    unittest.main()
