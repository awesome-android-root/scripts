export type StatusKey = "active" | "aging" | "old" | "stale" | "archived" | "unknown";
export type DisplayStatus =
  | "Active"
  | "Aging"
  | "Old"
  | "Stale"
  | "Archived"
  | "Unknown"
  | "Unreachable";
export type ReportFormat = "md" | "html" | "both";
export type HealthLabel = "Excellent" | "Fair" | "Poor" | "Critical" | "No data";
export type RateLimitKind = "rate_limit" | "rate_limit_primary" | "rate_limit_secondary";
export interface RepoPair {
  owner: string;
  repo: string;
}
export interface RepoRecord {
  name: string;
  url: string;
  date: Date | null;
  archived: boolean;
  stars: number;
}
export interface ErrorRecord {
  name: string;
  url: string;
  error: string;
}
export type CheckRecord = RepoRecord | ErrorRecord;
export interface TokenInfo {
  ok: boolean;
  level: "ok" | "warn" | "error";
  login: string | null;
  limit: number | null;
  remaining: number | null;
  message: string;
}
export interface RateLimitInfo {
  limit: number | null;
  remaining: number | null;
  resetTs: number | null;
}
export interface RepoSuccess {
  ok: true;
  pushedAt: Date | null;
  archived: boolean;
  stars: number;
  description: string;
  status: number;
  headers: Record<string, string>;
}
export interface RepoFailure {
  ok: false;
  error: string;
  status: number;
  headers: Record<string, string>;
  transient?: boolean;
  rateLimited?: boolean;
  rateLimitKind?: RateLimitKind;
}
export type RepoInfo = RepoSuccess | RepoFailure;
export interface ProgressInfo {
  cur: number;
  total: number;
  eta: number;
  rate: number;
}
export interface ProcessResult {
  results: RepoRecord[];
  errors: ErrorRecord[];
  cancelled: boolean;
}
export interface Summary {
  counts: Record<StatusKey, number>;
  totalOk: number;
  totalErr: number;
  total: number;
  stars: number;
  oldest: RepoRecord | null;
  newest: RepoRecord | null;
  medianDays: number | null;
  fresh: number;
  live: number;
  ratio: number;
  health: string;
  healthLabel: HealthLabel;
  errorKinds: Record<string, number>;
}
export interface GuiConfig {
  lastInput: string[];
  lastOutput: string;
  lastWorkers: number;
  lastFormat: ReportFormat;
}
export interface ConfigPaths {
  directory: string;
  token: string;
  gui: string;
}
