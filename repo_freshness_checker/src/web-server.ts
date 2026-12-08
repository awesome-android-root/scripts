import { spawn } from "node:child_process";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { DEFAULT_CONFIG_PATHS, MAX_WORKERS, MIN_WORKERS } from "./constants.ts";
import { parseRepos } from "./extraction.ts";
import { loadGuiConfig, saveGuiConfig } from "./preferences.ts";
import { processRepos } from "./processing.ts";
import { renderReports, type RenderedReport } from "./report-writer.ts";
import { loadToken, saveToken } from "./tokens.ts";
import { NativeGitHubClient, type GitHubClient } from "./github.ts";
import type {
  ConfigPaths,
  ErrorRecord,
  GuiConfig,
  RepoPair,
  RepoRecord,
  ReportFormat,
  TokenInfo,
} from "./types.ts";
import { WEB_PAGE } from "./web-page.ts";

const MAX_BODY_BYTES = 64 * 1024 * 1024;
const MAX_INPUT_FILES = 2_000;
const HOSTS = new Set(["127.0.0.1", "localhost"]);

interface WebInputFile {
  name: string;
  content: string;
}
interface RunRequest {
  input: WebInputFile[];
  token: string;
  saveToken: boolean;
  filename: string;
  workers: number;
  format: ReportFormat;
}
type RunState =
  | { kind: "idle" }
  | {
      kind: "running";
      controller: AbortController;
      status: string;
      current: number;
      total: number;
    }
  | {
      kind: "done";
      status: string;
      current: number;
      total: number;
      results: RepoRecord[];
      errors: ErrorRecord[];
      reports: (RenderedReport & { name: string })[];
    };
interface WebState {
  run: RunState;
  identity: WebIdentity;
  quota: ApiQuota | null;
  config: GuiConfig;
}
type WebIdentity =
  | { kind: "checking" }
  | { kind: "signed-in"; username: string }
  | { kind: "signed-out" }
  | { kind: "unverified"; message: string };
interface ApiQuota {
  limit: number | null;
  remaining: number | null;
}
interface WebStateResponse {
  running: boolean;
  hasRun: boolean;
  status: string;
  current: number;
  total: number;
  reportNames: string[];
  hasHtmlReport: boolean;
  identity: WebIdentity;
  quota: ApiQuota | null;
  config: GuiConfig;
  reachable: number;
  unreachable: number;
}
export interface WebDependencies {
  paths?: ConfigPaths;
  clientFactory?: (token: string) => GitHubClient;
  process?: typeof processRepos;
}
export interface WebApp {
  url: string;
  close: () => Promise<void>;
}
export interface WebServerOptions {
  port?: number;
  openBrowser?: boolean;
  dependencies?: WebDependencies;
}

function send(
  response: ServerResponse,
  status: number,
  body: string,
  type = "application/json",
): void {
  response.writeHead(status, {
    "Content-Type": `${type}; charset=utf-8`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(body);
}

function sendJson(
  response: ServerResponse,
  status: number,
  value: unknown,
): void {
  send(response, status, JSON.stringify(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validFormat(value: unknown): value is ReportFormat {
  return value === "md" || value === "html" || value === "both";
}

function tokenIdentity(info: TokenInfo, token: string): WebIdentity {
  if (info.ok) return { kind: "signed-in", username: info.login };
  return token
    ? { kind: "unverified", message: info.message.replaceAll(token, "***") }
    : { kind: "signed-out" };
}

function apiQuota(info: TokenInfo): ApiQuota {
  return { limit: info.limit, remaining: info.remaining };
}

function tokenIdentityError(error: unknown, token: string): WebIdentity {
  if (!token) return { kind: "signed-out" };
  const detail = error instanceof Error ? error.message : String(error);
  return {
    kind: "unverified",
    message: `Unable to verify saved token: ${detail.replaceAll(token, "***")}`,
  };
}

function parseRunRequest(value: unknown): RunRequest {
  if (!isRecord(value) || !Array.isArray(value.input) || !value.input.length)
    throw new Error("Choose at least one Markdown file.");
  if (value.input.length > MAX_INPUT_FILES)
    throw new Error(
      `Choose no more than ${String(MAX_INPUT_FILES)} Markdown files.`,
    );
  const input = value.input.map((entry, index): WebInputFile => {
    if (
      !isRecord(entry) ||
      typeof entry.name !== "string" ||
      !entry.name.toLowerCase().endsWith(".md") ||
      typeof entry.content !== "string"
    )
      throw new Error(`Input ${index + 1} must be a readable Markdown file.`);
    return { name: entry.name, content: entry.content };
  });
  const workers = value.workers;
  if (
    typeof workers !== "number" ||
    !Number.isInteger(workers) ||
    workers < MIN_WORKERS ||
    workers > MAX_WORKERS
  )
    throw new Error(
      `Workers must be between ${MIN_WORKERS} and ${MAX_WORKERS}.`,
    );
  const filename =
    typeof value.filename === "string"
      ? value.filename.trim().replace(/\.(?:md|html)$/i, "")
      : "";
  if (
    !filename ||
    filename.length > 200 ||
    Buffer.byteLength(filename, "utf8") > 200 ||
    filename === "." ||
    filename === ".." ||
    /[<>:"/\\|?*\u0000-\u001f]/.test(filename) ||
    /[. ]$/.test(filename)
  )
    throw new Error("Enter a valid report filename without a folder path.");
  if (!validFormat(value.format))
    throw new Error("Choose md, html, or both report formats.");
  const token = typeof value.token === "string" ? value.token.trim() : "";
  if (token.length > 500) throw new Error("The GitHub token is too long.");
  return {
    input,
    token,
    saveToken: value.saveToken === true,
    filename,
    workers,
    format: value.format,
  };
}

function readJson(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    request.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    request.on("error", reject);
    request.on("end", () => {
      if (tooLarge) {
        reject(new Error("Uploaded files exceed the 64 MB request limit."));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown);
      } catch {
        reject(new Error("Request body must be valid JSON."));
      }
    });
  });
}

function requestIsLocal(request: IncomingMessage, port: number): boolean {
  const host = request.headers.host;
  if (!host) return false;
  let hostUrl: URL;
  try {
    hostUrl = new URL(`http://${host}`);
  } catch {
    return false;
  }
  if (!HOSTS.has(hostUrl.hostname) || Number(hostUrl.port || 80) !== port)
    return false;
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    return (
      originUrl.protocol === "http:" &&
      HOSTS.has(originUrl.hostname) &&
      Number(originUrl.port || 80) === port
    );
  } catch {
    return false;
  }
}

function repoPairs(files: readonly WebInputFile[]): RepoPair[] {
  const pairs = files.flatMap((file) => parseRepos(file.content));
  return [
    ...new Map(
      pairs.map((pair) => [`${pair.owner}/${pair.repo}`.toLowerCase(), pair]),
    ).values(),
  ];
}

function launchBrowser(url: string): void {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", (error) =>
    console.error(`Could not open browser: ${error.message}`),
  );
  child.unref();
}

export async function startWebApp(
  options: WebServerOptions = {},
): Promise<WebApp> {
  const dependencies = options.dependencies ?? {};
  const paths = dependencies.paths ?? DEFAULT_CONFIG_PATHS;
  const clientFactory =
    dependencies.clientFactory ?? ((value) => new NativeGitHubClient(value));
  const savedToken = await loadToken(paths);
  const state: WebState = {
    run: { kind: "idle" },
    identity: savedToken ? { kind: "checking" } : { kind: "signed-out" },
    quota: null,
    config: await loadGuiConfig(paths),
  };
  let identityVersion = 0;
  const identityController = new AbortController();
  const identityCheck: Promise<void> = savedToken
    ? (async () => {
        const version = identityVersion;
        try {
          const info = await clientFactory(savedToken).checkToken(
            savedToken,
            identityController.signal,
          );
          if (version === identityVersion) {
            state.identity = tokenIdentity(info, savedToken);
            state.quota = apiQuota(info);
          }
        } catch (error) {
          if (version === identityVersion)
            state.identity = tokenIdentityError(error, savedToken);
        }
      })()
    : Promise.resolve();
  const snapshot = (): WebStateResponse => {
    const run = state.run;
    return {
      running: run.kind === "running",
      hasRun: run.kind === "done",
      status: run.kind === "idle" ? "Ready" : run.status,
      current: run.kind === "idle" ? 0 : run.current,
      total: run.kind === "idle" ? 0 : run.total,
      reportNames:
        run.kind === "done" ? run.reports.map((report) => report.name) : [],
      hasHtmlReport:
        run.kind === "done" &&
        run.reports.some((report) => report.format === "html"),
      identity: state.identity,
      quota: state.quota,
      config: state.config,
      reachable: run.kind === "done" ? run.results.length : 0,
      unreachable: run.kind === "done" ? run.errors.length : 0,
    };
  };
  let activeRun: Promise<void> | null = null;
  let server: Server;
  let boundPort = options.port ?? 4173;

  const executeRun = async (
    request: RunRequest,
    repos: RepoPair[],
    active: Extract<RunState, { kind: "running" }>,
  ): Promise<void> => {
    const { controller } = active;
    const identityAttempt = ++identityVersion;
    state.identity = { kind: "checking" };
    let token = request.token;
    let results: RepoRecord[] = [];
    let errors: ErrorRecord[] = [];
    let reports: (RenderedReport & { name: string })[] = [];
    try {
      active.status = "Checking GitHub token…";
      token = token || (await loadToken(paths));
      const client = clientFactory(token);
      const tokenInfo = await client.checkToken(token, controller.signal);
      state.quota = apiQuota(tokenInfo);
      if (identityAttempt === identityVersion)
        state.identity = tokenIdentity(tokenInfo, token);
      if (!tokenInfo.ok && token)
        throw new Error(`GitHub rejected the token: ${tokenInfo.message}`);
      if (request.saveToken && request.token) {
        await saveToken(request.token, paths);
      }
      const outcome = await (dependencies.process ?? processRepos)(repos, {
        token,
        maxWorkers: request.workers,
        signal: controller.signal,
        client,
        onProgress: (current, total) => {
          active.current = current;
          active.total = total;
        },
      });
      results = outcome.results;
      errors = outcome.errors;
      active.current = results.length + errors.length;
      if (active.current || outcome.cancelled) {
        reports = renderReports(results, errors, request.format, {
          cancelled: outcome.cancelled,
          total: repos.length,
        }).map((report) => ({
          ...report,
          name: `${request.filename}.${report.format}`,
        }));
      }
      active.status = outcome.cancelled
        ? `Cancelled after ${active.current} of ${repos.length} repositories checked.`
        : `Completed — ${active.current} of ${repos.length} repositories checked.`;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (
        identityAttempt === identityVersion &&
        state.identity.kind === "checking"
      )
        state.identity = tokenIdentityError(error, token);
      active.status = controller.signal.aborted
        ? `Cancelled after ${active.current} of ${active.total} repositories checked.`
        : `Error: ${request.token ? detail.replaceAll(request.token, "***") : detail}`;
    } finally {
      state.run = {
        kind: "done",
        status: active.status,
        current: active.current,
        total: active.total,
        results,
        errors,
        reports,
      };
      activeRun = null;
    }
  };

  const handle = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    if (!requestIsLocal(request, boundPort)) {
      sendJson(response, 403, { error: "Local requests only." });
      return;
    }
    const method = request.method ?? "GET";
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${boundPort}`);
    const path = url.pathname;
    if (method === "GET" && path === "/") {
      send(response, 200, WEB_PAGE, "text/html");
      return;
    }
    if (method === "GET" && path === "/api/state") {
      sendJson(response, 200, snapshot());
      return;
    }
    if (method === "GET" && path === "/api/report") {
      const format = url.searchParams.get("format") ?? "html";
      const report =
        state.run.kind === "done"
          ? state.run.reports.find((item) => item.format === format)
          : undefined;
      if (!report) {
        sendJson(response, 404, {
          error: `No ${format} report is available yet.`,
        });
        return;
      }
      send(
        response,
        200,
        report.content,
        format === "html" ? "text/html" : "text/markdown",
      );
      return;
    }
    if (method === "POST" && path === "/api/cancel") {
      if (state.run.kind === "running") {
        state.run.controller.abort();
        state.run.status = "Cancelling…";
      }
      sendJson(response, 200, snapshot());
      return;
    }
    if (method === "POST" && path === "/api/run") {
      if (state.run.kind === "running") {
        sendJson(response, 409, {
          error: "A repository check is already running.",
        });
        return;
      }
      try {
        const run = parseRunRequest(await readJson(request));
        const repos = repoPairs(run.input);
        if (!repos.length) {
          sendJson(response, 400, {
            error:
              "No GitHub repository URLs were found in the selected files.",
          });
          return;
        }
        const config: GuiConfig = {
          lastFilename: run.filename,
          lastWorkers: run.workers,
          lastFormat: run.format,
        };
        await saveGuiConfig(config, paths);
        state.config = config;
        const active: Extract<RunState, { kind: "running" }> = {
          kind: "running",
          controller: new AbortController(),
          status: "Starting repository checks…",
          current: 0,
          total: repos.length,
        };
        state.run = active;
        activeRun = executeRun(run, repos, active);
        sendJson(response, 202, snapshot());
      } catch (error) {
        sendJson(response, 400, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    sendJson(response, 404, { error: "Not found." });
  };

  server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (!response.headersSent)
        sendJson(response, 500, {
          error: error instanceof Error ? error.message : String(error),
        });
      else response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(boundPort, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (address && typeof address !== "string") boundPort = address.port;
      resolve();
    });
  });
  const url = `http://127.0.0.1:${boundPort}`;
  if (options.openBrowser) launchBrowser(url);
  return {
    url,
    close: async () => {
      identityController.abort();
      if (state.run.kind === "running") state.run.controller.abort();
      await Promise.all([activeRun ?? Promise.resolve(), identityCheck]);
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

export function parseWebOptions(argv: readonly string[]): {
  port: number;
  openBrowser: boolean;
} {
  let port = 4173;
  let openBrowser = true;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--no-open") {
      openBrowser = false;
      continue;
    }
    if (argument === "--port") {
      const value = argv[++index];
      const parsed = Number(value);
      if (!value || !Number.isInteger(parsed) || parsed < 0 || parsed > 65535)
        throw new Error("--port must be a number from 0 to 65535.");
      port = parsed;
      continue;
    }
    throw new Error(`Unknown web option: ${argument}`);
  }
  return { port, openBrowser };
}
