import {
  DEFAULT_OUTPUT,
  DEFAULT_WORKERS,
  MAX_WORKERS,
  MIN_WORKERS,
  VERSION,
} from "../constants.ts";
import type { ReportFormat } from "../core/types.ts";

export interface CliArgs {
  inputs: string[];
  output: string;
  format: ReportFormat;
  token: string | null;
  saveToken: boolean;
  workers: number;
}

export type ParsedCli =
  { action: "run"; args: CliArgs } | { action: "help" } | { action: "version" };

export type ParseResult =
  { ok: true; value: ParsedCli } | { ok: false; message: string };

export const HELP = `rfc v${VERSION} - GitHub repository freshness checker

Usage:
  rfc <file-or-dir>... [--md | --html | --both] [options]
  rfc --help | --version

Format (default: --md):
  --md                   Write <output>.md
  --html                 Write <output>.html
  --both                 Write both reports

Options:
  -o, --output <path>    Report base path (default: ${DEFAULT_OUTPUT})
  -w, --workers <count>  Concurrent API workers (default: ${DEFAULT_WORKERS}, max ${MAX_WORKERS})
  -t, --token <token>    GitHub token (falls back to a saved token, then
                         $GITHUB_TOKEN)
      --save-token       Validate and save the supplied token
  -h, --help             Show this help
      --version          Show the version

Inputs may mix Markdown files and directories; directories are scanned
recursively for .md files. Duplicate repositories are checked once. A repo is
recognized only where a real https://github.com/owner/repo URL appears (in a
link or written out); bare owner/repo text is not resolved. Every run checks
every repository against the live API - nothing is cached between runs.

Exit codes: 0 ok | 1 all checks failed | 2 usage or token error |
            130 interrupted (partial report written)

Examples:
  rfc /home/apps-and-modules/ --md
  rfc /home/apps-and-modules/ --html
  rfc /home/apps-and-modules/ --both
  rfc /home/apps-and-modules/ --md --output report
  rfc /home/apps-and-modules/ --both --workers 15
`;

const VALUE_OPTIONS: Record<string, "output" | "token" | "workers"> = {
  "-o": "output",
  "--output": "output",
  "-t": "token",
  "--token": "token",
  "-w": "workers",
  "--workers": "workers",
};

const FORMAT_FLAGS: Record<string, ReportFormat> = {
  "--md": "md",
  "--html": "html",
  "--both": "both",
};

function workers(value: string): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) &&
    parsed >= MIN_WORKERS &&
    parsed <= MAX_WORKERS
    ? parsed
    : null;
}

export function parseArgs(argv: readonly string[]): ParseResult {
  const args: CliArgs = {
    inputs: [],
    output: DEFAULT_OUTPUT,
    format: "md",
    token: null,
    saveToken: false,
    workers: DEFAULT_WORKERS,
  };
  let formatSeen: ReportFormat | null = null;
  let positionalOnly = false;
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === undefined) continue;
    if (positionalOnly || !value.startsWith("-") || value === "-") {
      args.inputs.push(value);
      continue;
    }
    if (value === "--") {
      positionalOnly = true;
      continue;
    }
    if (value === "-h" || value === "--help")
      return { ok: true, value: { action: "help" } };
    if (value === "--version")
      return { ok: true, value: { action: "version" } };
    if (value === "--save-token") {
      args.saveToken = true;
      continue;
    }
    const format = FORMAT_FLAGS[value];
    if (format) {
      if (formatSeen !== null && formatSeen !== format)
        return { ok: false, message: "Use only one of --md, --html, --both" };
      formatSeen = format;
      args.format = format;
      continue;
    }
    const equals = value.startsWith("--") ? value.indexOf("=") : -1;
    const name = equals > 0 ? value.slice(0, equals) : value;
    const option = VALUE_OPTIONS[name];
    if (!option) return { ok: false, message: `Unknown option: ${name}` };
    const next = equals > 0 ? value.slice(equals + 1) : argv[++index];
    if (next === undefined)
      return { ok: false, message: `${name} requires a value` };
    if (option === "output") args.output = next;
    else if (option === "token") args.token = next;
    else {
      const count = workers(next);
      if (count === null)
        return {
          ok: false,
          message: `--workers must be between ${MIN_WORKERS} and ${MAX_WORKERS}`,
        };
      args.workers = count;
    }
  }
  if (args.inputs.length === 0)
    return {
      ok: false,
      message: "At least one input file or folder is required",
    };
  return { ok: true, value: { action: "run", args } };
}

export { VERSION };
