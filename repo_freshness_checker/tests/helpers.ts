import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { GitHubClient } from "../src/github.ts";
import type { TokenInfo } from "../src/types.ts";

export async function tempDir(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "repo-freshness-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
export const noToken = (): TokenInfo => ({
  ok: false,
  level: "warn",
  login: null,
  limit: 60,
  remaining: null,
  message: "No token",
});
export function fakeClient(overrides: Partial<GitHubClient> = {}): GitHubClient {
  return {
    checkToken: async () => noToken(),
    fetchRepo: async () => ({
      ok: true,
      pushedAt: new Date("2024-06-01T00:00:00Z"),
      archived: false,
      stars: 1,
      description: "",
      status: 200,
      headers: {},
    }),
    fetchInitial: async () => null,
    ...overrides,
  };
}
