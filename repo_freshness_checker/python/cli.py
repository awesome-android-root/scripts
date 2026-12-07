"""Command-line interface.

Preserves the existing invocation patterns while fixing the output-format bug
(``-f html`` previously still emitted Markdown) and adding clean interruption
behaviour.
"""

from __future__ import annotations

import argparse
import signal
import sys
import threading
import time

from constants import DEFAULT_WORKERS
from extraction import expand_input_paths, extract_repos
from outputs import resolve_output_paths
from processing import process_repos
from report_html import generate_html_report
from report_md import generate_report
from tokens import check_token, load_token, save_token


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="Check GitHub repo freshness and generate a report.")
    ap.add_argument("input_file", nargs="+",
                    help="One or more files or folders containing GitHub URLs")
    ap.add_argument("-o", "--output", default="freshness_report",
                    help="Output base path (default: freshness_report)")
    ap.add_argument("-f", "--format", choices=["md", "html", "both"],
                    default="md",
                    help="Output format(s): md (default), html, or both")
    ap.add_argument("-t", "--token", default=None,
                    help="GitHub Personal Access Token")
    ap.add_argument("--save-token", action="store_true",
                    help="Save the supplied token for future runs")
    ap.add_argument("-w", "--workers", type=int, default=DEFAULT_WORKERS,
                    help=f"Concurrent API workers (default: {DEFAULT_WORKERS})")
    return ap


def run_cli(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if args.workers < 1:
        print("✗  --workers must be at least 1", file=sys.stderr)
        return 2

    token = args.token or load_token()

    # ── token preflight ──────────────────────────────────────────
    print("🔑  Checking token …")
    info = check_token(token)
    if not info["ok"] and token:
        print(f"\n✗  {info['message']}", file=sys.stderr)
        if args.token:
            print(f"   Supplied via --token (length {len(args.token)}).",
                  file=sys.stderr)
        else:
            print("   Read from saved token or $GITHUB_TOKEN.", file=sys.stderr)
        print("   Run without a token to check public repos unauthenticated "
              "(60 requests/hour).", file=sys.stderr)
        return 2
    if args.save_token and args.token:
        save_token(args.token)
        print("✓  Token saved to token store")
    if info["ok"]:
        print(f"✓  {info['message']}"
              + (f"  ·  {info['limit']:,} requests/hour"
                 if info["limit"] else ""))
    else:
        print(f"⚠  {info['message']}")

    expanded = expand_input_paths(args.input_file)
    repos = extract_repos(expanded)
    print(f"🔍  Found {len(repos)} unique GitHub repos in "
          f"{len(expanded)} input file(s)")
    if not repos:
        return 0

    print(f"⚙  Using {args.workers} concurrent workers")
    start = time.monotonic()

    # Progress owns the current terminal line; log lines wipe it first.
    class _Progress:
        width = 0
        bucket = -1

        def __call__(self, cur, total, dyn_info=None):
            pct = cur / total * 100 if total else 0
            label = f"  {cur}/{total} ({pct:.0f}%)"
            if dyn_info and dyn_info.get("eta", 0) > 0:
                eta = dyn_info["eta"]
                label += (f"  ETA {eta/3600:.0f}h" if eta >= 3600
                          else f"  ETA {eta/60:.0f}m" if eta >= 60
                          else f"  ETA {eta:.0f}s")
            if sys.stdout.isatty():
                self.clear()
                sys.stdout.write(label)
                sys.stdout.flush()
                self.width = len(label)
            else:
                step = int(pct // 10)
                if step != self.bucket:
                    self.bucket = step
                    print(label)

        def clear(self):
            if self.width:
                sys.stdout.write("\r" + " " * self.width + "\r")
                sys.stdout.flush()
                self.width = 0

    progress = _Progress()

    def _cli_log(msg: str):
        progress.clear()
        print(msg)

    cancel = threading.Event()
    # SIGINT sets the cancel event; the worker loop drains in-flight requests.
    try:
        signal.signal(signal.SIGINT, lambda *_: cancel.set())
    except (ValueError, OSError):
        pass  # not in main thread - leave default behaviour

    try:
        results, errors, cancelled = process_repos(
            repos, token,
            progress_cb=progress,
            log_cb=_cli_log,
            cancel=cancel,
            max_workers=args.workers,
        )
    except KeyboardInterrupt:
        cancel.set()
        results, errors, cancelled = [], [], True

    elapsed = time.monotonic() - start
    progress.clear()

    total = len(repos)
    paths = resolve_output_paths(args.output, args.format)
    for p in paths:
        if p.endswith(".html"):
            generate_html_report(results, errors, p, cancelled, total)
        else:
            generate_report(results, errors, p, cancelled, total)
        print(f"📝  Report saved → {p}")

    print(f"    ✅ {len(results)} reachable  |  "
          f"❌ {len(errors)} unreachable  |  ⏱ {elapsed:.1f}s")

    if cancelled:
        print("⛔  Interrupted - partial report written.", file=sys.stderr)
        return 130
    if errors and not results:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(run_cli())
