import os
import sys
import tempfile
import unittest
from datetime import datetime, timezone, timedelta
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import cli  # noqa: E402
from cli import run_cli  # noqa: E402

NOW = datetime(2024, 6, 1, tzinfo=timezone.utc)


def _sample_results():
    return [{"name": "o/active", "date": NOW - timedelta(days=10),
             "url": "https://github.com/o/active", "archived": False,
             "stars": 3}]


def _sample_errors():
    return [{"name": "o/dead", "url": "https://github.com/o/dead",
             "error": "Not found (deleted / private)"}]


class TestCli(unittest.TestCase):
    def _input_file(self, text="https://github.com/o/active"):
        p = Path(tempfile.mktemp(suffix=".md"))
        p.write_text(text, encoding="utf-8")
        return str(p)

    def _unauth(self):
        return {"ok": False, "level": "warn", "login": None, "limit": 60,
                "remaining": None, "message": "No token"}

    def test_worker_validation_rejects_zero(self):
        self.assertEqual(run_cli(["-w", "0", self._input_file()]), 2)

    def test_format_html_only(self):
        out = Path(tempfile.mkdtemp()) / "report.html"
        with mock.patch("cli.check_token", return_value=self._unauth()), \
             mock.patch("cli.load_token", return_value=""), \
             mock.patch("cli.process_repos",
                        return_value=(_sample_results(), [], False)), \
             mock.patch("cli.save_token"):
            rc = run_cli([self._input_file(), "-o", str(out), "-f", "html"])
        self.assertEqual(rc, 0)
        self.assertTrue(out.exists())
        self.assertFalse((out.parent / "report.md").exists())

    def test_format_both(self):
        out = Path(tempfile.mkdtemp()) / "report.md"
        with mock.patch("cli.check_token", return_value=self._unauth()), \
             mock.patch("cli.load_token", return_value=""), \
             mock.patch("cli.process_repos",
                        return_value=(_sample_results(), _sample_errors(), False)), \
             mock.patch("cli.save_token"):
            rc = run_cli([self._input_file(), "-o", str(out), "-f", "both"])
        self.assertEqual(rc, 0)
        self.assertTrue(out.exists())
        self.assertTrue((out.parent / "report.html").exists())

    def test_format_md_only(self):
        out = Path(tempfile.mkdtemp()) / "report.md"
        with mock.patch("cli.check_token", return_value=self._unauth()), \
             mock.patch("cli.load_token", return_value=""), \
             mock.patch("cli.process_repos",
                        return_value=(_sample_results(), [], False)), \
             mock.patch("cli.save_token"):
            rc = run_cli([self._input_file(), "-o", str(out), "-f", "md"])
        self.assertEqual(rc, 0)
        self.assertTrue(out.exists())
        self.assertFalse((out.parent / "report.html").exists())

    def test_rejected_token_exits_2(self):
        with mock.patch("cli.check_token",
                        return_value={"ok": False, "level": "error",
                                      "login": None, "limit": None,
                                      "remaining": None,
                                      "message": "Token rejected"}), \
             mock.patch("cli.load_token", return_value=""), \
             mock.patch("cli.save_token"):
            rc = run_cli([self._input_file(), "-t", "ghp_bad"])
        self.assertEqual(rc, 2)

    def test_all_fail_exits_1(self):
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory) / "report.md"
            with mock.patch("cli.check_token", return_value=self._unauth()), \
                 mock.patch("cli.load_token", return_value=""), \
                 mock.patch("cli.process_repos",
                            return_value=([], _sample_errors(), False)), \
                 mock.patch("cli.save_token"):
                rc = run_cli([self._input_file(), "-o", str(report)])
            self.assertTrue(report.exists())
        self.assertEqual(rc, 1)

    def test_interrupted_exits_130(self):
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory) / "report.md"
            with mock.patch("cli.check_token", return_value=self._unauth()), \
                 mock.patch("cli.load_token", return_value=""), \
                 mock.patch("cli.process_repos",
                            return_value=([], [], True)), \
                 mock.patch("cli.save_token"):
                rc = run_cli([self._input_file(), "-o", str(report)])
            self.assertTrue(report.exists())
            self.assertIn("Incomplete report", report.read_text(encoding="utf-8"))
        self.assertEqual(rc, 130)

    def test_no_repos_exits_0(self):
        with tempfile.TemporaryDirectory() as directory:
            empty = Path(directory) / "empty.md"
            report = Path(directory) / "report.md"
            empty.write_text("nothing here", encoding="utf-8")
            with mock.patch("cli.check_token", return_value=self._unauth()), \
                 mock.patch("cli.load_token", return_value=""), \
                 mock.patch("cli.process_repos", return_value=([], [], False)), \
                 mock.patch("cli.save_token"):
                rc = run_cli([str(empty), "-o", str(report)])
            self.assertFalse(report.exists())
        self.assertEqual(rc, 0)


if __name__ == "__main__":
    unittest.main()
