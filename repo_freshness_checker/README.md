# Repo Freshness Checker

Checks GitHub repositories referenced in Markdown files or folders and produces a Markdown or HTML freshness report.

> [!IMPORTANT]
> This is an old implementation. A new implementation is available at [repo-freshness-checker](https://github.com/awesome-android-root/repo-freshness-checker)

## Run

Requires Python 3.10+.

```bash
python -m pip install -r repo_freshness_checker/requirements.txt
python repo_freshness_checker/repo_freshness_checker.py
```

The GUI launches when no arguments are supplied. `python3-tk` is required for the GUI.

## CLI

```bash
python repo_freshness_checker/repo_freshness_checker.py README.md \
  -o freshness_report \
  -f both \
  -w 15
```

Input may be Markdown files or folders. Folders scan their Markdown files recursively.

Options:

- `-o`, `--output`: output base name (default: `freshness_report`)
- `-f`, `--format`: `md`, `html`, or `both`
- `-t`, `--token`: GitHub personal access token
- `--save-token`: save the supplied token locally
- `-w`, `--workers`: concurrent API requests (default: `15`)

Set `GITHUB_TOKEN` or pass `-t` to increase the GitHub API limit. Without a token, the tool uses the unauthenticated limit.

Run `python repo_freshness_checker/repo_freshness_checker.py --help` for the full CLI reference.
