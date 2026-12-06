"""Markdown discovery and GitHub repository URL extraction.

Only genuine ``github.com/owner/repo`` references become checking tasks. URLs
with extra path segments (``/tree/main``, ``/issues/123``, ``/pull/123``,
``/releases``) still resolve to the same owner/repo. Reserved *top-level*
GitHub routes (``/settings``, ``/marketplace`` ...) are ignored, but a
repository whose name happens to match a route keyword (e.g. an owner named
``someuser`` with a repo named ``issues``) is kept.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from pathlib import Path

# Matches github.com/OWNER/REPO where OWNER and REPO each begin/end with an
# alphanumeric character. Trailing ".git" and "/" are stripped later.
_GH_URL_RE = re.compile(
    r"https?://github\.com/"
    r"([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)"   # owner
    r"/"
    r"([A-Za-z0-9._-]+)",                            # repo
    re.IGNORECASE,
)

# GitHub top-level routes that are never an owner/repository. When the *first*
# path segment is one of these, the URL is an unrelated GitHub page.
TOP_LEVEL_ROUTES = frozenset(
    "about apps blog collections contact dashboard explore features gists "
    "login logout join marketplace new notifications oauth orgs pricing "
    "reads search security settings sponsors topics trending events "
    "codespaces account teams site deals".split()
)


def extract_repos(filepaths: str | Path | Iterable[str | Path]) -> list[tuple[str, str]]:
    """Return de-duplicated ``[(owner, repo), ...]`` from one or more files."""
    if isinstance(filepaths, (str, Path)):
        filepaths = [filepaths]

    seen: set[str] = set()
    out: list[tuple[str, str]] = []
    for filepath in filepaths:
        try:
            text = Path(filepath).read_text(encoding="utf-8", errors="ignore")
        except (OSError, UnicodeError):
            # Skip files we cannot read rather than aborting the whole run.
            continue
        for m in _GH_URL_RE.finditer(text):
            owner, repo = m.group(1), m.group(2)
            repo = re.sub(r"\.git$", "", repo.rstrip("/"))
            if owner.lower() in TOP_LEVEL_ROUTES:
                continue
            key = f"{owner}/{repo}".lower()
            if key not in seen:
                seen.add(key)
                out.append((owner, repo))
    return out


def find_markdown_files(folder: str | Path) -> list[str]:
    """Return sorted Markdown files under *folder*, skipping hidden dirs."""
    root = Path(folder)
    return sorted(
        str(path)
        for path in root.rglob("*.md")
        if not any(part.startswith(".") for part in path.relative_to(root).parts)
    )


def expand_input_paths(paths: list[str]) -> list[str]:
    """Expand directories to Markdown files; keep ordinary files as-is."""
    expanded: list[str] = []
    for p in paths:
        path = Path(p)
        if path.is_dir():
            expanded.extend(find_markdown_files(path))
        elif path.is_file():
            expanded.append(str(path))
    return expanded
