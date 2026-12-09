import assert from "node:assert/strict";
import { test } from "node:test";
import { processRepos } from "../src/core/processing.ts";
import type { ProcessResult, RepoInfo } from "../src/core/types.ts";
import { fakeClient, meta, okRepo, processOptions } from "./helpers.ts";

const repos = Array.from({ length: 20 }, (_, index) => ({
  owner: "o",
  repo: `r${index}`,
  sources: [],
}));
const lossless = (outcome: ProcessResult, total: number): void =>
  assert.equal(
    outcome.results.length + outcome.errors.length + outcome.unprocessed,
    total,
    "discovered = successful + failed + unprocessed",
  );
const limited = (): RepoInfo => ({
  ok: false,
  error: "Rate-limited",
  retry: { kind: "rate-limit", limit: "rate_limit_primary" },
  meta: meta(),
});

test("every repository gets exactly one outcome", async () => {
  const attempts = new Map<string, number>();
  let active = 0;
  let maximum = 0;
  const progress: number[] = [];
  const client = fakeClient({
    fetchRepo: async (_owner, repo) => {
      active += 1;
      maximum = Math.max(maximum, active);
      try {
        const n = (attempts.get(repo) ?? 0) + 1;
        attempts.set(repo, n);
        if (repo === "r0") throw new Error("kaboom");
        if (repo === "r1" && n < 3) return limited(); // retried, then succeeds
        if (repo === "r2") return limited(); // never succeeds
        await new Promise((resolve) => setTimeout(resolve, 0));
        return okRepo();
      } finally {
        active -= 1;
      }
    },
  });
  const outcome = await processRepos(
    repos,
    processOptions({
      client,
      maxWorkers: 4,
      onProgress: (info) => progress.push(info.cur),
    }),
  );
  assert.equal(outcome.results.length, 18);
  assert.equal(outcome.errors.length, 2);
  assert.equal(outcome.unprocessed, 0);
  lossless(outcome, 20);
  assert.ok(maximum <= 4);
  assert.deepEqual(
    progress,
    Array.from({ length: 20 }, (_, i) => i + 1),
  );
  assert.match(outcome.errors[0]?.error ?? "", /Worker error: kaboom/);
  assert.match(outcome.errors[1]?.error ?? "", /retries exhausted/);
  // Deterministic ordering by discovery.
  assert.deepEqual(
    outcome.results.map((record) => record.name),
    repos
      .filter((pair) => pair.repo !== "r0" && pair.repo !== "r2")
      .map((pair) => `${pair.owner}/${pair.repo}`),
  );
});

test("cancellation preserves completed work and empty input is valid", async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = fakeClient({
    fetchRepo: async () => {
      calls += 1;
      if (calls === 3) controller.abort();
      return okRepo();
    },
  });
  const outcome = await processRepos(
    repos,
    processOptions({ client, maxWorkers: 4, signal: controller.signal }),
  );
  assert.equal(outcome.cancelled, true);
  assert.ok(outcome.results.length > 0 && outcome.unprocessed > 0);
  lossless(outcome, repos.length);
  assert.deepEqual(await processRepos([], processOptions({ client })), {
    results: [],
    errors: [],
    cancelled: false,
    unprocessed: 0,
  });
});
