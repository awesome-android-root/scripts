# repo_freshness_checker

Checks GitHub repositories listed in Markdown files for their **last-push
freshness** via the GitHub REST API and produces a sorted Markdown and/or
standalone HTML report with health scores, star totals and freshness metrics.
Runs concurrently for speed and offers both a command-line interface and a
terminal UI.

> The tool measures the age of a repository's **last push** (`pushed_at`), not
> necessarily the age of the last commit on the default branch.

## Requirements

- **Bun 1.4.5+** for development, tests, and the source CLI/TUI.
- **Node.js 26+** also runs the TypeScript sources without a build step.
- A native Linux, macOS, or Windows binary can be built with **scriptc 0.5.1**.

```bash
bun install
```

No Python or Tk runtime is required by the TypeScript implementation. The
original Python modules and their regression suite remain in this repository
as a migration reference.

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
bun src/main.ts README.md -o report.md -t <github_token>

# Several category pages; duplicate repositories are checked once
bun src/main.ts docs/apps-and-modules/*.md -o report.md -t <github_token>

# HTML (standalone, sortable, filterable, themeable)
bun src/main.ts docs/ -o report.html -f html -t <github_token>

# Both formats from one run
bun src/main.ts docs/ -o report -f both -t <github_token>
```

### Output format rules

| Invocation               | Files produced              |
| ------------------------ | --------------------------- |
| `-o report.md -f md`     | `report.md`                 |
| `-o report.html -f html` | `report.html`               |
| `-o report.md -f both`   | `report.md` + `report.html` |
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

## Terminal interface

```bash
bun src/main.ts --tui
# or simply:
bun src/main.ts
```

The TUI has Dashboard, Token, Input, Output, Results, Logs, and Settings tabs.
It reads the same Markdown files, checks repositories with bounded concurrency,
shows results as they arrive, and writes the same reports as the CLI. Token
values are masked by default; a deliberate reveal action displays the draft.
Destructive actions require confirmation.

Shortcuts: `Ctrl+R` start · `Ctrl+X`/`Ctrl+C` stop · `Ctrl+Q` quit ·
`Alt+1`–`Alt+7` switch tabs · `Ctrl+O` input · `Ctrl+S` save token ·
`Ctrl+F` or `/` search · `F` cycle the result status filter · `Enter` open the
selected repository · `Ctrl+Y` copy its URL · `Esc` return to Dashboard.
Confirmation dialogs trap focus and default to Cancel.

The terminal interface needs a real TTY. It is not a desktop/Tk GUI, and
headless processes should use the CLI.

### Status filters

Active, Aging, Old, Stale, **Archived**, **Unknown** and Unreachable. An
**Unknown** repository is one GitHub reports as reachable but with **no usable
push timestamp** (e.g. an empty repository) — it is kept distinct from Archived
and is excluded from the health-score denominator.

## Freshness classification

| Status      | Last push age                 |
| ----------- | ----------------------------- |
| 🟢 Active   | ≤ 365 days                    |
| 🟡 Aging    | > 365 and ≤ 3 × 365 days      |
| 🟠 Old      | > 3 × 365 and ≤ 5 × 365 days  |
| 🔴 Stale    | > 5 × 365 days                |
| 📦 Archived | explicitly archived by GitHub |
| ❓ Unknown  | reachable but no `pushed_at`  |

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

Strict TypeScript is split into focused modules without a framework or service
layer:

- `src/classification.ts` — age buckets, health scores, and summary statistics.
- `src/extraction.ts` — Markdown discovery, GitHub URL parsing, deduplication.
- `src/github.ts` — fetch client, response classification, and interruptible
  rate-limit coordination.
- `src/processing.ts` — bounded concurrent workers, retries, and cancellation.
- `src/report-markdown.ts` / `src/report-html.ts` — report generation.
- `src/cli.ts` / `src/tui-model.ts` / `src/tui-view.ts` — CLI and terminal UI.
- `src/storage.ts` / `src/preferences.ts` / `src/tokens.ts` — safe local storage.

### Concurrency & rate limits

- A fixed pool of async workers reuses the native fetch stack; at most the
  configured number of checks run concurrently.
- A `RateLimitCoordinator` tracks rate-limit state from response headers;
  cooldowns are interruptible by cancellation.
- Primary (`403` / remaining `0`, `429`) and secondary (`Retry-After`,
  exponential back-off) limits are distinguished from ordinary permission errors
  (`401`, `403` without rate-limit signals, `404`, `451`), which are **not**
  retried.
- Each worker takes the next repository from a shared index, keeping the number
  of in-flight checks and scheduling memory bounded for large lists.
- Cancellation stops scheduling immediately, aborts in-flight fetches and
  cooldowns, and **preserves every completed result**; the TUI shows
  **Cancelled** rather than a success message and the report is marked
  incomplete.

## Testing

```bash
bun test                    # TypeScript unit, integration, and Python-parity tests
bun run typecheck           # strict TypeScript, including tests and benchmarks
bun run coverage            # TypeScript test coverage
bun run bench -- 10000      # deterministic extraction/classification/worker benchmark
bun run test:python         # original 84-test Python regression suite
```

The TypeScript suite covers classification boundaries, extraction, API response
and rate-limit handling, bounded processing, cancellation, report safety, CLI
exit codes, storage permissions, TUI state transitions, rendering at multiple
terminal sizes, and a frozen Python reference fixture. Tests use fake clients
and never contact GitHub.

### Native build

```bash
bun run build:native
dist/repo-freshness-checker --version
```

The build needs scriptc's supported native toolchain. With Zig, set
`SCRIPTC_LINKER` to a wrapper that invokes `zig cc` and use a versioned target
(for example `SCRIPTC_TARGET=x86_64-linux-gnu.2.34`). The source configuration in
`src/tsconfig.json` keeps the project strict while disabling two checks that
scriptc 0.5.1 cannot adopt through `extends`; the root `tsconfig.json` remains
the stricter editor/test configuration.

## Limitations

- The TUI requires a TTY; use the CLI for pipes and headless jobs.
- Native builds currently target the host platform; no cross-compiled release
  matrix is provided.
- GitHub's undocumented secondary-limit behaviour can only be approximated from
  response headers; the tool follows GitHub's documented handling rules.
