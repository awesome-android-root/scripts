"""Markdown report generation (standalone, dependency-free)."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from classify import STATUS_BUCKETS, age_days, age_str, status_label, summarize
from constants import VERSION


def generate_report(
    results: list[dict],
    errors: list[dict],
    path: str,
    cancelled: bool = False,
    total: int | None = None,
) -> None:
    """Write a Markdown report, sorted oldest push first."""
    now = datetime.now(timezone.utc)
    results = sorted(
        results,
        key=lambda r: r.get("date") or datetime.min.replace(tzinfo=timezone.utc),
    )
    s = summarize(results, errors, now)

    L: list[str] = []
    L.append("# 📊 Repository Freshness\n")
    L.append(f"_{now.strftime('%Y-%m-%d %H:%M')} UTC · "
             f"{s['total']} repositories checked_\n")

    share = f"{s['ratio']:.0%}"
    L.append(f"**{s['health']}** — {share} of live repos were "
             f"updated within the past year "
             f"({s['fresh']} of {s['live']}).\n")

    L.append("| Status | Range | Count | Share |")
    L.append("|:--|:--|--:|--:|")
    for key, label, rng in STATUS_BUCKETS:
        n = s["counts"][key]
        pct = f"{n / s['total_ok']:.1%}" if s["total_ok"] else "–"
        L.append(f"| {label} | {rng} | {n} | {pct} |")
    L.append(f"| **Total reachable** | | **{s['total_ok']}** | |")
    if errors:
        L.append(f"| ⚠️ Unreachable | 404 / 403 / network | {s['total_err']} | |")
    L.append("")

    facts = [f"⭐ **{s['stars']:,}** stars in total"]
    if s["oldest"]:
        facts.append(f"oldest push {age_str(age_days(s['oldest'], now))} ago "
                     f"(`{s['oldest']['date']:%Y-%m-%d}`)")
    if s["median_days"] is not None:
        facts.append(f"median age **{age_str(s['median_days'])}**")
    if s["newest"]:
        facts.append(f"newest push `{s['newest']['date']:%Y-%m-%d}`")
    L.append(" · ".join(facts) + "\n")

    L.append("## Repositories\n")
    L.append(f"Oldest first. {s['total_ok']} of {s['total']} reachable.\n")
    L.append("| # | Repository | Last push | Age | ⭐ | Status |")
    L.append("|--:|:--|:--|--:|--:|:--|")
    for i, r in enumerate(results, 1):
        d = age_days(r, now)
        if d is None:
            ds, age, st = "n/a", "–", "❓ Unknown"
        else:
            ds, age = f"{r['date']:%Y-%m-%d}", age_str(d)
            st = status_label(d, r["archived"])
        L.append(f"| {i} | [{r['name']}]({r['url']}) | {ds} | {age} | "
                 f"{r['stars']:,} | {st} |")
    L.append("")

    if errors:
        L.append("## Unreachable\n")
        summary = ", ".join(f"{n}× {kind}"
                            for kind, n in s["error_kinds"].items())
        L.append(f"{len(errors)} of {s['total']} repositories could not be "
                 f"checked — {summary}.\n")
        L.append("| # | Repository | Error |")
        L.append("|--:|:--|:--|")
        for i, e in enumerate(errors, 1):
            L.append(f"| {i} | [{e['name']}]({e['url']}) | {e['error']} |")
        L.append("")

    if cancelled:
        checked = s["total"]
        t = total if total is not None else checked
        L.append(f"> ⚠️ **Incomplete report** — the run was cancelled after "
                 f"{checked} of {t} repositories were checked.\n")

    L.append("---")
    L.append(f"<sub>Repo Freshness Checker v{VERSION} · "
             f"buckets by age of last push: 🟢 &lt;1 yr · 🟡 1-3 yrs · "
             f"🟠 3-5 yrs · 🔴 &gt;5 yrs · 📦 archived · ❓ unknown</sub>")

    Path(path).write_text("\n".join(L) + "\n", encoding="utf-8")
