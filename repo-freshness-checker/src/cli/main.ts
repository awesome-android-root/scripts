import { DEFAULT_CONFIG_PATHS, MAX_RETRIES, VERSION } from "../constants.ts";
import { HELP, parseArgs, type CliArgs, type ParseResult } from "./args.ts";
import { errorMessage } from "../core/errors.ts";
import { expandInputPaths, extractRepos } from "../core/extraction.ts";
import { formatInteger } from "../core/format.ts";
import { makeGitHubClient, type GitHubClient } from "../core/github.ts";
import { processRepos } from "../core/processing.ts";
import { sleep } from "../core/time.ts";
import { writeReports, resolveOutputPaths } from "../reports/writer.ts";
import { loadToken, saveToken } from "../storage/tokens.ts";
import type { ConfigPaths, RateLimitInfo } from "../core/types.ts";

export interface CliDependencies {
  paths: ConfigPaths;
  clientFactory: (token: string) => GitHubClient;
  process: typeof processRepos;
  loadToken: (paths: ConfigPaths) => Promise<string>;
  saveToken: (token: string, paths: ConfigPaths) => Promise<void>;
  now: () => Date;
  log: (message: string) => void;
  error: (message: string) => void;
  installSignalHandler: (onInterrupt: () => void) => () => void;
  stdout: { isTTY: boolean; write: (value: string) => void };
}

export function defaultDependencies(): CliDependencies {
  return {
    paths: DEFAULT_CONFIG_PATHS,
    clientFactory: makeGitHubClient,
    process: processRepos,
    loadToken,
    saveToken,
    now: () => new Date(),
    log: (message: string) => console.log(message),
    error: (message: string) => console.error(message),
    installSignalHandler: defaultInstallSignalHandler,
    stdout: {
      isTTY: process.stdout.isTTY === true,
      write: (value: string) => {
        process.stdout.write(value);
      },
    },
  };
}

function etaLabel(seconds: number): string {
  if (seconds >= 3600) return `ETA ${(seconds / 3600).toFixed(0)}h`;
  if (seconds >= 60) return `ETA ${(seconds / 60).toFixed(0)}m`;
  return `ETA ${seconds.toFixed(0)}s`;
}

function defaultInstallSignalHandler(onInterrupt: () => void): () => void {
  const handler = (): void => onInterrupt();
  process.on("SIGINT", handler);
  return () => process.removeListener("SIGINT", handler);
}

async function runCheck(
  args: CliArgs,
  dependencies: CliDependencies,
  log: (message: string) => void,
  error: (message: string) => void,
): Promise<number> {
  const paths = dependencies.paths;
  const controller = new AbortController();
  const removeHandler = dependencies.installSignalHandler(() =>
    controller.abort(),
  );
  try {
    const explicit =
      args.token !== null && args.token.trim() !== ""
        ? args.token.trim()
        : null;
    const token =
      explicit !== null ? explicit : await dependencies.loadToken(paths);
    const client = dependencies.clientFactory(token);
    log("Checking token ...");
    const info = await client.checkToken(token, controller.signal);
    if (!info.ok && token) {
      error(`\nError: ${info.message}`);
      error(
        args.token
          ? `   Supplied via --token (length ${args.token.length}).`
          : "   Read from saved token or $GITHUB_TOKEN.",
      );
      error(
        "   Run without a token to check public repos unauthenticated (60 requests/hour).",
      );
      return 2;
    }
    if (args.saveToken && args.token) {
      await dependencies.saveToken(args.token, paths);
      log("Token saved to token store");
    }
    log(
      info.ok
        ? `${info.message}${info.limit ? `  ${formatInteger(info.limit)} requests/hour` : ""}`
        : `Warning: ${info.message}`,
    );
    const initialRate: RateLimitInfo = {
      limit: info.limit,
      remaining: info.remaining,
      resetTs: info.resetTs,
    };

    const { files, problems: pathProblems } = await expandInputPaths(
      args.inputs,
    );
    for (const problem of pathProblems) error(`Warning: ${problem}`);
    const { repos, problems: readProblems } = await extractRepos(files);
    for (const problem of readProblems) error(`Warning: ${problem}`);
    log(
      `Found ${repos.length} unique GitHub repos in ${files.length} input file(s)`,
    );
    if (!repos.length) return 0;
    log(`Using ${args.workers} concurrent workers`);

    const now = dependencies.now;
    const started = performance.now();
    let progressWidth = 0;
    const stdout = dependencies.stdout;
    const isTTY = stdout.isTTY;
    const clearProgress = (): void => {
      if (progressWidth && isTTY)
        stdout.write(`\r${" ".repeat(progressWidth)}\r`);
      progressWidth = 0;
    };
    const onProgress = (info: {
      cur: number;
      total: number;
      eta: number;
      rate: number;
    }): void => {
      const pct = info.total ? (info.cur / info.total) * 100 : 0;
      let label = `  ${info.cur}/${info.total} (${pct.toFixed(0)}%)`;
      if (info.eta > 0) label += `  ${etaLabel(info.eta)}`;
      if (isTTY) {
        clearProgress();
        stdout.write(label);
        progressWidth = label.length;
      } else if (
        Math.floor(pct / 10) !== Math.floor(((info.cur - 1) / info.total) * 10)
      )
        log(label);
    };
    const outcome = await (controller.signal.aborted
      ? { results: [], errors: [], cancelled: true, unprocessed: repos.length }
      : dependencies.process(repos, {
          maxWorkers: args.workers,
          signal: controller.signal,
          client,
          initialRate,
          maxRetries: MAX_RETRIES,
          sleep,
          now: () => now().getTime(),
          onProgress,
          onLog: (message: string) => {
            clearProgress();
            log(message);
          },
        }));
    clearProgress();

    const reportPaths = resolveOutputPaths(args.output, args.format);
    await writeReports(outcome.results, outcome.errors, reportPaths, {
      cancelled: outcome.cancelled,
      total: repos.length,
      now: now(),
    });
    for (const path of reportPaths) log(`Report saved -> ${path}`);
    log(
      `    Reachable: ${outcome.results.length}  |  Unreachable: ${outcome.errors.length}  |  Unprocessed: ${outcome.unprocessed}  |  Elapsed: ${((performance.now() - started) / 1000).toFixed(1)}s`,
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

export async function runCli(
  argv: readonly string[],
  dependencies: CliDependencies = defaultDependencies(),
): Promise<number> {
  const log = dependencies.log;
  const error = dependencies.error;
  const parsed: ParseResult = parseArgs(argv);
  if (!parsed.ok) {
    error(`Error: ${parsed.message}`);
    error("Run `rfc --help` for usage.");
    return 2;
  }
  if (parsed.value.action === "help") {
    log(HELP);
    return 0;
  }
  if (parsed.value.action === "version") {
    log(VERSION);
    return 0;
  }
  return runCheck(parsed.value.args, dependencies, log, error);
}

async function main(): Promise<void> {
  try {
    process.exitCode = await runCli(process.argv.slice(2));
  } catch (error) {
    console.error(`Error: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

const isEntryPoint = (): boolean => import.meta.main; // scriptc-allow SC6107 (import.meta is runtime module metadata)

if (isEntryPoint()) await main();
