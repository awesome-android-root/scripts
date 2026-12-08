#!/usr/bin/env python3
"""Capture deterministic reference data from the preserved Python implementation."""

from __future__ import annotations

import json
import re
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import report_html  # noqa: E402
import report_md  # noqa: E402
from classify import summarize  # noqa: E402
from extraction import extract_repos  # noqa: E402
from outputs import resolve_output_paths  # noqa: E402

NOW = datetime(2024, 6, 1, 12, 0, 0, tzinfo=timezone.utc)


class FrozenDateTime(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW


FrozenDateTime.min = datetime.min


def rec(name: str, days: int | None, stars: int, archived: bool = False):
    return {
        "name": name,
        "url": f"https://github.com/{name}",
        "date": NOW - timedelta(days=days) if days is not None else None,
        "archived": archived,
        "stars": stars,
    }


def main() -> None:
    results = [
        rec("o/active", 0, 10),
        rec("o/aging", 366, 20),
        rec("o/old", 1096, 30),
        rec("o/stale", 1826, 40),
        rec("o/archived", 10, 50, True),
        rec("o/unknown", None, 60),
        rec("o/future", -2, 70),
    ]
    errors = [
        {"name": "o/timeout", "url": "https://github.com/o/timeout", "error": "Timeout"},
        {"name": "o/missing", "url": "https://github.com/o/missing", "error": "Not found (deleted / private)"},
        {"name": "o/timeout2", "url": "https://github.com/o/timeout2", "error": "Timeout"},
    ]
    report_md.datetime = FrozenDateTime
    report_html.datetime = FrozenDateTime

    with tempfile.TemporaryDirectory() as temporary:
        folder = Path(temporary)
        markdown = folder / "report.md"
        html = folder / "report.html"
        report_md.generate_report(results, errors, str(markdown), True, 12)
        report_html.generate_html_report(results, errors, str(html), True, 12)
        markdown_text = markdown.read_text(encoding="utf-8")
        html_text = html.read_text(encoding="utf-8")

        source = folder / "links.md"
        source.write_text(
            "\n".join(
                [
                    "https://github.com/Owner/Repo",
                    "https://github.com/owner/repo.git",
                    "https://github.com/owner/repo/tree/main",
                    "https://github.com/someuser/issues",
                    "https://github.com/settings/profile",
                    "http://github.com/a/b",
                ]
            ),
            encoding="utf-8",
        )
        extracted = extract_repos(source)

    payload = re.search(r"window\.__ROWS__ = (.*?);</script>", html_text, re.S)
    assert payload is not None
    fixture = {
        "now": NOW.isoformat().replace("+00:00", "Z"),
        "records": results,
        "errors": errors,
        "summary": summarize(results, errors, NOW),
        "markdown": markdown_text,
        "html_rows": json.loads(payload.group(1)),
        "extracted": extracted,
        "output_paths": {
            "default": resolve_output_paths("", "md"),
            "both": resolve_output_paths("report.html", "both"),
            "html": resolve_output_paths("archive.tar.gz", "html"),
        },
    }
    destination = ROOT / "tests" / "fixtures" / "python-parity.json"
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(
        json.dumps(fixture, indent=2, ensure_ascii=False, default=lambda value: value.isoformat()) + "\n",
        encoding="utf-8",
    )
    print(destination)


if __name__ == "__main__":
    main()
