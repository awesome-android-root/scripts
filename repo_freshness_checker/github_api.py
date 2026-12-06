"""GitHub REST API access: per-thread sessions and rate-limit coordination.

Design goals (see project brief section 5):
  * each worker thread owns one persistent requests.Session (connection reuse,
    no cross-thread sharing of mutable session state);
  * a small coordinator tracks rate-limit state from response headers and
    never holds its lock while doing network I/O or sleeping;
  * retries are bounded and back off for transient / secondary-limit failures;
  * primary vs secondary limits and ordinary permission errors are kept
    distinct.
"""

from __future__ import annotations

import threading
import time
from datetime import datetime, timezone

import requests

from constants import API_BASE, REQUEST_TIMEOUT, SECONDARY_MIN_WAIT, VERSION


# ─────────────────────────── session pool ───────────────────────────
class SessionPool:
    """Hands each worker thread its own reusable requests.Session."""

    def __init__(self, token: str) -> None:
        self._token = token
        self._local = threading.local()

    def get(self) -> requests.Session:
        s = getattr(self._local, "session", None)
        if s is None:
            s = self._make()
            self._local.session = s
        return s

    def _make(self) -> requests.Session:
        s = requests.Session()
        s.headers.update({
            "Accept": "application/vnd.github.v3+json",
            "User-Agent": f"RepoFreshnessChecker/{VERSION}",
        })
        if self._token:
            s.headers["Authorization"] = f"Bearer {self._token}"
        adapter = requests.adapters.HTTPAdapter(
            pool_connections=10, pool_maxsize=10, max_retries=0
        )
        s.mount("https://", adapter)
        s.mount("http://", adapter)
        return s

    def close(self) -> None:
        s = getattr(self._local, "session", None)
        if s is not None:
            s.close()
            self._local.session = None


# ──────────────────── rate-limit coordinator ──────────────────────
class RateLimitCoordinator:
    """Shared, lock-free-during-I/O rate-limit state across workers.

    The internal lock is held only for micro-operations that read/write a
    couple of integers - never across network calls or sleeps.
    """

    def __init__(self, cancel: threading.Event | None = None) -> None:
        self._cancel = cancel
        self._lock = threading.Lock()
        self._remaining: int | None = None
        self._reset_ts: int | None = None  # epoch seconds

    def set_initial(self, remaining: int | None, reset_ts: int | None) -> None:
        with self._lock:
            self._remaining = remaining
            self._reset_ts = reset_ts

    def note_response(self, status: int, headers: dict) -> None:
        """Update estimates from response headers (called on every response)."""
        rem = headers.get("X-RateLimit-Remaining")
        reset = headers.get("X-RateLimit-Reset")
        with self._lock:
            if rem is not None:
                try:
                    self._remaining = int(rem)
                except (TypeError, ValueError):
                    pass
            if reset is not None:
                try:
                    self._reset_ts = int(reset)
                except (TypeError, ValueError):
                    pass

    def note_exhausted(self) -> None:
        with self._lock:
            self._remaining = 0

    def _cancelled(self) -> bool:
        return self._cancel is not None and self._cancel.is_set()

    def _sleep(self, seconds: float) -> None:
        """Interruptible sleep that yields promptly when cancellation fires."""
        end = time.monotonic() + max(0.0, seconds)
        while time.monotonic() < end:
            if self._cancelled():
                return
            time.sleep(0.25)

    def wait_until_reset(self, log=None) -> bool:
        """If the primary limit looks exhausted, sleep until reset.

        Returns True if it waited (or was cancelled mid-wait). Never holds a
        lock while sleeping.
        """
        while True:
            with self._lock:
                remaining = self._remaining
                reset_ts = self._reset_ts
            if remaining is None or remaining > 0:
                return False
            if self._cancelled():
                return True
            wait = max(0.0, (reset_ts or time.time()) - time.time()) + 2.0
            if wait <= 0:
                with self._lock:
                    self._remaining = None
                return False
            if log:
                log(f"⏳ Rate limit exhausted - waiting {wait:.0f}s for reset")
            self._sleep(wait)
            if self._cancelled():
                return True
            # Assume the quota is restored once the window passes.
            with self._lock:
                self._remaining = None
            return True

    def sleep(self, seconds: float) -> None:
        self._sleep(seconds)


# ──────────────────────── response parsing ─────────────────────────
def classify_status(status: int, headers: dict) -> str:
    """Bucket an HTTP status into a coarse result category.

    Distinguishes primary/secondary rate limits from ordinary permission and
    server errors so the caller can decide whether to retry.
    """
    retry_after = headers.get("Retry-After")
    remaining = headers.get("X-RateLimit-Remaining")
    reset = headers.get("X-RateLimit-Reset")

    if status == 200:
        return "ok"
    if status == 401:
        return "unauthorized"
    if status == 404:
        return "not_found"
    if status == 451:
        return "unavailable"
    if status == 429:
        return "rate_limit"
    if status == 403:
        if remaining == "0":
            return "rate_limit_primary"
        if retry_after is not None or reset is not None:
            return "rate_limit_secondary"
        # No rate-limit signal: this is a permission / SSO error, not a limit.
        return "forbidden"
    if 500 <= status < 600:
        return "server_error"
    return "other_error"


def rate_limit_wait(kind: str, headers: dict, attempt: int) -> float:
    """Seconds to wait before retrying a rate-limited response."""
    ra = headers.get("Retry-After")
    if ra is not None:
        try:
            return max(1.0, float(ra))
        except (TypeError, ValueError):
            pass
    reset = headers.get("X-RateLimit-Reset")
    if reset is not None:
        try:
            wait = max(0, int(reset) - int(time.time())) + 2
            return max(2.0, wait)
        except (TypeError, ValueError):
            pass
    if kind == "rate_limit_secondary":
        return float(SECONDARY_MIN_WAIT * (2 ** min(attempt, 4)))
    return float(SECONDARY_MIN_WAIT)


def parse_timestamp(value: str | None):
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(
            tzinfo=timezone.utc
        )
    except (ValueError, TypeError):
        return None


def fetch_repo(session: requests.Session, owner: str, repo: str) -> dict:
    """Fetch one repository's metadata.

    Returns a dict with at least ``ok`` and ``error`` keys. On success it also
    carries ``pushed_at`` (datetime|None), ``archived`` and ``stars``. The raw
    ``status`` and ``headers`` are included so the caller can coordinate
    rate-limits.
    """
    try:
        r = session.get(
            f"{API_BASE}/repos/{owner}/{repo}",
            timeout=REQUEST_TIMEOUT,
        )
    except requests.exceptions.Timeout:
        return {"ok": False, "error": "Timeout", "transient": True,
                "status": 0, "headers": {}}
    except requests.exceptions.ConnectionError:
        return {"ok": False, "error": "Connection error", "transient": True,
                "status": 0, "headers": {}}
    except requests.exceptions.RequestException as exc:
        return {"ok": False, "error": f"Request failed: {exc}",
                "transient": True, "status": 0, "headers": {}}

    status = r.status_code
    headers = dict(r.headers)
    kind = classify_status(status, headers)

    if kind == "ok":
        try:
            d = r.json()
        except ValueError:
            return {"ok": False, "error": "Malformed API response",
                    "status": status, "headers": headers}
        return {
            "ok": True,
            "pushed_at": parse_timestamp(d.get("pushed_at")),
            "archived": bool(d.get("archived", False)),
            "stars": int(d.get("stargazers_count", 0) or 0),
            "description": d.get("description") or "",
            "status": status,
            "headers": headers,
        }

    if kind == "not_found":
        return {"ok": False, "error": "Not found (deleted / private)",
                "status": status, "headers": headers}
    if kind == "unavailable":
        return {"ok": False, "error": "Unavailable (DMCA / legal)",
                "status": status, "headers": headers}
    if kind == "unauthorized":
        return {"ok": False, "error": "Unauthorized (401) - token rejected",
                "status": status, "headers": headers}
    if kind == "forbidden":
        return {"ok": False, "error": "Forbidden (403)", "status": status,
                "headers": headers}
    if kind in ("rate_limit", "rate_limit_primary", "rate_limit_secondary"):
        return {"ok": False, "error": "Rate-limited", "rate_limited": True,
                "rl_kind": kind, "status": status, "headers": headers}
    if kind == "server_error":
        return {"ok": False, "error": "Server error", "transient": True,
                "status": status, "headers": headers}
    return {"ok": False, "error": f"HTTP {status}", "status": status,
            "headers": headers}


def fetch_initial(token: str | None) -> dict | None:
    """One preflight call to estimate the starting rate-limit state."""
    s = requests.Session()
    s.headers.update({
        "Accept": "application/vnd.github.v3+json",
        "User-Agent": f"RepoFreshnessChecker/{VERSION}",
    })
    if token:
        s.headers["Authorization"] = f"Bearer {token}"
    try:
        r = s.get(f"{API_BASE}/rate_limit", timeout=REQUEST_TIMEOUT)
    except requests.exceptions.RequestException:
        return None
    finally:
        s.close()
    if r.status_code != 200:
        return None
    try:
        c = r.json()["resources"]["core"]
    except (ValueError, KeyError, TypeError):
        return None
    return {"limit": c.get("limit"), "remaining": c.get("remaining"),
            "reset_ts": c.get("reset")}
