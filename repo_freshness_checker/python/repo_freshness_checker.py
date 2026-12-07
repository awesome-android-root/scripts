#!/usr/bin/env python3
"""Repo Freshness Checker - entry point.

Launches the graphical interface by default, or the command-line workflow when
arguments are supplied. The original launch commands remain valid:

  GUI mode : python python/repo_freshness_checker.py
  CLI mode : python python/repo_freshness_checker.py README.md -o report.md -t ghp_xxx
"""

import sys

from cli import run_cli
from gui import run_gui


def main() -> int:
    # No args, or an explicit ``--gui`` flag -> graphical interface.
    # Any other argument (e.g. an input path) -> command line.
    if len(sys.argv) > 1 and not sys.argv[1].startswith("--gui"):
        return run_cli(sys.argv[1:])
    run_gui()
    return 0


if __name__ == "__main__":
    sys.exit(main())
