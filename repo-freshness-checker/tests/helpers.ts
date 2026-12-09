import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { GitHubClient } from "../src/core/github.ts";
import type { ProcessOptions } from "../src/core/processing.ts";
import type {
  RepoSuccess,
  ResponseMeta,
  TokenInfo,
} from "../src/core/types.ts";

export async function tempDir(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "repo-freshness-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

export const meta = (overrides: Partial<ResponseMeta> = {}): ResponseMeta => ({
  retryAfter: null,
  rateLimitLimit: null,
  rateLimitRemaining: null,
  rateLimitReset: null,
  ...overrides,
});

export const noToken = (): TokenInfo => ({
  ok: false,
  level: "warn",
  login: null,
  limit: 60,
  remaining: null,
  resetTs: null,
  message: "No token",
});

export function okRepo(overrides: Partial<RepoSuccess> = {}): RepoSuccess {
  return {
    ok: true,
    pushedAt: new Date("2024-06-01T00:00:00Z"),
    archived: false,
    stars: 1,
    meta: meta(),
    ...overrides,
  };
}

export function fakeClient(
  overrides: Partial<GitHubClient> = {},
): GitHubClient {
  return {
    checkToken: async () => noToken(),
    fetchRepo: async () => okRepo(),
    ...overrides,
  };
}

export function processOptions(
  overrides: Partial<ProcessOptions> = {},
): ProcessOptions {
  return {
    client: fakeClient(),
    maxWorkers: 4,
    maxRetries: 3,
    sleep: async () => {},
    now: () => 10_000,
    signal: null,
    onLog: () => {},
    onProgress: () => {},
    initialRate: null,
    ...overrides,
  };
}
