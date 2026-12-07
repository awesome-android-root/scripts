import assert from "node:assert/strict";
import { test } from "node:test";
import { processRepos } from "../src/processing.ts";
import type { GitHubClient } from "../src/github.ts";
import type { RepoInfo } from "../src/types.ts";
import { fakeClient } from "./helpers.ts";

const ok = (): RepoInfo => ({
  ok: true,
  pushedAt: new Date("2024-06-01T00:00:00Z"),
  archived: false,
  stars: 1,
  description: "",
  status: 200,
  headers: {},
});
const limited = (): RepoInfo => ({
  ok: false,
  error: "Rate-limited",
  rateLimited: true,
  rateLimitKind: "rate_limit_primary",
  status: 403,
  headers: { "Retry-After": "0" },
});
const repos = Array.from({ length: 20 }, (_, index) => ({ owner: "o", repo: `r${index}` }));

test("aggregates results and bounds concurrency", async () => {
  let active = 0,
    maximum = 0;
  const client = fakeClient({
    fetchRepo: async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 0));
      active -= 1;
      return ok();
    },
  });
  const outcome = await processRepos(repos, {
    token: "",
    client,
    maxWorkers: 4,
    sleep: async () => {},
  });
  assert.equal(outcome.results.length, 20);
  assert.equal(outcome.errors.length, 0);
  assert.ok(maximum <= 4);
});

test("retries rate limits and isolates worker exceptions", async () => {
  let calls = 0;
  const retryClient = fakeClient({ fetchRepo: async () => (++calls <= 2 ? limited() : ok()) });
  const retried = await processRepos([{ owner: "o", repo: "r" }], {
    token: "",
    client: retryClient,
    maxWorkers: 1,
    sleep: async () => {},
  });
  assert.equal(retried.results.length, 1);
  assert.equal(calls, 3);
  const failedClient = fakeClient({ fetchRepo: async () => limited() });
  const failed = await processRepos([{ owner: "o", repo: "r" }], {
    token: "",
    client: failedClient,
    maxWorkers: 1,
    sleep: async () => {},
  });
  assert.equal(failed.errors.length, 1);
  assert.match(failed.errors[0]?.error ?? "", /retries exhausted/);
  const mixed: GitHubClient = fakeClient({
    fetchRepo: async (_owner, repo) => {
      if (repo === "boom") throw new Error("kaboom");
      return ok();
    },
  });
  const isolated = await processRepos(
    [
      { owner: "o", repo: "ok1" },
      { owner: "o", repo: "boom" },
      { owner: "o", repo: "ok2" },
    ],
    { token: "", client: mixed, maxWorkers: 2 },
  );
  assert.deepEqual(isolated.results.map((record) => record.name).sort(), ["o/ok1", "o/ok2"]);
  assert.equal(isolated.cancelled, false);
});

test("cancellation preserves completed work and empty input is valid", async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = fakeClient({
    fetchRepo: async () => {
      calls += 1;
      if (calls === 3) controller.abort();
      return ok();
    },
  });
  const outcome = await processRepos(repos, {
    token: "",
    client,
    maxWorkers: 4,
    signal: controller.signal,
  });
  assert.equal(outcome.cancelled, true);
  assert.ok(outcome.results.length > 0 && outcome.results.length < repos.length);
  assert.deepEqual(await processRepos([], { token: "", client }), {
    results: [],
    errors: [],
    cancelled: false,
  });
});
