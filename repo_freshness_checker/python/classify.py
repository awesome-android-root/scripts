"""Status classification and summary statistics.

This is the single source of truth for freshness buckets, health scores and
derived numbers. The thresholds are intentionally fixed and must not change.
"""

from __future__ import annotations

import statistics
from datetime import datetime

# (key, display label, range hint) - one entry per status, report order.
STATUS_BUCKETS: list[tuple[str, str, str]] = [
    ("active",   "🟢 Active",   "< 1 yr"),
    ("aging",    "🟡 Aging",    "1-3 yrs"),
    ("old",      "🟠 Old",      "3-5 yrs"),
    ("stale",    "🔴 Stale",    "5+ yrs"),
    ("archived", "📦 Archived", "read-only"),
    ("unknown",  "❓ Unknown",  "no push date"),
]

STATUS_LABEL = {key: label for key, label, _ in STATUS_BUCKETS}

# Health bands keyed by the minimum ratio they require.
HEALTH_BANDS = (
    (0.9, "🟢", "Excellent"),
    (0.7, "🟡", "Fair"),
    (0.4, "🟠", "Poor"),
)

# Sort rank within the status column (stalest first; unknown/archived last).
STATUS_ORDER = {
    "Stale": 0, "Old": 1, "Aging": 2, "Active": 3,
    "Archived": 4, "Unknown": 5, "Unreachable": 6,
}

DAY = 86_400
YEAR = 365  # days; the app measures *push* freshness in 365-day years.


def age_days(record: dict, now: datetime) -> int | None:
    """Whole days since the last push, or None when no date is known."""
    date = record.get("date")
    if not date:
        return None
    return max(0, (now - date).days)


def bucket_for_days(days: int) -> str:
    if days > 5 * YEAR:
        return "stale"
    if days > 3 * YEAR:
        return "old"
    if days > YEAR:
        return "aging"
    return "active"


def bucket(record: dict, now: datetime) -> str:
    """Classify a result record into exactly one status bucket."""
    if record.get("archived"):
        return "archived"
    days = age_days(record, now)
    if days is None:
        # No usable push timestamp: keep distinct from Archived.
        return "unknown"
    return bucket_for_days(days)


def status_label(days: int | None, archived: bool) -> str:
    """Human-readable status label for a repo of the given age."""
    if archived:
        return STATUS_LABEL["archived"]
    if days is None:
        return STATUS_LABEL["unknown"]
    return STATUS_LABEL[bucket_for_days(days)]


def age_str(days: int | float) -> str:
    if days <= 0:
        return "today"
    y, rem = divmod(int(days), YEAR)
    m = rem // 30
    if y:
        return f"{y}y {m}m" if m else f"{y}y"
    if m:
        return f"{m}m"
    return f"{int(days)}d"


def group_errors(errors: list[dict]) -> dict[str, int]:
    """Count errors by kind so reports can summarise the failures."""
    kinds: dict[str, int] = {}
    for e in errors:
        kind = e.get("error", "Unknown error")
        kinds[kind] = kinds.get(kind, 0) + 1
    return dict(sorted(kinds.items(), key=lambda kv: (-kv[1], kv[0])))


def summarize(results: list[dict], errors: list[dict], now: datetime) -> dict:
    """Derive every number both report formats need.

    *results* may be supplied pre-sorted, but this function re-derives the
    dated ordering itself so callers don't have to.
    """
    counts = {key: 0 for key, _, _ in STATUS_BUCKETS}
    dated: list[dict] = []
    for r in results:
        counts[bucket(r, now)] += 1
        if r.get("date"):
            dated.append(r)
    dated.sort(key=lambda r: r["date"])

    # Health: share of *live* repos (reachable, not archived, not unknown)
    # updated within the last year.
    live = len(results) - counts["archived"] - counts["unknown"]
    fresh = sum(
        1 for r in dated
        if not r.get("archived") and (d := age_days(r, now)) is not None and d <= YEAR
    )
    ratio = fresh / live if live else 0.0

    if live:
        emoji, label = next(
            ((e, l) for t, e, l in HEALTH_BANDS if ratio >= t),
            ("🔴", "Critical"),
        )
    else:
        emoji, label = "❓", "No data"

    ages = sorted(d for d in (age_days(r, now) for r in dated)
                  if d is not None)
    median = int(statistics.median(ages)) if ages else None

    return {
        "counts": counts,
        "total_ok": len(results),
        "total_err": len(errors),
        "total": len(results) + len(errors),
        "stars": sum(r.get("stars", 0) for r in results),
        "oldest": dated[0] if dated else None,
        "newest": dated[-1] if dated else None,
        "median_days": median,
        "fresh": fresh,
        "live": live,
        "ratio": ratio,
        "health": f"{emoji} {label}",
        "health_emoji": emoji,
        "health_label": label,
        "error_kinds": group_errors(errors),
    }
