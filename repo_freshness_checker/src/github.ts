import {
  API_BASE,
  REQUEST_TIMEOUT_MS,
  SECONDARY_MIN_WAIT_SECONDS,
  TOKEN_TIMEOUT_MS,
  VERSION,
} from "./constants.ts";
import { sleep as defaultSleep, type Sleep } from "./time.ts";
import type {
  RateLimitInfo,
  RateLimitKind,
  RepoFailure,
  RepoInfo,
  RetryPolicy,
  TokenInfo,
} from "./types.ts";

export type Headers = Record<string, string>;
export interface GitHubClient {
  checkToken(token: string, signal?: AbortSignal): Promise<TokenInfo>;
  fetchRepo(owner: string, repo: string, signal?: AbortSignal): Promise<RepoInfo>;
  fetchInitial(token: string, signal?: AbortSignal): Promise<RateLimitInfo | null>;
}
type ApiStatus =
  | "ok"
  | "unauthorized"
  | "not_found"
  | "unavailable"
  | "rate_limit"
  | "rate_limit_primary"
  | "rate_limit_secondary"
  | "forbidden"
  | "server_error"
  | "other_error";

function headerValue(headers: Headers, name: string): string | undefined {
  const key = name.toLowerCase();
  return (
    headers[key] ?? Object.entries(headers).find(([entry]) => entry.toLowerCase() === key)?.[1]
  );
}
function integer(value: string | undefined): number | null {
  if (!value?.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}
function repoFailure(
  error: string,
  headers: Headers,
  retry: RetryPolicy | undefined = undefined,
): RepoFailure {
  return { ok: false, error, headers, retry };
}
function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function request(
  url: string,
  token: string,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<{ status: number; headers: Headers; text: string }> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  externalSignal?.addEventListener("abort", abort, { once: true });
  if (externalSignal?.aborted) controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github.v3+json",
      "User-Agent": `RepoFreshnessChecker/${VERSION}`,
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(url, { headers, signal: controller.signal });
    const responseHeaders: Headers = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key.toLowerCase()] = value;
    });
    return { status: response.status, headers: responseHeaders, text: await response.text() };
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", abort);
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

export function parseTimestamp(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(value);
  if (!match) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match
    .slice(1)
    .map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return date.toISOString() ===
    `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z`
    ? date
    : null;
}

export function classifyStatus(status: number, headers: Headers): ApiStatus {
  if (status === 200) return "ok";
  if (status === 401) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 451) return "unavailable";
  if (status === 429) return "rate_limit";
  if (status === 403) {
    if (headerValue(headers, "X-RateLimit-Remaining") === "0") return "rate_limit_primary";
    return headerValue(headers, "Retry-After") !== undefined ||
      headerValue(headers, "X-RateLimit-Reset") !== undefined
      ? "rate_limit_secondary"
      : "forbidden";
  }
  return status >= 500 && status < 600 ? "server_error" : "other_error";
}

export function rateLimitWait(
  kind: RateLimitKind,
  headers: Headers,
  attempt: number,
  nowSeconds = Date.now() / 1000,
): number {
  const retry = Number(headerValue(headers, "Retry-After"));
  if (Number.isFinite(retry) && headerValue(headers, "Retry-After") !== undefined)
    return Math.max(1, retry);
  const reset = integer(headerValue(headers, "X-RateLimit-Reset"));
  if (reset !== null) return Math.max(2, reset - Math.trunc(nowSeconds) + 2);
  return (
    SECONDARY_MIN_WAIT_SECONDS * (kind === "rate_limit_secondary" ? 2 ** Math.min(attempt, 4) : 1)
  );
}

function failure(
  message: string,
  level: Extract<TokenInfo, { ok: false }>["level"] = "error",
  limit: number | null = null,
  remaining: number | null = null,
): Extract<TokenInfo, { ok: false }> {
  return { ok: false, level, login: null, limit, remaining, message };
}

export class NativeGitHubClient implements GitHubClient {
  private readonly token: string;
  constructor(token: string) {
    this.token = token;
  }

  async checkToken(token: string, signal?: AbortSignal): Promise<TokenInfo> {
    token = token.trim();
    if (!token) return failure("No token - unauthenticated (60 requests/hour)", "warn", 60);
    let response: Awaited<ReturnType<typeof request>>;
    try {
      response = await request(`${API_BASE}/user`, token, TOKEN_TIMEOUT_MS, signal);
    } catch (error) {
      return failure(
        isTimeout(error) ? "Timed out talking to api.github.com" : "Cannot reach GitHub",
      );
    }
    const limit = integer(headerValue(response.headers, "X-RateLimit-Limit"));
    const remaining = integer(headerValue(response.headers, "X-RateLimit-Remaining"));
    if (response.status === 200) {
      let login = "?";
      try {
        login = String(record(JSON.parse(response.text)).login || "?");
      } catch {
        /* Valid token, malformed body. */
      }
      return {
        ok: true,
        level: "ok",
        login,
        limit,
        remaining,
        message: `Valid - authenticated as ${login}`,
      };
    }
    if (response.status === 401)
      return failure(
        "Token rejected by GitHub - invalid, expired or revoked",
        "error",
        limit,
        remaining,
      );
    if (response.status === 403)
      return remaining === 0
        ? failure("Token may be valid, but its rate limit is exhausted", "warn", limit, remaining)
        : failure(
            "Forbidden. For an org/SSO token, authorise it at https://github.com/settings/tokens",
            "error",
            limit,
            remaining,
          );
    return failure(`GitHub returned HTTP ${response.status}`, "error", limit, remaining);
  }

  async fetchRepo(owner: string, repo: string, signal?: AbortSignal): Promise<RepoInfo> {
    let response: Awaited<ReturnType<typeof request>>;
    try {
      response = await request(
        `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        this.token,
        REQUEST_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      const cancelled = signal?.aborted ?? false;
      return repoFailure(
        cancelled ? "Cancelled" : isTimeout(error) ? "Timeout" : "Connection error",
        {},
        cancelled ? undefined : { kind: "transient" },
      );
    }
    const { status, headers } = response;
    const kind = classifyStatus(status, headers);
    switch (kind) {
      case "ok": {
        let data: Record<string, unknown>;
        try {
          data = record(JSON.parse(response.text));
        } catch {
          return repoFailure("Malformed API response", headers);
        }
        return {
          ok: true,
          pushedAt: parseTimestamp(data.pushed_at),
          archived: data.archived === true,
          stars: integer(String(data.stargazers_count ?? 0)) ?? 0,
          headers,
        };
      }
      case "not_found":
        return repoFailure("Not found (deleted / private)", headers);
      case "unavailable":
        return repoFailure("Unavailable (DMCA / legal)", headers);
      case "unauthorized":
        return repoFailure("Unauthorized (401) - token rejected", headers);
      case "forbidden":
        return repoFailure("Forbidden (403)", headers);
      case "rate_limit":
      case "rate_limit_primary":
      case "rate_limit_secondary":
        return repoFailure("Rate-limited", headers, { kind: "rate-limit", limit: kind });
      case "server_error":
        return repoFailure("Server error", headers, { kind: "transient" });
      default:
        return repoFailure(`HTTP ${status}`, headers);
    }
  }

  async fetchInitial(token: string, signal?: AbortSignal): Promise<RateLimitInfo | null> {
    try {
      const response = await request(`${API_BASE}/rate_limit`, token, REQUEST_TIMEOUT_MS, signal);
      if (response.status !== 200) return null;
      const core = record(record(record(JSON.parse(response.text)).resources).core);
      return {
        limit: integer(String(core.limit ?? "")),
        remaining: integer(String(core.remaining ?? "")),
        resetTs: integer(String(core.reset ?? "")),
      };
    } catch {
      return null;
    }
  }
}

export class RateLimitCoordinator {
  private remaining: number | null = null;
  private resetTs: number | null = null;
  private readonly signal: AbortSignal | undefined;
  private readonly sleeper: Sleep;
  private readonly now: () => number;
  constructor(signal?: AbortSignal, sleeper: Sleep = defaultSleep, now: () => number = Date.now) {
    this.signal = signal;
    this.sleeper = sleeper;
    this.now = now;
  }
  setInitial(remaining: number | null, resetTs: number | null): void {
    this.remaining = remaining;
    this.resetTs = resetTs;
  }
  noteResponse(headers: Headers): void {
    const remaining = integer(headerValue(headers, "X-RateLimit-Remaining"));
    const reset = integer(headerValue(headers, "X-RateLimit-Reset"));
    if (remaining !== null) this.remaining = remaining;
    if (reset !== null) this.resetTs = reset;
  }
  async waitUntilReset(log?: (message: string) => void): Promise<void> {
    if (this.remaining === null || this.remaining > 0 || this.signal?.aborted) return;
    const wait = Math.max(0, (this.resetTs ?? this.now() / 1000) - this.now() / 1000) + 2;
    log?.(`Rate limit exhausted - waiting ${Math.round(wait)}s for reset`);
    await this.sleeper(wait, this.signal);
    if (!this.signal?.aborted) this.remaining = null;
  }
}
