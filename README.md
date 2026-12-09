# Android Root Scripts

A collection of utility scripts used to maintain and automate parts of the [Awesome Android Root](https://github.com/awesome-android-root) project.

## Scripts

### `repo-freshness-checker`

`rfc` - a small, fast, CLI-only GitHub repository freshness checker. Reads
Markdown files, verifies each repository referenced by a real `github.com` URL
via the GitHub API (fresh every run - nothing is cached between runs), and
writes Markdown and standalone HTML reports.
See [`repo-freshness-checker/README.md`](repo-freshness-checker/README.md) for
setup and usage.

### `repo_freshness_checker`

The original Python implementation, preserved under `repo_freshness_checker/`
for reference.

## Moved out

- `cleanup` is now maintained as a standalone npm CLI in [fynks/cf-pc](https://github.com/fynks/cf-pc). Install it with `npm i -g cf-pc`.

## Requirements

Individual scripts may have their own dependencies. See the README inside each script directory for setup and usage instructions.

## License

See the repository and individual script files for applicable licensing information.