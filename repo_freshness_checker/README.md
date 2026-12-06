# repo_freshness_checker

Checks GitHub repositories listed in Markdown files for their **last-push
freshness** via the GitHub REST API and produces a sorted Markdown and/or
standalone HTML report with health scores, star totals and freshness metrics.
Runs in parallel for speed and offers both a command-line interface and a
desktop GUI.

> The tool measures the age of a repository's **last push** (`pushed_at`), not
> necessarily the age of the last commit on the default branch.

## Requirements

- Python **3.10+**
- One third-party dependency: **`requests`**

```bash
pip install -r requirements.txt
```

The **GUI** additionally needs Tk:

- Debian/Ubuntu: `sudo apt install python3-tk`
- Arch: `sudo pacman -S tk`
- macOS: `brew install python-tk`
- Windows: ships with the official Python installer

The **CLI** works without Tk.

## Token

Any GitHub token works; public repositories need **no scopes at all**.
Unauthenticated requests are capped at 60/hour, so a token is worth having for
anything longer than a handful of repos.

The token is validated against the API (`GET /user`) before checking starts, so
an invalid or revoked token is reported immediately instead of failing once per
repository. Tokens are stored at `~/.repo-freshness-checker/token` with `0600`
permissions (created with a safe umask to avoid a TOCTOU window). A token is
**only** saved after GitHub has confirmed it, and it is **never** written to a
log or report. You can also use the `GITHUB_TOKEN` environment variable.

## CLI usage

```bash
# Baseline: Markdown only
python repo_freshness_checker.py README.md -o report.md -t <github_token>

# Several category pages; duplicate repositories are checked once
python repo_freshness_checker.py docs/apps-and-modules/*.md -o report.md -t <github_token>

# HTML (standalone, sortable, filterable, themeable)
python repo_freshness_checker.py docs/ -o report.html -f html -t <github_token>

# Both formats from one run
python repo_freshness_checker.py docs/ -o report -f both -t <github_token>
```

### Output format rules

| Invocation | Files produced |
|---|---|
| `-o report.md -f md` | `report.md` |
| `-o report.html -f html` | `report.html` |
| `-o report.md -f both` | `report.md` + `report.html` |
| `-o report.html -f both` | `report.md` + `report.html` |

The extension is derived from the **format**, not blindly from `-o`, so
`-o report.html -f both` never writes both formats into the same file.

### Options

- Positional `input_file` — one or more files **or** folders (folders are
  expanded to their `.md` files recursively, ignoring hidden directories).
- `-o` / `--output` — output base path (default `freshness_report`).
- `-f` / `--format` — `md` (default), `html`, or `both`.
- `-t` / `--token` — GitHub Personal Access Token (falls back to a saved token
  or `$GITHUB_TOKEN`).
- `--save-token` — persist the supplied token after a successful check.
- `-w` / `--workers` — concurrent API workers (default **15**; validated to be
  ≥ 1).

### Exit codes

- `0` — completed and at least one repository was checked successfully.
- `1` — every repository check failed.
- `2` — token rejected / worker count invalid.
- `130` — interrupted by `SIGINT` (a partial report is still written).

## GUI usage

```bash
python repo_freshness_checker.py
```

A folder or file picker reads all `.md` files (recursively, hidden dirs
ignored) and de-duplicates repositories across them. You can also paste or type
a path directly — directories are expanded the same way.

Results appear in the table as they are checked; the worker threads push events
to a thread-safe queue that the UI drains in batches (~60 ms), so the table is
updated incrementally rather than rebuilt on every result. The table is
sortable by clicking any heading and can be narrowed with the search box and the
status dropdown. Double-click a row (or press `Enter`) opens that repository on
GitHub; `Ctrl+C` copies the selected repository name.

Shortcuts: `Ctrl+O` choose folder · `Ctrl+S` save token · `Ctrl+F` focus search
· `Ctrl+Return` start · `Esc` cancel · `Ctrl+C` copy selected.

### Status filters

Active, Aging, Old, Stale, **Archived**, **Unknown** and Unreachable. An
**Unknown** repository is one GitHub reports as reachable but with **no usable
push timestamp** (e.g. an empty repository) — it is kept distinct from Archived
and is excluded from the health-score denominator.

## Freshness classification

| Status | Last push age |
|---|---|
| 🟢 Active | ≤ 365 days |
| 🟡 Aging | > 365 and ≤ 3 × 365 days |
| 🟠 Old | > 3 × 365 and ≤ 5 × 365 days |
| 🔴 Stale | > 5 × 365 days |
| 📦 Archived | explicitly archived by GitHub |
| ❓ Unknown | reachable but no `pushed_at` |

A missing timestamp is **not** interpreted as inactivity or archival.

## Health score

Share of **live** repositories (reachable, not archived, not unknown) updated
within the last year:

- 🟢 **Excellent** — ≥ 90%
- 🟡 **Fair** — ≥ 70%
- 🟠 **Poor** — ≥ 40%
- 🔴 **Critical** — < 40%

Archived and Unknown repositories are excluded from the denominator.

## HTML report

Standalone, dependency-free, works from `file://`:

- sortable columns, live text search, status filter, **Clear Filters**;
- light/dark toggle that remembers the choice and respects the OS colour
  scheme when no choice is saved;
- horizontal-scroll wrapper so all columns stay reachable on narrow screens;
- repository names and error strings are rendered via `textContent` (never
  `innerHTML`) so even malicious-looking data cannot inject markup;
- a banner marks **incomplete** reports produced by cancellation or
  interruption.

## Architecture

The single-file historical script is now an entry point that dispatches to
focused, dependency-free modules:

- `constants.py` — configuration values.
- `tokens.py` — token storage, loading and GitHub-backed verification.
- `extraction.py` — Markdown discovery and GitHub URL extraction.
- `classify.py` — status buckets, health scores and summary statistics (single
  source of truth for thresholds).
- `github_api.py` — per-thread sessions, rate-limit coordinator, response
  classification and retries.
- `processing.py` — bounded concurrent submission, cancellation, retries.
- `outputs.py` — output-path resolution shared by CLI and GUI.
- `report_md.py` / `report_html.py` — report generation.
- `cli.py` / `gui.py` — command-line and Tkinter interfaces.

### Concurrency & rate limits

- Each worker thread owns a persistent `requests.Session` (connection reuse, no
  shared mutable session state).
- A `RateLimitCoordinator` tracks rate-limit state from response headers and
  **never holds its lock during network I/O or sleeps**; cooldowns are
  interruptible by cancellation.
- Primary (`403` / remaining `0`, `429`) and secondary (`Retry-After`,
  exponential back-off) limits are distinguished from ordinary permission errors
  (`401`, `403` without rate-limit signals, `404`, `451`), which are **not**
  retried.
- Submission is **bounded** to ~`2 × workers` in-flight futures; new tasks are
  submitted as earlier ones complete, keeping memory flat for large lists.
- Cancellation stops scheduling immediately, cancels pending futures, lets
  in-flight requests finish/timeout safely, and **preserves every completed
  result**; the GUI shows **Cancelled** rather than a success message and the
  report is marked incomplete.

## Testing

A standard-library `unittest` suite (no pytest, no network) lives in `tests/`:

```bash
python -m unittest discover -s tests -p "test_*.py"
```

It covers URL extraction, freshness/health classification boundaries, API
response parsing and retry decisions, bounded submission, cancellation
(regular and during rate-limit waits), report generation (including safe
rendering of malicious-looking names) and CLI output-format/exit-code
behaviour.

## Limitations

- The GUI requires Tk; it cannot run in a headless environment without a display
  server.
- Drag-and-drop is only available where TkDnD is installed; otherwise paste a
  path or use the folder/file picker (standard Tk has no native drag-and-drop).
- GitHub's undocumented secondary-limit behaviour can only be approximated from
  response headers; the tool follows GitHub's documented handling rules.
