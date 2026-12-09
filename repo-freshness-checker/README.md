# rfc - repo freshness checker

A small, fast, CLI-only tool that checks the GitHub repositories referenced in
Markdown files for their **last-push freshness** (`pushed_at`) and writes a
Markdown and/or standalone interactive HTML report with freshness buckets,
health score and star totals.

No server, no browser app, no runtime dependencies - one executable.

## Install (Linux)

Build from source (build-time deps only: Bun, clang, git - EndeavourOS/Arch
shown):

```bash
sudo pacman -S --needed bun clang git
git clone https://github.com/awesome-android-root/scripts
cd scripts/repo-freshness-checker
bun install
bun test            # verify
bun run build       # native release binary -> dist/rfc
```

**Global install (all users)** - puts `rfc` on the system path:

```bash
sudo install -Dm755 dist/rfc /usr/local/bin/rfc
rfc --version
```

**Per-user install** (no sudo):

```bash
install -Dm755 dist/rfc "$HOME/.local/bin/rfc"
fish_add_path ~/.local/bin    # fish; bash/zsh: export PATH="$HOME/.local/bin:$PATH"
```

CI (`.github/workflows/release-native.yml`) runs the tests and uploads the
same binary plus `SHA256SUMS` on every push - download the artifact, verify
with `sha256sum -c SHA256SUMS`, and install it with either command above.

The binary is x86_64 Linux/glibc and fully standalone - no Bun, Node or
Python needed at run time.

## Use

```bash
rfc /home/apps-and-modules/ --md
rfc /home/apps-and-modules/ --html
rfc /home/apps-and-modules/ --both
```

| Command             | Output                  |
| ------------------- | ----------------------- |
| `rfc /path/ --md`   | `freshness_report.md`   |
| `rfc /path/ --html` | `freshness_report.html` |
| `rfc /path/ --both` | both reports            |

Markdown is the default when no format flag is given. Inputs may mix any number
of files and directories; directories are scanned recursively for `.md` files
(hidden files and folders are skipped) and duplicate repositories are checked
once.

A repository is recognized only where a real `https://github.com/owner/repo`
URL appears (as a Markdown link target or written out in full); bare
`owner/repo` text without a URL is **not** resolved. Nothing is cached between
runs - for a weekly check every repository is re-checked live each time, which
is exactly what a freshness report should show.

```
rfc <file-or-dir>... [--md | --html | --both] [options]

-o, --output <path>    Report base path (default: freshness_report)
-w, --workers <count>  Concurrent API workers (default: 15, max 50)
-t, --token <token>    GitHub token (saved token, then $GITHUB_TOKEN)
    --save-token       Validate and save the supplied token
```

Exit codes: `0` ok, `1` every check failed, `2` usage/token error,
`130` interrupted with Ctrl-C (a partial report is still written).

## Token

Public repositories need **no scopes**. Unauthenticated requests are capped at
60/hour, so a token is worth having for anything beyond a handful of repos.

```bash
export GITHUB_TOKEN=<token>            # environment
rfc list.md --md -t <token>            # per-invocation
rfc list.md --md -t <token> --save-token   # validate and store
```

Tokens are stored at `~/.repo-freshness-checker/token` with `0600` permissions
via atomic rename, only after GitHub has confirmed them, and never logged.

## Freshness classification

| Status   | Last push age                |
| -------- | ---------------------------- |
| Active   | < 1 yr                       |
| Aging    | 1-3 yrs                      |
| Old      | 3-5 yrs                      |
| Stale    | 5+ yrs                       |
| Archived | archived on GitHub           |
| Unknown  | reachable but no `pushed_at` |

Health score = share of live repos (reachable, not archived/unknown) pushed
within the last year: Excellent >= 90%, Fair >= 70%, Poor >= 40%, Critical below.

## HTML report

Standalone, dependency-free, works from `file://`: sortable columns, live
search, status filter, copy-links button. All data is rendered via
`textContent` (never `innerHTML`) so hostile repository names cannot inject
markup; an incomplete run shows a cancellation banner with unprocessed counts.

## Development

```bash
bun run typecheck     # strict TypeScript
bun test              # 14 tests, all mocked - no network
bun run format:check
bun run coverage:native   # scriptc static-coverage report
bun run bench         # in-process benchmarks
bun run bench:builds  # build comparison (scriptc normal vs --strict, baselines)
```

The release build compiles with scriptc's `--strict` mode (zero `any`,
untyped code or Node islands). Two runtime-typed boundaries - `fetch()`
responses and `import.meta` - carry a `// scriptc-allow SC6107` comment with a
written reason; everything else is 100% statically compiled.

Layout: `src/core` (extraction, github, processing, classification),
`src/cli` (args + entry point), `src/reports` (markdown, html, atomic writer),
`src/storage` (atomic writes, tokens). One entry point, one processing engine,
zero runtime dependencies.

## Native builds

| Command                 | Approach                                            |
| ----------------------- | --------------------------------------------------- |
| `bun run start`         | Bun runtime (baseline)                              |
| `bun run build:bun-jit` | `bun build --compile` -> `dist/rfc-bun-jit`         |
| `bun run build:bun-aot` | `bun compile` (AOT; **not available in Bun 1.4.5**) |
| `bun run build:scriptc` | scriptc -> `dist/rfc-scriptc` (release: `dist/rfc`) |

Measured comparison (see `benchmarks/RESULTS.md` for the full table and
methodology): scriptc produces a **3.2 MiB** binary with **1.6 ms** startup and
**10 MiB** RSS versus 104 MiB / 14 ms / 29 MiB for the Bun JIT executable, so
`dist/rfc` is the scriptc build. scriptc needs a C toolchain (`clang`; a
`SCRIPTC_LINKER` override is supported) and compiles 100% of this program
statically with zero compatibility warnings.

Release CI (`.github/workflows/release-native.yml`) runs tests before building
and publishes `rfc-linux-x86_64` with `SHA256SUMS`.
