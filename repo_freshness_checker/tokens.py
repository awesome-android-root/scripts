"""Token storage, loading and GitHub-backed verification.

Tokens are validated against the GitHub API before any checking starts so an
invalid token surfaces immediately instead of failing once per repository.
"""

from __future__ import annotations

import os
import threading

import requests

from constants import API_BASE, CONFIG_DIR, TOKEN_FILE, VERSION

# A single request can verify a token; reuse one session for the call.
_session_lock = threading.Lock()


def save_token(token: str) -> None:
    """Write *token* to disk with restrictive permissions (0o600).

    The umask is lowered first so the file is created with safe permissions
    from the start, avoiding a TOCTOU window.
    """
    token = (token or "").strip()
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    old_umask = os.umask(0o177)
    try:
        TOKEN_FILE.write_text(token, encoding="utf-8")
    finally:
        os.umask(old_umask)
    if os.name != "nt":
        os.chmod(TOKEN_FILE, 0o600)


def load_token() -> str:
    """Return a saved token, falling back to $GITHUB_TOKEN (never None)."""
    if TOKEN_FILE.exists():
        try:
            t = TOKEN_FILE.read_text(encoding="utf-8").strip()
        except OSError:
            t = ""
        if t:
            return t
    return os.environ.get("GITHUB_TOKEN", "")


def clear_saved_token() -> None:
    if TOKEN_FILE.exists():
        try:
            TOKEN_FILE.unlink()
        except OSError:
            pass


def _build_session(token: str) -> requests.Session:
    s = requests.Session()
    s.headers.update({
        "Accept": "application/vnd.github.v3+json",
        "User-Agent": f"RepoFreshnessChecker/{VERSION}",
    })
    if token:
        # Modern GitHub format for personal access tokens.
        s.headers["Authorization"] = f"Bearer {token}"
    return s


def check_token(token: str, timeout: int = 10) -> dict:
    """Validate a token against GitHub (GET /user).

    Returns a dict with keys: ok, level, message, login, limit, remaining.
    *level* is one of "ok" | "warn" | "error". An empty token is not an error:
    the tool runs unauthenticated at 60 requests/hour.
    """
    token = (token or "").strip()
    if not token:
        return {"ok": False, "level": "warn", "login": None,
                "limit": 60, "remaining": None,
                "message": "No token - unauthenticated (60 requests/hour)"}

    session = _build_session(token)
    try:
        r = session.get(f"{API_BASE}/user", timeout=timeout)
    except requests.exceptions.Timeout:
        return {"ok": False, "level": "error", "login": None,
                "limit": None, "remaining": None,
                "message": "Timed out talking to api.github.com"}
    except requests.exceptions.RequestException as exc:
        return {"ok": False, "level": "error", "login": None,
                "limit": None, "remaining": None,
                "message": f"Cannot reach GitHub: {exc}"}
    finally:
        session.close()

    def _int(header: str) -> int | None:
        try:
            return int(r.headers[header])
        except (KeyError, ValueError, TypeError):
            return None

    limit = _int("X-RateLimit-Limit")
    remaining = _int("X-RateLimit-Remaining")

    info: dict = {"ok": False, "level": "error", "login": None,
                  "limit": limit, "remaining": remaining, "message": ""}

    if r.status_code == 200:
        try:
            login = r.json().get("login") or "?"
        except (ValueError, AttributeError):
            login = "?"
        info.update(ok=True, level="ok", login=login,
                    message=f"Valid - authenticated as {login}")
    elif r.status_code == 401:
        info["message"] = ("Token rejected by GitHub - invalid, expired "
                           "or revoked")
    elif r.status_code == 403:
        if remaining == 0:
            info["level"] = "warn"
            info["message"] = ("Token may be valid, but its rate limit is "
                               "exhausted")
        else:
            info["message"] = ("Forbidden. For an org/SSO token, authorise "
                               "it at https://github.com/settings/tokens")
    else:
        info["message"] = f"GitHub returned HTTP {r.status_code}"

    return info


def verify_saved_config_dir() -> bool:
    """Return True if the config directory is usable for reading/writing."""
    try:
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        return CONFIG_DIR.is_dir()
    except OSError:
        return False
