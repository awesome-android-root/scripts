import os
import sys
import threading
import time
import unittest
from datetime import timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import requests  # noqa: E402
from github_api import (RateLimitCoordinator, classify_status,  # noqa: E402
                        fetch_repo, parse_timestamp, rate_limit_wait)


class FakeResponse:
    def __init__(self, status_code=200, headers=None, json_data=None,
                 raise_json=False):
        self.status_code = status_code
        self.headers = headers or {}
        self._json = json_data
        self._raise_json = raise_json

    def json(self):
        if self._raise_json:
            raise ValueError("bad")
        return self._json


class FakeSession:
    def __init__(self, response):
        self._response = response
        self.calls = 0

    def get(self, *a, **k):
        self.calls += 1
        if isinstance(self._response, Exception):
            raise self._response
        return self._response


class TestApi(unittest.TestCase):
    def test_parse_timestamp(self):
        import datetime
        self.assertEqual(
            parse_timestamp("2020-01-02T03:04:05Z"),
            datetime.datetime(2020, 1, 2, 3, 4, 5, tzinfo=timezone.utc))
        self.assertIsNone(parse_timestamp(None))
        self.assertIsNone(parse_timestamp("garbage"))

    def test_fetch_ok(self):
        resp = FakeResponse(200, {}, {"pushed_at": "2020-01-02T03:04:05Z",
                                      "archived": True, "stargazers_count": 42})
        info = fetch_repo(FakeSession(resp), "o", "r")
        self.assertTrue(info["ok"])
        self.assertTrue(info["archived"])
        self.assertEqual(info["stars"], 42)
        self.assertIsNotNone(info["pushed_at"])

    def test_fetch_ok_empty_repo_no_date(self):
        resp = FakeResponse(200, {}, {"pushed_at": None, "archived": False,
                                      "stargazers_count": 0})
        info = fetch_repo(FakeSession(resp), "o", "r")
        self.assertTrue(info["ok"])
        self.assertIsNone(info["pushed_at"])

    def test_fetch_malformed_json(self):
        info = fetch_repo(FakeSession(FakeResponse(200, {}, raise_json=True)),
                          "o", "r")
        self.assertFalse(info["ok"])

    def test_fetch_401(self):
        info = fetch_repo(FakeSession(FakeResponse(401)), "o", "r")
        self.assertFalse(info["ok"])
        self.assertNotIn("rate_limited", info)
        self.assertIn("401", info["error"])

    def test_fetch_404(self):
        info = fetch_repo(FakeSession(FakeResponse(404)), "o", "r")
        self.assertFalse(info["ok"])
        self.assertIn("deleted", info["error"])

    def test_fetch_451(self):
        info = fetch_repo(FakeSession(FakeResponse(451)), "o", "r")
        self.assertIn("DMCA", info["error"])

    def test_fetch_403_primary_rate_limit(self):
        resp = FakeResponse(403, {"X-RateLimit-Remaining": "0",
                                  "X-RateLimit-Reset": "9999999999"})
        self.assertTrue(fetch_repo(FakeSession(resp), "o", "r").get("rate_limited"))

    def test_fetch_403_secondary_with_retry_after(self):
        resp = FakeResponse(403, {"Retry-After": "30"})
        self.assertTrue(fetch_repo(FakeSession(resp), "o", "r").get("rate_limited"))

    def test_fetch_403_permission_not_rate_limit(self):
        resp = FakeResponse(403, {})
        info = fetch_repo(FakeSession(resp), "o", "r")
        self.assertFalse(info["ok"])
        self.assertNotIn("rate_limited", info)
        self.assertEqual(info["error"], "Forbidden (403)")

    def test_fetch_429(self):
        resp = FakeResponse(429, {"X-RateLimit-Reset": "9999999999"})
        self.assertTrue(fetch_repo(FakeSession(resp), "o", "r").get("rate_limited"))

    def test_fetch_502_transient(self):
        self.assertTrue(fetch_repo(FakeSession(FakeResponse(502)), "o", "r")
                        .get("transient"))

    def test_fetch_timeout(self):
        info = fetch_repo(FakeSession(requests.exceptions.Timeout()), "o", "r")
        self.assertTrue(info.get("transient"))
        self.assertIn("Timeout", info["error"])

    def test_fetch_connection_error(self):
        info = fetch_repo(FakeSession(requests.exceptions.ConnectionError()),
                          "o", "r")
        self.assertTrue(info.get("transient"))

    def test_classify_status(self):
        self.assertEqual(classify_status(200, {}), "ok")
        self.assertEqual(classify_status(401, {}), "unauthorized")
        self.assertEqual(classify_status(404, {}), "not_found")
        self.assertEqual(classify_status(451, {}), "unavailable")
        self.assertEqual(classify_status(429, {}), "rate_limit")
        self.assertEqual(classify_status(403, {"X-RateLimit-Remaining": "0"}),
                         "rate_limit_primary")
        self.assertEqual(classify_status(403, {"Retry-After": "30"}),
                         "rate_limit_secondary")
        self.assertEqual(classify_status(403, {}), "forbidden")
        self.assertEqual(classify_status(503, {}), "server_error")

    def test_rate_limit_wait_retry_after(self):
        self.assertEqual(rate_limit_wait("rate_limit", {"Retry-After": "12"}, 0),
                         12.0)

    def test_rate_limit_wait_reset(self):
        future = int(time.time()) + 100
        w = rate_limit_wait("rate_limit_primary",
                            {"X-RateLimit-Reset": str(future)}, 0)
        self.assertGreaterEqual(w, 100)

    def test_rate_limit_wait_secondary_exponential(self):
        w0 = rate_limit_wait("rate_limit_secondary", {}, 0)
        w2 = rate_limit_wait("rate_limit_secondary", {}, 2)
        self.assertGreater(w2, w0)
        self.assertGreaterEqual(w0, 60)

    def test_coordinator_note_response(self):
        c = RateLimitCoordinator()
        c.note_response(403, {"X-RateLimit-Remaining": "5",
                              "X-RateLimit-Reset": "12345"})
        self.assertFalse(c.wait_until_reset())

    def test_coordinator_wait_until_reset_interruptible(self):
        cancel = threading.Event()
        c = RateLimitCoordinator(cancel)
        c.set_initial(0, int(time.time()) + 100)
        cancel.set()
        self.assertTrue(c.wait_until_reset())

    def test_coordinator_cancelled_during_sleep(self):
        cancel = threading.Event()
        c = RateLimitCoordinator(cancel)
        c.set_initial(0, int(time.time()) + 1000)
        threading.Timer(0.05, cancel.set).start()
        start = time.monotonic()
        result = c.wait_until_reset()
        elapsed = time.monotonic() - start
        self.assertTrue(result)
        self.assertLess(elapsed, 5)


if __name__ == "__main__":
    unittest.main()
