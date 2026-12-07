import { DEFAULT_CONFIG_PATHS, DEFAULT_WORKERS, VERSION } from "./constants.ts";
import { expandInputPaths, extractRepos } from "./extraction.ts";
import { formatInteger } from "./format.ts";
import { resolveOutputPaths } from "./output-paths.ts";
import { processRepos, type ProcessOptions } from "./processing.ts";
import { generateHtmlReport } from "./report-html.ts";
import { generateMarkdownReport } from "./report-markdown.ts";
import { loadToken, saveToken } from "./tokens.ts";
import type { ConfigPaths, ErrorRecord, RepoRecord, ReportFormat } from "./types.ts";
import { NativeGitHubClient, type GitHubClient } from "./github.ts";

export interface CliArgs {
  inputs: string[];
  output: string;
  format: ReportFormat;
  token: string | null;
  saveToken: boolean;
  workers: number;
}
export class CliError extends Error {}
export type ParsedCli =
  | { action: "run"; args: CliArgs }
  | { action: "help" }
  | { action: "version" };

export const HELP = `Repo Freshness Checker v${VERSION}

Usage: repo-freshness-checker [options] <file-or-folder>...
       repo-freshness-checker --tui

Options:
  -o, --output <path>    Report base path (default: freshness_report)
  -f, --format <format>  md, html, or both (default: md)
  -t, --token <token>    GitHub personal access token
      --save-token       Validate and save the supplied token
  -w, --workers <count>  Concurrent API workers (default: ${DEFAULT_WORKERS})
      --tui, --gui       Open the terminal interface
  -h, --help             Show this help
      --version          Show the version
`;

const VALUE_OPTIONS: Record<string, "output" | "format" | "token" | "workers"> = {
  "-o": "output",
  "--output": "output",
  "-f": "format",
  "--format": "format",
  "-t": "token",
  "--token": "token",
  "-w": "workers",
  "--workers": "workers",
};
function workers(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new CliError("--workers must be at least 1");
  return parsed;
}
function format(value: string): ReportFormat {
  if (value !== "md" && value !== "html" && value !== "both")
    throw new CliError(`Invalid format: ${value}`);
  return value;
}

export function parseArgs(argv: readonly string[]): ParsedCli {
  const args: CliArgs = {
    inputs: [],
    output: "freshness_report",
    format: "md",
    token: null,
    saveToken: false,
    workers: DEFAULT_WORKERS,
  };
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
    if (value === "-h" || value === "--help") return { action: "help" };
    if (value === "--version") return { action: "version" };
    if (value === "--save-token") {
      args.saveToken = true;
      continue;
    }
    if (value === "--tui" || value === "--gui") continue;
    const equals = value.startsWith("--") ? value.indexOf("=") : -1;
    const name = equals > 0 ? value.slice(0, equals) : value;
    const option = VALUE_OPTIONS[name];
    if (!option) throw new CliError(`Unknown option: ${name}`);
    const next = equals > 0 ? value.slice(equals + 1) : argv[++index];
    if (next === undefined) throw new CliError(`${name} requires a value`);
    if (option === "output") args.output = next;
    else if (option === "format") args.format = format(next);
    else if (option === "token") args.token = next;
    else args.workers = workers(next);
  }
  if (!args.inputs.length) throw new CliError("At least one input file or folder is required");
  return { action: "run", args };
}

export interface CliDependencies {
  paths?: ConfigPaths;
  clientFactory?: (token: string) => GitHubClient;
  process?: typeof processRepos;
  loadToken?: (paths: ConfigPaths) => Promise<string>;
  saveToken?: (token: string, paths: ConfigPaths) => Promise<void>;
  writeReport?: (
    format: "md" | "html",
    results: readonly RepoRecord[],
    errors: readonly ErrorRecord[],
    path: string,
    cancelled: boolean,
    total: number,
    now: Date,
  ) => Promise<void>;
  now?: () => Date;
  log?: (message: string) => void;
  error?: (message: string) => void;
  isTTY?: boolean;
  installSignalHandler?: (onInterrupt: () => void) => () => void;
  stdout?: { isTTY?: boolean; write: (value: string) => void };
}

export async function runCli(
  argv: readonly string[],
  dependencies: CliDependencies = {},
): Promise<number> {
  const log = (message: string): void => (dependencies.log ?? console.log)(message);
  const error = (message: string): void => (dependencies.error ?? console.error)(message);
  const injectedStdout = dependencies.stdout;
  const stdout = injectedStdout ?? {
    isTTY: process.stdout.isTTY === true,
    write: (value: string): void => {
      process.stdout.write(value);
    },
  };
  const isTTY = dependencies.isTTY ?? stdout.isTTY === true;
  let parsed: ParsedCli;
  try {
    parsed = parseArgs(argv);
  } catch (cause) {
    if (!(cause instanceof CliError)) throw cause;
    error(`Error: ${cause.message}`);
    return 2;
  }
  if (parsed.action !== "run") {
    log(parsed.action === "help" ? HELP : VERSION);
    return 0;
  }
  const args = parsed.args;
  const paths = dependencies.paths ?? DEFAULT_CONFIG_PATHS;
  const controller = new AbortController();
  const removeHandler =
    dependencies.installSignalHandler?.(() => controller.abort()) ?? (() => undefined);
  try {
    const token = args.token?.trim() || (await (dependencies.loadToken ?? loadToken)(paths));
    const client = (dependencies.clientFactory ?? ((value) => new NativeGitHubClient(value)))(
      token,
    );
    log("Checking token ...");
    const info = await client.checkToken(token, controller.signal);
    if (!info.ok && token) {
      error(`\nError: ${info.message}`);
      error(
        args.token
          ? `   Supplied via --token (length ${args.token.length}).`
          : "   Read from saved token or $GITHUB_TOKEN.",
      );
      error("   Run without a token to check public repos unauthenticated (60 requests/hour).");
      return 2;
    }
    if (args.saveToken && args.token) {
      await (dependencies.saveToken ?? saveToken)(args.token, paths);
      log("Token saved to token store");
    }
    log(
      info.ok
        ? `${info.message}${info.limit ? `  ${formatInteger(info.limit)} requests/hour` : ""}`
        : `Warning: ${info.message}`,
    );
    const expanded = await expandInputPaths(args.inputs);
    const repos = await extractRepos(expanded);
    log(`Found ${repos.length} unique GitHub repos in ${expanded.length} input file(s)`);
    if (!repos.length) return 0;
    log(`Using ${args.workers} concurrent workers`);
    const now = dependencies.now ?? (() => new Date());
    const started = performance.now();
    let progressWidth = 0;
    const clearProgress = (): void => {
      if (progressWidth && isTTY) stdout.write(`\r${" ".repeat(progressWidth)}\r`);
      progressWidth = 0;
    };
    const onProgress: NonNullable<ProcessOptions["onProgress"]> = (cur, total, dynamic) => {
      const pct = total ? (cur / total) * 100 : 0;
      let label = `  ${cur}/${total} (${pct.toFixed(0)}%)`;
      if (dynamic.eta > 0)
        label +=
          dynamic.eta >= 3600
            ? `  ETA ${(dynamic.eta / 3600).toFixed(0)}h`
            : dynamic.eta >= 60
              ? `  ETA ${(dynamic.eta / 60).toFixed(0)}m`
              : `  ETA ${dynamic.eta.toFixed(0)}s`;
      if (isTTY) {
        clearProgress();
        stdout.write(label);
        progressWidth = label.length;
      } else if (Math.floor(pct / 10) !== Math.floor(((cur - 1) / total) * 10)) log(label);
    };
    const process = dependencies.process ?? processRepos;
    const outcome = await (controller.signal.aborted
      ? { results: [], errors: [], cancelled: true }
      : process(repos, {
          token,
          maxWorkers: args.workers,
          signal: controller.signal,
          client,
          now: () => now().getTime(),
          onProgress,
          onLog: (message) => {
            clearProgress();
            log(message);
          },
        }));
    clearProgress();
    const writeReport: NonNullable<CliDependencies["writeReport"]> =
      dependencies.writeReport ??
      (async (kind, results, errors, path, cancelled, total, reportNow) => {
        if (kind === "html")
          await generateHtmlReport(results, errors, path, { cancelled, total, now: reportNow });
        else
          await generateMarkdownReport(results, errors, path, { cancelled, total, now: reportNow });
      });
    for (const path of resolveOutputPaths(args.output, args.format)) {
      await writeReport(
        path.endsWith(".html") ? "html" : "md",
        outcome.results,
        outcome.errors,
        path,
        outcome.cancelled,
        repos.length,
        now(),
      );
      log(`Report saved -> ${path}`);
    }
    log(
      `    Reachable: ${outcome.results.length}  |  Unreachable: ${outcome.errors.length}  |  Elapsed: ${((performance.now() - started) / 1000).toFixed(1)}s`,
    );
    if (outcome.cancelled) {
      error("Interrupted - partial report written.");
      return 130;
    }
    return outcome.errors.length && !outcome.results.length ? 1 : 0;
  } finally {
    removeHandler();
  }
}
