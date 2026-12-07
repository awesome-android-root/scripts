import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from extraction import extract_repos, find_markdown_files, expand_input_paths  # noqa: E402


class TestExtraction(unittest.TestCase):
    def _write(self, text: str) -> Path:
        p = Path(tempfile.mkdtemp()) / "doc.md"
        p.write_text(text, encoding="utf-8")
        return p

    def test_extract_normal_url(self):
        p = self._write("See https://github.com/torvalds/linux for details.")
        self.assertEqual(extract_repos(p), [("torvalds", "linux")])

    def test_extract_extra_path_segments(self):
        p = self._write("\n".join([
            "https://github.com/owner/repo/tree/main",
            "https://github.com/owner/repo/issues/123",
            "https://github.com/owner/repo/pull/456",
            "https://github.com/owner/repo/releases",
            "https://github.com/owner/repo/blob/master/README.md",
        ]))
        self.assertEqual(extract_repos(p), [("owner", "repo")])

    def test_extract_git_suffix(self):
        p = self._write("https://github.com/foo/bar.git")
        self.assertEqual(extract_repos(p), [("foo", "bar")])

    def test_dedup_case_insensitive(self):
        p = self._write("\n".join([
            "https://github.com/Owner/Repo",
            "https://github.com/owner/repo",
        ]))
        repos = extract_repos(p)
        self.assertEqual(len(repos), 1)
        self.assertEqual(repos[0], ("Owner", "Repo"))

    def test_ignore_top_level_routes(self):
        p = self._write("\n".join([
            "https://github.com/settings",
            "https://github.com/marketplace",
            "https://github.com/sponsors/someuser",
            "https://github.com/explore",
        ]))
        self.assertEqual(extract_repos(p), [])

    def test_keep_repo_named_like_route(self):
        p = self._write("https://github.com/someuser/issues")
        self.assertEqual(extract_repos(p), [("someuser", "issues")])

    def test_invalid_input_path_skipped(self):
        repos = extract_repos([Path(tempfile.mktemp())])
        self.assertEqual(repos, [])

    def test_recursive_discovery(self):
        root = Path(tempfile.mkdtemp())
        (root / "a.md").write_text("https://github.com/x/y", encoding="utf-8")
        sub = root / "sub"
        sub.mkdir()
        (sub / "b.md").write_text("https://github.com/x/z", encoding="utf-8")
        self.assertEqual(len(find_markdown_files(root)), 2)

    def test_hidden_directories_ignored(self):
        root = Path(tempfile.mkdtemp())
        (root / "a.md").write_text("https://github.com/x/y", encoding="utf-8")
        hidden = root / ".hidden"
        hidden.mkdir()
        (hidden / "b.md").write_text("https://github.com/x/z", encoding="utf-8")
        self.assertEqual(len(find_markdown_files(root)), 1)

    def test_expand_input_paths(self):
        root = Path(tempfile.mkdtemp())
        (root / "a.md").write_text("https://github.com/x/y", encoding="utf-8")
        other = Path(tempfile.mkdtemp())
        file_p = other / "single.md"
        file_p.write_text("https://github.com/x/w", encoding="utf-8")
        expanded = expand_input_paths([str(root), str(file_p)])
        self.assertEqual(len(expanded), 2)
        self.assertIn(str(file_p), expanded)


if __name__ == "__main__":
    unittest.main()
