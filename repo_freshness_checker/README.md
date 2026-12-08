# repo_freshness_checker

Checks GitHub repositories listed in Markdown files for their **last-push
freshness** via the GitHub REST API and produces a sorted Markdown and/or
standalone HTML report with health scores, star totals and freshness metrics.
Runs concurrently for speed and offers a browser interface and a
command-line interface.

> The tool measures the age of a repository's **last push** (`pushed_at`), not
> necessarily the age of the last commit on the default branch.

## Setup

### Prerequisites

- **Bun 1.4.5+**
- **Git**
- A GitHub token is optional for public repositories, but recommended for more
  than a handful of checks.

Node.js, Python, and Tk are not required to run the TypeScript implementation.
The original Python implementation remains available under `python/`; it is
optional and is not used by the TypeScript app.

### Install

```bash
git clone https://github.com/awesome-android-root/scripts.git
cd scripts/repo_freshness_checker
bun install
```

Verify the installation:

```bash
bun run typecheck
bun test
```

## Token

Any GitHub token works; public repositories need **no scopes at all**.
Unauthenticated requests are capped at 60/hour, so a token is worth having for
anything longer than a handful of repos.

The token is validated against the API (`GET /user`) before checking starts, so
an invalid or revoked token is reported immediately instead of failing once per
repository. Tokens are stored at `~/.repo-freshness-checker/token` with `0600`
permissions using an exclusively created temporary file and atomic rename.
A token is **only** saved after GitHub has confirmed it, and it is **never**
written to a log or report.

```bash
# Use an environment variable
export GITHUB_TOKEN=<github_token>

# Or validate and save a token for future runs
bun run start -- README.md --token <github_token> --save-token
```

Omit `--token` entirely to check public repositories without authentication.

## Use

### CLI

```bash
# Baseline: Markdown only
bun run start -- README.md -o report.md -t <github_token>

# Several category pages; duplicate repositories are checked once
bun run start -- docs/apps-and-modules/*.md -o report.md -t <github_token>

# HTML (standalone, sortable, filterable, themeable)
bun run start -- docs/ -o report.html -f html -t <github_token>

# Both formats from one run
bun run start -- docs/ -o report -f both -t <github_token>
```

#### Output format rules

| Invocation               | Files produced              |
| ------------------------ | --------------------------- |
| `-o report.md -f md`     | `report.md`                 |
| `-o report.html -f html` | `report.html`               |
| `-o report.md -f both`   | `report.md` + `report.html` |
| `-o report.html -f both` | `report.md` + `report.html` |

The extension is derived from the **format**, not blindly from `-o`, so
`-o report.html -f both` never writes both formats into the same file.

#### Options

- Positional `input_file` — one or more files **or** folders (folders are
  expanded to their `.md` files recursively, ignoring hidden directories).
- `-o` / `--output` — output base path (default `freshness_report`).
- `-f` / `--format` — `md` (default), `html`, or `both`.
- `-t` / `--token` — GitHub Personal Access Token (falls back to a saved token
  or `$GITHUB_TOKEN`).
- `--save-token` — persist the supplied token after a successful check.
- `-w` / `--workers` — concurrent API workers (default **15**; validated to be
  ≥ 1).

#### Exit codes

- `0` — completed and at least one repository was checked successfully.
- `1` — every repository check failed.
- `2` — token rejected / worker count invalid.
- `130` — interrupted by `SIGINT` (a partial report is still written).

### Python implementation

The original Python GUI and CLI are preserved in `python/` for users who still
need them. Install its optional dependency and launch from the repository root:

```bash
# Create the virtual environment
python3 -m venv .venv

# macOS/Linux
. .venv/bin/activate

# Windows PowerShell: .venv\Scripts\Activate.ps1
python -m pip install -r python/requirements.txt

# Launch the original GUI
python3 python/repo_freshness_checker.py

# CLI mode
python3 python/repo_freshness_checker.py README.md -o report.md -t <github_token>
```

The GUI needs Tk, which may need to be installed separately through your
operating system. Its tests run with `bun run test:python`.

### Browser app

```bash
bun run dev
# Choose a port and do not open a browser automatically:
bun src/main.ts --web --port 4173 --no-open
```

The app opens in your browser and binds only to `127.0.0.1`. Choose a folder;
the app recursively reads only `.md` files and lists them so you can remove
individual files before starting. The report filename defaults to the selected
folder name (the format extension is added automatically); you can edit it.
Set a token and worker count, then start or cancel a check. While it runs, the
page shows only the live number of repositories checked out of the total; it
does not display logs. File contents are sent to the local TypeScript server
for processing.

The browser app uses the same bounded concurrency, GitHub API handling, token
store, and report generators as the CLI. Existing saved tokens are used without
being sent to the browser; entered tokens can optionally be saved securely.
The page also shows the core API limit, remaining requests, and used requests
from the latest token check.
The app uses the browser's directory-upload picker and provides the generated
reports as downloads; browser upload permissions do not allow writing back into
the selected folder. The HTML report can be previewed in the page.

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

Strict TypeScript is split into focused modules without a UI framework:

- `src/classification.ts` — age buckets, health scores, and summary statistics.
- `src/extraction.ts` — Markdown discovery, GitHub URL parsing, deduplication.
- `src/github.ts` — fetch client, response classification, and interruptible
  rate-limit coordination.
- `src/processing.ts` — bounded concurrent workers, retries, and cancellation.
- `src/report-markdown.ts` / `src/report-html.ts` — report generation.
- `src/cli.ts` / `src/web-server.ts` / `src/web-page.ts` — CLI and browser app.
- `src/storage.ts` / `src/preferences.ts` / `src/tokens.ts` — safe local storage.
- `python/` — preserved Python GUI/CLI, dependencies, tests, and parity fixture.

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
  cooldowns, and **preserves every completed result**; the browser app shows
  **Cancelled** and the report is marked incomplete.

## Build

### Native binary

`scriptc` is installed as a development dependency. Build a host-platform
executable with:

```bash
bun run build:native
./dist/repo-freshness-checker --version
./dist/repo-freshness-checker README.md -o report.html -f html
```

The native executable no longer requires a separate ICU data file; locale-independent
formatting is used instead. `dist/main.ll` is intermediate LLVM IR and is not
needed at runtime (use `--no-keep-llvm` to omit it). For smaller executables,
add `--strip` to the build command.

On Linux, install it for your user so it is available as a command:

```bash
install -Dm755 dist/repo-freshness-checker \
  "$HOME/.local/bin/repo-freshness-checker"
```

Keep `~/.local/bin` on your `PATH`. To install it for all users instead, put
the executable in `/usr/local/bin` with the same permissions (this requires
administrator access).

The build needs scriptc's supported native toolchain for your platform
(typically Clang on Linux/macOS and MSVC on Windows). For a fully static Linux
binary, use:

```bash
bun run build:native:static
```

### Manual GitHub release

From the repository's **Actions** tab, run [Release native binary](../.github/workflows/release-native.yml).
The workflow automatically creates a UTC release tag in `YYYY.MM.DD-N` format,
incrementing `N` after the highest existing tag for that date (for example,
`2026.12.08-1`). It tests and builds on `ubuntu-latest`, then publishes the
Linux x86_64 executable and its `SHA256SUMS` file. Bun dependencies and
scriptc's build cache are restored between runs.

Static linking requires the platform's static C libraries and may not support
host/user/group lookups.

### Linux with Zig

If Clang is unavailable, Zig can provide the C toolchain. Create an executable
`zig-cc` wrapper:

```sh
#!/bin/sh
if [ "$1" = "-target" ] && [ "$2" = "x86_64-unknown-linux-gnu" ]; then
  shift 2
  exec zig cc -target x86_64-linux-gnu "$@"
fi
exec zig cc "$@"
```

Then build with a versioned glibc target:

```bash
chmod +x zig-cc
SCRIPTC_LINKER="$PWD/zig-cc" SCRIPTC_TARGET=x86_64-linux-gnu.2.34 bun run build:native
```

The source configuration in `src/tsconfig.json` keeps the project strict while
disabling two checks that scriptc 0.5.1 cannot adopt through `extends`; the root
`tsconfig.json` remains the stricter editor/test configuration.

## Testing

```bash
bun test                # TypeScript unit, integration, and Python-parity tests
bun run typecheck       # strict TypeScript, including tests and benchmarks
bun run format          # format with Bun
bun run format:check    # verify formatting with Bun
bun run coverage        # TypeScript test coverage
bun run bench 10000     # deterministic extraction/classification/worker benchmark
bun run test:python     # original 84-test Python regression suite
```

The Python tests can also run without Bun:

```bash
python3 -m unittest discover -s python/tests -p 'test_*.py'
```

The TypeScript suite covers classification boundaries, extraction, API response
and rate-limit handling, bounded processing, cancellation, report safety, CLI
exit codes, storage permissions, browser app requests, and a frozen Python
reference fixture. Tests use fake clients and never contact GitHub.
To regenerate that fixture from the preserved Python implementation, run
`python3 python/scripts/capture_python_parity.py`.

## Limitations

- The browser app requires Bun and a local browser; use the CLI for pipes and
  headless jobs. Saving beside the inputs requires a browser with the File
  System Access API.
- The Python app is optional and maintained separately under `python/`.
- Native builds currently target the host platform; no cross-compiled release
  matrix is provided.
- GitHub's undocumented secondary-limit behaviour can only be approximated from
  response headers; the tool follows GitHub's documented handling rules.
