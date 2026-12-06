import os
import sys
import unittest
from datetime import datetime, timezone, timedelta
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from classify import summarize  # noqa: E402
from outputs import resolve_output_paths  # noqa: E402
from report_html import generate_html_report  # noqa: E402
from report_md import generate_report  # noqa: E402

NOW = datetime(2024, 6, 1, tzinfo=timezone.utc)


def _res(name, days=None, archived=False, stars=0):
    return {"name": name,
            "date": (NOW - timedelta(days=days)) if days is not None else None,
            "url": f"https://github.com/{name}",
            "archived": archived, "stars": stars}


def _err(name, error):
    return {"name": name, "url": f"https://github.com/{name}", "error": error}


class TestReports(unittest.TestCase):
    def setUp(self):
        import tempfile
        self._dir = Path(tempfile.mkdtemp())

    def _out(self, name):
        return self._dir / name

    def test_resolve_output_paths_md(self):
        self.assertEqual(resolve_output_paths("report.md", "md"), ["report.md"])
        self.assertEqual(resolve_output_paths("report.html", "md"), ["report.md"])

    def test_resolve_output_paths_html(self):
        self.assertEqual(resolve_output_paths("report.md", "html"),
                         ["report.html"])
        self.assertEqual(resolve_output_paths("report.html", "html"),
                         ["report.html"])

    def test_resolve_output_paths_both(self):
        self.assertEqual(resolve_output_paths("report.md", "both"),
                         ["report.md", "report.html"])
        self.assertEqual(resolve_output_paths("report.html", "both"),
                         ["report.md", "report.html"])

    def test_markdown_generation(self):
        results = [_res("o/active", days=10, stars=3),
                   _res("o/stale", days=2000, stars=1),
                   _res("o/arch", days=5, archived=True, stars=2),
                   _res("o/unknown", days=None, stars=0)]
        errors = [_err("o/dead", "Not found (deleted / private)")]
        out = self._out("report.md")
        generate_report(results, errors, str(out))
        text = out.read_text()
        for token in ("Active", "Stale", "Archived", "Unknown", "Unreachable",
                     "Last push"):
            self.assertIn(token, text)

    def test_markdown_missing_date_rendered_as_unknown(self):
        out = self._out("report.md")
        generate_report([_res("o/unknown", days=None)], [], str(out))
        self.assertIn("n/a", out.read_text())

    def test_markdown_cancelled_marks_incomplete(self):
        out = self._out("report.md")
        generate_report([_res("o/active", days=10)], [], str(out),
                        cancelled=True, total=5)
        self.assertIn("Incomplete report", out.read_text())

    def test_html_generation(self):
        results = [_res("o/active", days=10, stars=3),
                   _res("o/stale", days=2000, stars=1),
                   _res("o/arch", days=5, archived=True, stars=2),
                   _res("o/unknown", days=None, stars=0)]
        errors = [_err("o/dead", "Not found (deleted / private)")]
        out = self._out("report.html")
        generate_html_report(results, errors, str(out))
        html = out.read_text()
        for token in ("Last push", "Unknown", "Unreachable"):
            self.assertIn(token, html)

    def test_html_renders_safely_with_malicious_name(self):
        out = self._out("report.html")
        generate_html_report([_res("<img src=x onerror=alert(1)>", days=10)],
                             [], str(out))
        html = out.read_text()
        self.assertNotIn("innerHTML", html)
        self.assertIn("textContent", html)
        self.assertNotIn("<img", html)

    def test_html_escapes_unreachable_error(self):
        out = self._out("report.html")
        generate_html_report([], [_err("o/<b>bad</b>",
                                      "<script>alert(1)</script>")], str(out))
        html = out.read_text()
        self.assertNotIn("<script>alert", html)

    def test_html_is_self_contained(self):
        out = self._out("report.html")
        generate_html_report([_res("o/active", days=1)], [], str(out))
        html = out.read_text()
        # Only GitHub repo links are allowed external URLs.
        self.assertNotIn('src="http', html)
        self.assertNotIn('href="http', html.replace("https://github.com", ""))

    def test_html_contains_rows_json(self):
        out = self._out("report.html")
        generate_html_report([_res("o/active", days=10),
                              _res("o/stale", days=2000)], [], str(out))
        self.assertIn("window.__ROWS__", out.read_text())

    def test_summarize_matches_reports(self):
        results = [_res("o/active", days=10, stars=3),
                   _res("o/stale", days=2000, stars=1)]
        s = summarize(results, [], NOW)
        self.assertEqual(s["total_ok"], 2)
        self.assertEqual(s["stars"], 4)


if __name__ == "__main__":
    unittest.main()
