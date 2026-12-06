"""Concurrent repository processing with bounded submission and cancellation.

Key improvements over the original single-shot submission:
  * each worker uses its own persistent session (see github_api.SessionPool);
  * at most ~``max_workers * 2`` futures are in flight - tasks are submitted
    as earlier ones complete, keeping memory flat for very large lists;
  * cancellation stops new submissions, cancels pending futures, lets in-flight
    requests finish, and preserves every completed result;
  * no shared lock is held during network I/O or sleeps.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

from constants import DEFAULT_WORKERS, MAX_RETRIES
from github_api import (RateLimitCoordinator, SessionPool, fetch_initial,
                       fetch_repo, rate_limit_wait)
from classify import age_days


def process_repos(
    repos: list[tuple[str, str]],
    token: str,
    progress_cb=None,   # (cur, total, dyn_info) -> None
    log_cb=None,         # (msg: str) -> None
    result_cb=None,      # (record: dict) -> None, called as each repo lands
    cancel: threading.Event | None = None,
    max_workers: int = DEFAULT_WORKERS,
    max_retries: int = MAX_RETRIES,
) -> tuple[list[dict], list[dict], bool]:
    """Check all *repos* concurrently.

    Returns ``(results, errors, cancelled)``. *results* holds records with
    ``date``/``archived``/``stars``; *errors* holds records with ``error``.
    """
    pool = SessionPool(token)
    coordinator = RateLimitCoordinator(cancel)

    # One preflight call to seed the rate-limit estimate (no per-repo polling).
    try:
        initial = fetch_initial(token)
    except Exception:  # pragma: no cover - defensive
        initial = None
    if initial and log_cb:
        tag = "Authenticated" if token else "Unauthenticated"
        rem = initial.get("remaining")
        lim = initial.get("limit")
        if rem is not None and lim is not None:
            log_cb(f"🔑 {tag} - rate limit {rem}/{lim}")
        coordinator.set_initial(initial.get("remaining"), initial.get("reset_ts"))

    total = len(repos)
    if total == 0:
        return [], [], False

    results: list[dict] = []
    errors: list[dict] = []
    results_lock = threading.Lock()
    processed = 0
    processed_lock = threading.Lock()
    start = time.monotonic()
    cancelled = False

    def _check_one(owner: str, repo: str):
        """Check one repo with bounded retries. Returns None if cancelled."""
        if cancel and cancel.is_set():
            return None
        session = pool.get()
        attempt = 0
        while True:
            if cancel and cancel.is_set():
                return None

            # Proactive cooldown only when we *know* the limit is exhausted.
            coordinator.wait_until_reset(log_cb)
            if cancel and cancel.is_set():
                return None

            info = fetch_repo(session, owner, repo)
            coordinator.note_response(info.get("status", 0), info.get("headers", {}))

            if info["ok"]:
                return (owner, repo, info)

            if info.get("rate_limited"):
                if attempt >= max_retries:
                    return (owner, repo,
                            {"ok": False,
                             "error": "Rate-limited (retries exhausted)"})
                wait_s = rate_limit_wait(info["rl_kind"], info["headers"], attempt)
                if log_cb:
                    log_cb(f"⏳ Rate-limited - waiting {wait_s:.0f}s …")
                coordinator.sleep(wait_s)
                attempt += 1
                continue

            if info.get("transient"):
                if attempt >= max_retries:
                    return (owner, repo, {"ok": False, "error": info["error"]})
                wait_s = min(60.0, 2.0 ** (attempt + 1))
                if log_cb:
                    log_cb(f"⏳ {info['error']} - retrying in {wait_s:.0f}s …")
                coordinator.sleep(wait_s)
                attempt += 1
                continue

            # Permanent error (404, 401, 403 permission, 451, 4xx/5xx edge).
            return (owner, repo, {"ok": False, "error": info["error"]})

    def _handle(owner: str, repo: str, info: dict) -> None:
        nonlocal processed
        with processed_lock:
            processed += 1
            cur = processed

        elapsed = time.monotonic() - start
        rate = cur / elapsed if elapsed > 0 else 0.0
        eta = (total - cur) / rate if rate > 0 else 0.0
        if progress_cb:
            progress_cb(cur, total, {"cur": cur, "total": total,
                                     "eta": eta, "rate": rate})

        if info["ok"]:
            record = {
                "name": f"{owner}/{repo}",
                "date": info["pushed_at"],
                "url": f"https://github.com/{owner}/{repo}",
                "archived": info["archived"],
                "stars": info["stars"],
            }
            with results_lock:
                results.append(record)
            if result_cb:
                result_cb(record)
            ds = record["date"].strftime("%Y-%m-%d") if record["date"] else "n/a"
            arc = " [ARCHIVED]" if record["archived"] else ""
            if log_cb:
                log_cb(f"[{cur}/{total}] ✅ {owner}/{repo}  -  {ds}{arc}")
        else:
            record = {
                "name": f"{owner}/{repo}",
                "url": f"https://github.com/{owner}/{repo}",
                "error": info["error"],
            }
            with results_lock:
                errors.append(record)
            if result_cb:
                result_cb(record)
            if log_cb:
                log_cb(f"[{cur}/{total}] ❌ {owner}/{repo}  -  {info['error']}")

    # ── bounded submission driver ──────────────────────────────
    queue: deque[tuple[str, str]] = deque(repos)
    inflight: dict = {}
    cancel_handled = False

    def submit_next() -> None:
        if not queue:
            return
        if cancel is not None and cancel.is_set():
            return
        o, r = queue.popleft()
        fut = executor.submit(_check_one, o, r)
        inflight[fut] = (o, r)

    try:
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            # Seed the in-flight window (≈ 2× workers).
            for _ in range(min(max_workers * 2, total)):
                submit_next()

            while inflight:
                if cancel is not None and cancel.is_set() and not cancel_handled:
                    cancel_handled = True
                    cancelled = True
                    for fut in list(inflight):
                        if not fut.done():
                            fut.cancel()
                    if log_cb:
                        log_cb("⛔ Cancelled - no new checks scheduled; "
                               "finishing in-flight requests.")

                try:
                    done, _ = wait(inflight, return_when=FIRST_COMPLETED,
                                   timeout=0.5)
                except KeyboardInterrupt:
                    if cancel is not None:
                        cancel.set()
                    continue

                for fut in done:
                    key = inflight.pop(fut, None)
                    if key is None:
                        continue
                    owner, repo = key
                    try:
                        res = fut.result()
                    except KeyboardInterrupt:
                        if cancel is not None:
                            cancel.set()
                        continue
                    except BaseException as exc:  # unexpected worker failure
                        if log_cb:
                            log_cb(f"❌ Worker error on {owner}/{repo}: {exc}")
                        continue
                    if res is None:
                        continue
                    _handle(*res)
                    submit_next()
    finally:
        pool.close()

    # A cancel that fires as the final future resolves can empty *inflight*
    # before the top-of-loop check runs, so re-read the flag on exit.
    if cancel is not None and cancel.is_set():
        cancelled = True

    return results, errors, cancelled


# Re-export for callers that want to compute ages without importing classify.
__all__ = ["process_repos", "age_days"]
