import { spawn } from "node:child_process";
import {
  ageDays,
  ageString,
  displayStatus,
  STATUS_ORDER,
  summarize,
  type Summary,
} from "./classification.ts";
import {
  DAY_MS,
  DEFAULT_CONFIG_PATHS,
  DEFAULT_WORKERS,
  MAX_WORKERS,
  MIN_WORKERS,
} from "./constants.ts";
import { expandInputPaths, extractRepos } from "./extraction.ts";
import { sanitize } from "./format.ts";
import { resolveOutputPaths } from "./output-paths.ts";
import { loadGuiConfig, saveGuiConfig } from "./preferences.ts";
import { processRepos, type ProcessOptions } from "./processing.ts";
import { generateHtmlReport } from "./report-html.ts";
import { generateMarkdownReport } from "./report-markdown.ts";
import { clearSavedToken, loadToken, saveToken } from "./tokens.ts";
import { NativeGitHubClient, type GitHubClient } from "./github.ts";
import type {
  CheckRecord,
  ConfigPaths,
  DisplayStatus,
  ErrorRecord,
  GuiConfig,
  ProgressInfo,
  RepoRecord,
  ReportFormat,
  TokenInfo,
} from "./types.ts";

export type Tab = "dashboard" | "auth" | "files" | "output" | "results" | "logs" | "settings";
export type SortColumn = "name" | "date" | "age" | "stars" | "status";
export interface ResultRow {
  id: number;
  record: CheckRecord;
  status: DisplayStatus;
  days: number;
  stars: number;
  date: string;
  age: string;
  searchText: string;
}
export interface TuiDependencies {
  paths?: ConfigPaths;
  clientFactory?: (token: string) => GitHubClient;
  loadToken?: typeof loadToken;
  saveToken?: typeof saveToken;
  clearSavedToken?: typeof clearSavedToken;
  loadConfig?: typeof loadGuiConfig;
  saveConfig?: typeof saveGuiConfig;
  process?: typeof processRepos;
  writeReports?: (
    results: readonly RepoRecord[],
    errors: readonly ErrorRecord[],
    paths: readonly string[],
    cancelled: boolean,
    total: number,
    now: Date,
  ) => Promise<void>;
  now?: () => Date;
}

type Modal = { kind: "none" } | { kind: "confirm"; action: "clear-token" | "reset-config" };
type RunState =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "running"; controller: AbortController; startedAt: number };
type TokenState =
  | { kind: "idle" }
  | { kind: "checking"; generation: number }
  | { kind: "checked"; generation: number; token: string; info: TokenInfo };
const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: "dashboard", label: "Check" },
  { value: "auth", label: "Token" },
  { value: "files", label: "Input" },
  { value: "output", label: "Output" },
  { value: "results", label: "Results" },
  { value: "logs", label: "Logs" },
  { value: "settings", label: "Settings" },
];

export class TuiModel {
  tab: Tab = "dashboard";
  tokenDraft = "";
  showToken = false;
  inputDraft = "";
  inputPaths: string[] = [];
  output = "freshness_report.md";
  workersDraft = String(DEFAULT_WORKERS);
  format: ReportFormat = "both";
  query = "";
  filter: DisplayStatus | "All" = "All";
  sortColumn: SortColumn = "date";
  sortDesc = false;
  selectedRow = 0;
  records: CheckRecord[] = [];
  results: RepoRecord[] = [];
  errors: ErrorRecord[] = [];
  logs: string[] = [];
  status = "Ready";
  progress: ProgressInfo = { cur: 0, total: 0, eta: 0, rate: 0 };
  rateLimitStatus = "Unknown";
  logQuery = "";
  redraw: () => void = () => undefined;

  private readonly paths: ConfigPaths;
  private readonly dependencies: TuiDependencies;
  private activeRun: Promise<void> | null = null;
  private verifyGeneration = 0;
  private revision = 0;
  private visibleCache: { key: string; rows: ResultRow[] } | null = null;
  private summaryCache: { key: string; summary: Summary | null } | null = null;
  private redrawScheduled = false;
  private elapsedSeconds = 0;
  private runState: RunState = { kind: "idle" };
  private tokenState: TokenState = { kind: "idle" };
  private modal: Modal = { kind: "none" };

  constructor(dependencies: TuiDependencies = {}) {
    this.dependencies = dependencies;
    this.paths = dependencies.paths ?? DEFAULT_CONFIG_PATHS;
  }

  static async create(dependencies: TuiDependencies = {}): Promise<TuiModel> {
    const model = new TuiModel(dependencies);
    await model.initialize();
    return model;
  }

  get tabs(): ReadonlyArray<{ value: Tab; label: string }> {
    return TABS;
  }
  get workers(): number {
    return Math.max(
      MIN_WORKERS,
      Math.min(MAX_WORKERS, Number.parseInt(this.workersDraft, 10) || DEFAULT_WORKERS),
    );
  }
  get config(): GuiConfig {
    return {
      lastInput: [...this.inputPaths],
      lastOutput: this.output,
      lastWorkers: this.workers,
      lastFormat: this.format,
    };
  }
  get running(): boolean {
    return this.runState.kind === "running";
  }
  get verifying(): boolean {
    return this.tokenState.kind === "checking";
  }
  get tokenInfo(): TokenInfo | null {
    return this.tokenState.kind === "checked" ? this.tokenState.info : null;
  }
  get confirmation(): "clear-token" | "reset-config" | null {
    return this.modal.kind === "confirm" ? this.modal.action : null;
  }
  get elapsed(): number {
    return this.runState.kind === "running"
      ? (performance.now() - this.runState.startedAt) / 1000
      : this.elapsedSeconds;
  }
  get selectedUrl(): string | null {
    const rows = this.getRows();
    return rows[Math.max(0, Math.min(rows.length - 1, this.selectedRow))]?.record.url ?? null;
  }

  private async initialize(): Promise<void> {
    const config = await (this.dependencies.loadConfig ?? loadGuiConfig)(this.paths);
    this.inputPaths = [...config.lastInput];
    this.output = config.lastOutput;
    this.workersDraft = String(config.lastWorkers);
    this.format = config.lastFormat;
    this.tokenDraft = await (this.dependencies.loadToken ?? loadToken)(this.paths);
    this.updateInputDraft();
    this.changed();
  }

  changed(): void {
    if (this.runState.kind === "idle") return this.redraw();
    if (this.redrawScheduled) return;
    this.redrawScheduled = true;
    setTimeout(() => {
      this.redrawScheduled = false;
      this.redraw();
    }, 50);
  }

  private log(message: string): void {
    const clean = sanitize(message, this.tokenDraft);
    const level = /error|rejected|cancelled|unreachable|failed/i.test(clean)
      ? "ERROR"
      : /rate.limit|retry|warning|no token|attention/i.test(clean)
        ? "WARN"
        : "INFO";
    const now = this.dependencies.now ?? (() => new Date());
    this.logs.push(`${now().toISOString().slice(11, 19)} ${level.padEnd(5)} ${clean}`);
    if (this.logs.length > 1000) this.logs.splice(0, this.logs.length - 1000);
  }

  private async persist(): Promise<void> {
    await (this.dependencies.saveConfig ?? saveGuiConfig)(this.config, this.paths).catch(
      () => undefined,
    );
  }

  setTab(tab: Tab): void {
    if (this.runState.kind !== "idle" && tab !== "dashboard" && tab !== "results" && tab !== "logs")
      return;
    this.tab = tab;
    this.changed();
  }

  setToken(value: string): void {
    this.tokenDraft = value;
    if (this.tokenState.kind === "checking") this.verifyGeneration += 1;
    const checkedToken = this.tokenState.kind === "checked" ? this.tokenState.token : "";
    if (checkedToken !== value.trim()) this.tokenState = { kind: "idle" };
    this.changed();
  }

  toggleToken(): void {
    this.showToken = !this.showToken;
    this.changed();
  }

  async verifyToken(): Promise<TokenInfo | null> {
    const token = this.tokenDraft.trim();
    const generation = ++this.verifyGeneration;
    if (!token) {
      const info: TokenInfo = {
        ok: false,
        level: "warn",
        login: null,
        limit: 60,
        remaining: null,
        message: "No token - unauthenticated (60 requests/hour)",
      };
      this.tokenState = { kind: "checked", generation, token, info };
      this.status = "No token configured";
      this.changed();
      return info;
    }
    this.tokenState = { kind: "checking", generation };
    this.status = "Checking token ...";
    this.changed();
    try {
      const client = (
        this.dependencies.clientFactory ?? ((value) => new NativeGitHubClient(value))
      )(token);
      const info = await client.checkToken(
        token,
        this.runState.kind === "running" ? this.runState.controller.signal : undefined,
      );
      if (generation !== this.verifyGeneration) return null;
      this.tokenState = { kind: "checked", generation, token: info.ok ? token : "", info };
      this.status = info.ok ? "Token valid" : "Token needs attention";
      this.log(info.message);
      return info;
    } catch (error) {
      if (generation !== this.verifyGeneration) return null;
      const info: TokenInfo = {
        ok: false,
        level: "error",
        login: null,
        limit: null,
        remaining: null,
        message: `Token check failed: ${error instanceof Error ? error.message : String(error)}`,
      };
      this.tokenState = { kind: "checked", generation, token: "", info };
      this.status = "Token check failed";
      this.log(info.message);
      return info;
    } finally {
      if (generation === this.verifyGeneration && this.tokenState.kind === "checking")
        this.tokenState = { kind: "idle" };
      this.changed();
    }
  }

  async saveCurrentToken(): Promise<boolean> {
    const token = this.tokenDraft.trim();
    if (!token) {
      this.log("Nothing to save");
      return false;
    }
    const checked =
      this.tokenState.kind === "checked" && this.tokenState.token === token
        ? this.tokenState.info
        : null;
    const info = checked?.ok ? checked : await this.verifyToken();
    if (!info?.ok) return false;
    await (this.dependencies.saveToken ?? saveToken)(token, this.paths);
    this.log("Saved to token store");
    this.changed();
    return true;
  }

  async clearToken(): Promise<void> {
    this.verifyGeneration += 1;
    this.tokenState = { kind: "idle" };
    this.tokenDraft = "";
    await (this.dependencies.clearSavedToken ?? clearSavedToken)(this.paths);
    this.log("Token removed");
    this.changed();
  }

  private updateInputDraft(): void {
    this.inputDraft =
      this.inputPaths.length === 1
        ? (this.inputPaths[0] ?? "")
        : this.inputPaths.length
          ? `${this.inputPaths.length} Markdown files selected`
          : "";
  }

  async useInputPath(path: string): Promise<boolean> {
    const trimmed = path.trim();
    if (!trimmed) return false;
    const expanded = await expandInputPaths([trimmed]);
    if (!expanded.length) {
      this.log(`No readable Markdown files at ${trimmed}`);
      this.changed();
      return false;
    }
    this.inputPaths = expanded;
    this.updateInputDraft();
    this.log(`${expanded.length} input file(s) selected`);
    this.changed();
    return true;
  }

  setQuery(value: string): void {
    this.query = value;
    this.changed();
  }
  setLogQuery(value: string): void {
    this.logQuery = value;
    this.changed();
  }
  setFilter(value: DisplayStatus | "All"): void {
    this.filter = value;
    this.changed();
  }
  clearFilters(): void {
    this.query = "";
    this.filter = "All";
    this.changed();
  }
  cycleSort(column?: SortColumn): void {
    if (column === undefined || column === this.sortColumn) this.sortDesc = !this.sortDesc;
    else {
      this.sortColumn = column;
      this.sortDesc = column === "date" || column === "age" || column === "stars";
    }
    this.changed();
  }
  commitWorkers(): void {
    this.workersDraft = String(this.workers);
    this.changed();
  }
  setFormat(format: ReportFormat): void {
    this.format = format;
    this.changed();
  }

  getRows(now = (this.dependencies.now ?? (() => new Date()))()): ResultRow[] {
    const key = `${this.revision}\0${Math.floor(now.getTime() / DAY_MS)}\0${this.query.trim().toLowerCase()}\0${this.filter}\0${this.sortColumn}\0${this.sortDesc}`;
    if (this.visibleCache?.key === key) return this.visibleCache.rows;
    const needle = this.query.trim().toLowerCase();
    let rows = this.records.map((record, index): ResultRow => {
      const status = displayStatus(record, now);
      const days = "error" in record ? 0 : (ageDays(record as RepoRecord, now) ?? 0);
      const date =
        "error" in record || record.date === null
          ? "error" in record
            ? "-"
            : "n/a"
          : record.date.toISOString().slice(0, 10);
      const age = "error" in record || record.date === null ? "-" : ageString(days);
      const stars = "error" in record ? -1 : record.stars;
      return {
        id: index + 1,
        record,
        status,
        days,
        stars,
        date,
        age,
        searchText:
          `${record.name} ${date} ${status} ${"error" in record ? record.error : ""}`.toLowerCase(),
      };
    });
    if (needle) rows = rows.filter((row) => row.searchText.includes(needle));
    if (this.filter !== "All") rows = rows.filter((row) => row.status === this.filter);
    const direction = this.sortDesc ? -1 : 1;
    rows.sort((a, b) => {
      const comparison =
        this.sortColumn === "name"
          ? a.record.name.toLowerCase().localeCompare(b.record.name.toLowerCase())
          : this.sortColumn === "date"
            ? a.date.localeCompare(b.date)
            : this.sortColumn === "age"
              ? a.days - b.days
              : this.sortColumn === "stars"
                ? a.stars - b.stars
                : STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      return (
        comparison * direction ||
        Number("error" in a.record) - Number("error" in b.record) ||
        a.id - b.id
      );
    });
    rows = [
      ...rows.filter((row) => !("error" in row.record)),
      ...rows.filter((row) => "error" in row.record),
    ];
    this.visibleCache = { key, rows };
    return rows;
  }

  getSummary(now = (this.dependencies.now ?? (() => new Date()))()): Summary | null {
    if (!this.records.length) return null;
    const key = `${this.revision}:${Math.floor(now.getTime() / DAY_MS)}`;
    if (this.summaryCache?.key !== key)
      this.summaryCache = { key, summary: summarize(this.results, this.errors, now) };
    return this.summaryCache.summary;
  }

  private appendRecord(record: CheckRecord): void {
    this.records.push(record);
    if ("error" in record) this.errors.push(record);
    else this.results.push(record);
    this.revision += 1;
  }

  requestConfirmation(action: "clear-token" | "reset-config"): void {
    this.modal = { kind: "confirm", action };
    this.changed();
  }
  dismissConfirmation(): void {
    this.modal = { kind: "none" };
    this.changed();
  }
  async confirm(): Promise<void> {
    const action = this.confirmation;
    this.modal = { kind: "none" };
    if (action === "clear-token") await this.clearToken();
    else if (action === "reset-config") await this.resetConfig();
    this.changed();
  }

  async resetConfig(): Promise<void> {
    this.inputPaths = [];
    this.inputDraft = "";
    this.output = "freshness_report.md";
    this.workersDraft = String(DEFAULT_WORKERS);
    this.format = "both";
    await this.persist();
    this.log("Configuration reset");
    this.changed();
  }

  async start(): Promise<void> {
    if (this.runState.kind !== "idle") return;
    this.runState = { kind: "starting" };
    try {
      if (!this.inputPaths.length && this.inputDraft.trim())
        await this.useInputPath(this.inputDraft);
      const expanded = await expandInputPaths(this.inputPaths);
      if (!expanded.length) {
        this.status = "Choose at least one Markdown file or folder";
        this.log(this.status);
        return;
      }
      if (!this.output.trim()) {
        this.status = "Specify an output path";
        return;
      }
      this.inputPaths = expanded;
      this.updateInputDraft();
      this.commitWorkers();
      await this.persist();
      const controller = new AbortController();
      this.records = [];
      this.results = [];
      this.errors = [];
      this.logs = [];
      this.revision += 1;
      this.visibleCache = null;
      this.summaryCache = null;
      this.selectedRow = 0;
      this.progress = { cur: 0, total: 0, eta: 0, rate: 0 };
      this.elapsedSeconds = 0;
      this.rateLimitStatus = "Unknown";
      this.tab = "dashboard";
      this.runState = { kind: "running", controller, startedAt: performance.now() };
      this.status = "Starting ...";
      this.changed();
      this.activeRun = this.execute(controller);
      await this.activeRun;
    } finally {
      if (this.runState.kind === "starting") this.runState = { kind: "idle" };
      this.changed();
    }
  }

  private async execute(controller: AbortController): Promise<void> {
    const now = this.dependencies.now ?? (() => new Date());
    try {
      this.log("Checking token ...");
      const token = this.tokenDraft.trim();
      const client = (
        this.dependencies.clientFactory ?? ((value) => new NativeGitHubClient(value))
      )(token);
      const info = await client.checkToken(token, controller.signal);
      if (!info.ok && token) {
        this.log(info.message);
        this.status = "Token rejected by GitHub";
        return;
      }
      this.tokenState = {
        kind: "checked",
        generation: ++this.verifyGeneration,
        token: info.ok ? token : "",
        info,
      };
      this.log(info.message);
      const repos = await extractRepos(this.inputPaths);
      this.log(`Reading ${this.inputPaths.length} input file(s) ...`);
      this.log(`Found ${repos.length} unique GitHub repos`);
      if (!repos.length) {
        this.status = "No GitHub URLs found";
        return;
      }
      this.progress.total = repos.length;
      this.status = `Checking ${repos.length} repositories ...`;
      this.log(`${this.workers} concurrent workers`);
      const options: ProcessOptions = {
        token,
        maxWorkers: this.workers,
        signal: controller.signal,
        client,
        now: () => now().getTime(),
        onProgress: (_cur, _total, progress) => {
          this.progress = progress;
          this.changed();
        },
        onLog: (message) => {
          const rate = /rate limit (\d+)\/(\d+)/i.exec(message);
          this.rateLimitStatus = rate
            ? `${rate[1]}/${rate[2]} remaining`
            : /rate.limit/i.test(message)
              ? message
              : this.rateLimitStatus;
          this.log(message);
          this.changed();
        },
        onResult: (record) => {
          this.appendRecord(record);
          this.changed();
        },
      };
      const outcome = await (this.dependencies.process ?? processRepos)(repos, options);
      this.results = outcome.results;
      this.errors = outcome.errors;
      this.records = [];
      for (const record of outcome.results) this.records.push(record);
      for (const record of outcome.errors) this.records.push(record);
      this.revision += 1;
      const paths = resolveOutputPaths(this.output, this.format);
      if (outcome.results.length + outcome.errors.length || outcome.cancelled) {
        const write =
          this.dependencies.writeReports ??
          (async (results, errors, outputPaths, cancelled, total, reportNow) => {
            for (const path of outputPaths) {
              if (path.endsWith(".html"))
                await generateHtmlReport(results, errors, path, {
                  cancelled,
                  total,
                  now: reportNow,
                });
              else
                await generateMarkdownReport(results, errors, path, {
                  cancelled,
                  total,
                  now: reportNow,
                });
            }
          });
        await write(outcome.results, outcome.errors, paths, outcome.cancelled, repos.length, now());
        for (const path of paths) this.log(`Saved -> ${path}`);
      }
      this.status = outcome.cancelled
        ? "Cancelled - partial report saved"
        : `Done - ${outcome.results.length} of ${repos.length} reachable`;
      this.log(outcome.cancelled ? "Run cancelled - partial report saved." : "Run complete");
    } catch (error) {
      this.log(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
      this.status = `Error: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.elapsedSeconds = this.elapsed;
      this.runState = { kind: "idle" };
      this.activeRun = null;
      this.changed();
    }
  }

  cancel(): void {
    if (this.runState.kind !== "running") return;
    this.runState.controller.abort();
    this.status = "Cancelling ...";
    this.log("Cancelled - no new checks scheduled.");
    this.changed();
  }

  async shutdown(): Promise<void> {
    this.cancel();
    await (this.activeRun ?? Promise.resolve());
    await this.persist();
  }

  openSelected(): void {
    const url = this.selectedUrl;
    if (!url) return;
    const command =
      process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.unref();
  }
}
