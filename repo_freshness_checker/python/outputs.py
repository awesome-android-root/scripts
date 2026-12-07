"""Resolve the report file path(s) for a chosen output format.

The behaviour is shared by the CLI and the GUI so both honour the same rules:

  * ``md``   -> a single ``.md`` file
  * ``html`` -> a single ``.html`` file
  * ``both`` -> a ``.md`` and a ``.html`` file (never written to the same path)

The extension is derived from the format, not blindly from the user's
``-o`` argument, so ``-o report.html -f both`` still yields ``report.md`` and
``report.html``.
"""

from __future__ import annotations

from pathlib import Path


def resolve_output_paths(output: str, fmt: str) -> list[str]:
    out = (output or "").strip() or "freshness_report"
    base = Path(out).with_suffix("")  # drop any supplied extension
    if fmt == "html":
        return [f"{base}.html"]
    if fmt == "both":
        return [f"{base}.md", f"{base}.html"]
    return [f"{base}.md"]
