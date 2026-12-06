"""Shared constants for the Repo Freshness Checker.

Keeping configuration values in one small module avoids duplicated magic
numbers across the API, processing, reporting and GUI layers.
"""

from pathlib import Path

VERSION = "2.5.0"

CONFIG_DIR = Path.home() / ".repo-freshness-checker"
TOKEN_FILE = CONFIG_DIR / "token"
GUI_CONFIG_FILE = CONFIG_DIR / "gui_config.json"

API_BASE = "https://api.github.com"

# Concurrent API requests. 15 is the historical default and remains a good
# balance for GitHub's per-IP/per-token limits; benchmarks did not justify a
# change.
DEFAULT_WORKERS = 15

# Per-request network timeout (seconds). Used for both connect and read.
REQUEST_TIMEOUT = 15

# Bounded retry budget for transient failures (network errors, 5xx) and
# rate-limit responses. A clear maximum prevents infinite retry loops.
MAX_RETRIES = 3

# Secondary rate limits: GitHub asks clients to wait at least one minute.
SECONDARY_MIN_WAIT = 60
