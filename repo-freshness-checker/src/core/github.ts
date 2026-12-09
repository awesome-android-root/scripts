import {
  API_BASE,
  REQUEST_TIMEOUT_MS,
  SECONDARY_MIN_WAIT_SECONDS,
  TOKEN_TIMEOUT_MS,
  VERSION,
} from "../constants.ts";
import { errorMessage } from "./errors.ts";
import { sleep as defaultSleep, type Sleep } from "./time.ts";
import type {
  RateLimitKind,
  RepoFailure,
  RepoInfo,
  RepoSuccess,
  ResponseMeta,
  RetryPolicy,
  TokenInfo,
} from "./types.ts";

export interface GitHubClient {
  readonly checkToken: (
    token: string,
    signal?: AbortSignal | null,
  ) => Promise<TokenInfo>;
  readonly fetchRepo: (
    owner: string,
    repo: string,
    signal?: AbortSignal | null,
  ) => Promise<RepoInfo>;
}

interface FetchInit {
  headers: Array<[string, string]>;
  signal: AbortSignal;
}

/** Response of one HTTP request; headers resolved once at the boundary. */
interface HttpResponse {
  status: number;
  meta: ResponseMeta;
  text: string;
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

type TokenFailure = Extract<TokenInfo, { ok: false }>;

/**
 * JSON response bodies are consumed through validated casts (a real schema).
 * typeof guards mirror the checks so behavior is identical under bun, where
 * TypeScript casts do not validate at runtime.
 */
interface MessageBody {
  message: string;
}

interface LoginBody {
  login: string;
}

interface RepoPayload {
  pushed_at: string | null;
  archived: boolean;
  stargazers_count: number;
}

const emptyMeta: ResponseMeta = {
  retryAfter: null,
  rateLimitLimit: null,
  rateLimitRemaining: null,
  rateLimitReset: null,
};

export function integer(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function repoFailure(
  error: string,
  meta: ResponseMeta = emptyMeta,
  retry: RetryPolicy | undefined = undefined,
): RepoFailure {
  return { ok: false, error, meta, retry };
}

async function request( // scriptc-allow SC6107 (fetch() response objects are runtime class instances)
  url: string,
  token: string,
  timeoutMs: number,
  externalSignal?: AbortSignal | null,
): Promise<HttpResponse> {
  const signal = externalSignal
    ? AbortSignal.any([externalSignal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  const headers: Array<[string, string]> = [
    ["Accept", "application/vnd.github.v3+json"],
    ["User-Agent", `RepoFreshnessChecker/${VERSION}`],
  ];
  if (token) headers.push(["Authorization", `Bearer ${token}`]);
  const init: FetchInit = { headers, signal };
  const response = await fetch(url, init);
  return {
    status: response.status,
    meta: {
      retryAfter: response.headers.get("retry-after"),
      rateLimitLimit: response.headers.get("x-ratelimit-limit"),
      rateLimitRemaining: response.headers.get("x-ratelimit-remaining"),
      rateLimitReset: response.headers.get("x-ratelimit-reset"),
    },
    text: await response.text(),
  };
}

function isTimeout(error: unknown): boolean {
  const value: unknown = error;
  try {
    return (
      (value as { name: string }).name === "TimeoutError" ||
      (value as { name: string }).name === "AbortError"
    );
  } catch {
    return false;
  }
}

export function parseTimestamp(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(
    value,
  );
  if (!match) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match
    .slice(1)
    .map((part: string): number => Number(part));
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return date.toISOString() ===
    `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z`
    ? date
    : null;
}

/**
 * Classify an HTTP response using the status code plus the actual response
 * signals (rate-limit headers, Retry-After, and the GitHub message body).
 *
 * Note: `X-RateLimit-Reset` alone does NOT imply a secondary rate limit -
 * that header is also present on ordinary responses. A 403 is only treated as
 * a secondary rate limit when `Retry-After` is present or the response
 * message explicitly reports a secondary/abuse rate limit.
 */
export function classifyStatus(
  status: number,
  meta: ResponseMeta,
  message?: string,
): ApiStatus {
  if (status === 200) return "ok";
  if (status === 401) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 451) return "unavailable";
  if (status === 429) return "rate_limit";
  if (status === 403) {
    if (meta.rateLimitRemaining === "0") return "rate_limit_primary";
    const text = (message ?? "").toLowerCase();
    const secondaryMessage =
      text.includes("secondary rate limit") || text.includes("abuse detection");
    if (meta.retryAfter !== null || secondaryMessage)
      return "rate_limit_secondary";
    return "forbidden";
  }
  return status >= 500 && status < 600 ? "server_error" : "other_error";
}

/**
 * Seconds to wait before retrying a rate-limited request. Honours
 * `Retry-After` (delta-seconds or HTTP-date), then `X-RateLimit-Reset` for the
 * primary limit, then exponential back-off for secondary limits.
 */
export function rateLimitWait(
  kind: RateLimitKind,
  meta: ResponseMeta,
  attempt: number,
  nowSeconds = Date.now() / 1000,
): number {
  const retryHeader = meta.retryAfter;
  if (retryHeader !== null) {
    const retry = Number(retryHeader);
    if (Number.isFinite(retry)) return Math.max(1, retry);
    const dateSeconds = Date.parse(retryHeader) / 1000;
    if (Number.isFinite(dateSeconds))
      return Math.max(1, dateSeconds - nowSeconds);
  }
  const reset = integer(meta.rateLimitReset);
  if (reset !== null) return Math.max(2, reset - Math.trunc(nowSeconds) + 2);
  return (
    SECONDARY_MIN_WAIT_SECONDS *
    (kind === "rate_limit_secondary" ? 2 ** Math.min(attempt, 4) : 1)
  );
}

function failure(
  message: string,
  level: TokenFailure["level"] = "error",
  limit: number | null = null,
  remaining: number | null = null,
  resetTs: number | null = null,
): TokenFailure {
  return { ok: false, level, login: null, limit, remaining, resetTs, message };
}

function parseMessage(text: string): string {
  try {
    const body = JSON.parse(text) as MessageBody;
    return typeof body.message === "string" ? body.message : "";
  } catch {
    return "";
  }
}

export function makeGitHubClient(authToken: string): GitHubClient {
  async function checkToken(
    token: string,
    signal?: AbortSignal | null,
  ): Promise<TokenInfo> {
    token = token.trim();
    if (!token)
      return failure(
        "No token - unauthenticated (60 requests/hour)",
        "warn",
        60,
        null,
        null,
      );
    let response: HttpResponse;
    try {
      response = await request(
        `${API_BASE}/user`,
        token,
        TOKEN_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      return failure(
        isTimeout(error)
          ? "Timed out talking to api.github.com"
          : `Cannot reach GitHub (${errorMessage(error)})`,
      );
    }
    const limit = integer(response.meta.rateLimitLimit);
    const remaining = integer(response.meta.rateLimitRemaining);
    const resetTs = integer(response.meta.rateLimitReset);
    if (response.status === 200) {
      let login = "?";
      try {
        const body = JSON.parse(response.text) as LoginBody;
        if (typeof body.login === "string") login = body.login;
      } catch {
        /* Valid token, malformed body. */
      }
      return {
        ok: true,
        level: "ok",
        login,
        limit,
        remaining,
        resetTs,
        message: `Valid - authenticated as ${login}`,
      };
    }
    if (response.status === 401)
      return failure(
        "Token rejected by GitHub - invalid, expired or revoked",
        "error",
        limit,
        remaining,
        resetTs,
      );
    if (response.status === 403)
      return remaining === 0
        ? failure(
            "Token may be valid, but its rate limit is exhausted",
            "warn",
            limit,
            remaining,
            resetTs,
          )
        : failure(
            "Forbidden. For an org/SSO token, authorise it at https://github.com/settings/tokens",
            "error",
            limit,
            remaining,
            resetTs,
          );
    return failure(
      `GitHub returned HTTP ${response.status}`,
      "error",
      limit,
      remaining,
      resetTs,
    );
  }

  /** Fetch repository metadata fresh from the API (nothing is cached). */
  async function fetchRepo(
    owner: string,
    repo: string,
    signal?: AbortSignal | null,
  ): Promise<RepoInfo> {
    let response: HttpResponse;
    try {
      response = await request(
        `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        authToken,
        REQUEST_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      const cancelled =
        signal !== null && signal !== undefined && signal.aborted;
      return repoFailure(
        cancelled
          ? "Cancelled"
          : isTimeout(error)
            ? "Timeout"
            : "Connection error",
        emptyMeta,
        cancelled ? undefined : { kind: "transient" },
      );
    }
    const { status, meta, text } = response;
    const kind = classifyStatus(status, meta, parseMessage(text));
    switch (kind) {
      case "ok": {
        let data: RepoPayload;
        try {
          data = JSON.parse(text) as RepoPayload;
        } catch {
          return repoFailure("Malformed API response", meta);
        }
        if (
          (data.pushed_at !== null && typeof data.pushed_at !== "string") ||
          typeof data.archived !== "boolean" ||
          typeof data.stargazers_count !== "number" ||
          !Number.isFinite(data.stargazers_count)
        )
          return repoFailure("Malformed API response", meta);
        const success: RepoSuccess = {
          ok: true,
          pushedAt: parseTimestamp(data.pushed_at),
          archived: data.archived,
          stars: Math.trunc(data.stargazers_count),
          meta,
        };
        return success;
      }
      case "not_found":
        return repoFailure("Not found (deleted / private)", meta);
      case "unavailable":
        return repoFailure("Unavailable (DMCA / legal)", meta);
      case "unauthorized":
        return repoFailure("Unauthorized (401) - token rejected", meta);
      case "forbidden":
        return repoFailure("Forbidden (403)", meta);
      case "rate_limit":
      case "rate_limit_primary":
      case "rate_limit_secondary":
        return repoFailure("Rate-limited", meta, {
          kind: "rate-limit",
          limit: kind,
        });
      case "server_error":
        return repoFailure("Server error", meta, { kind: "transient" });
      default:
        return repoFailure(`HTTP ${status}`, meta);
    }
  }
  return { checkToken, fetchRepo };
}

/**
 * Shared rate-limit state across workers. Quota information is taken from
 * ordinary response headers (`X-RateLimit-*`) so no extra `/rate_limit` calls
 * are needed while requests are flowing; when `remaining` hits zero every
 * worker waits for the shared reset time instead of burning retries.
 */
export class RateLimitCoordinator {
  private remaining: number | null = null;
  private resetTs: number | null = null;
  private readonly signal: AbortSignal | null;
  private readonly sleeper: Sleep;
  private readonly now: () => number;
  constructor(
    signal: AbortSignal | null,
    sleeper: Sleep = defaultSleep,
    now: () => number = Date.now,
  ) {
    this.signal = signal;
    this.sleeper = sleeper;
    this.now = now;
  }
  setInitial(remaining: number | null, resetTs: number | null): void {
    this.remaining = remaining;
    this.resetTs = resetTs;
  }
  noteResponse(meta: ResponseMeta): void {
    const remaining = integer(meta.rateLimitRemaining);
    const reset = integer(meta.rateLimitReset);
    if (remaining !== null) this.remaining = remaining;
    if (reset !== null) this.resetTs = reset;
  }
  async waitUntilReset(log: ((message: string) => void) | null): Promise<void> {
    const aborted = this.signal !== null && this.signal.aborted;
    if (this.remaining === null || this.remaining > 0 || aborted) return;
    const nowSeconds = this.now() / 1000;
    const resetAt = this.resetTs !== null ? this.resetTs : nowSeconds;
    const wait = Math.max(0, resetAt - nowSeconds) + 2;
    if (log !== null)
      log(`Rate limit exhausted - waiting ${Math.round(wait)}s for reset`);
    await this.sleeper(wait, this.signal);
    if (!(this.signal !== null && this.signal.aborted)) this.remaining = null;
  }
}
