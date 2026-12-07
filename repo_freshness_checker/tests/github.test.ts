import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyStatus,
  NativeGitHubClient,
  parseTimestamp,
  rateLimitWait,
  RateLimitCoordinator,
} from "../src/github.ts";

test("parses timestamps and classifies HTTP responses like Python", () => {
  assert.equal(parseTimestamp("2020-01-02T03:04:05Z")?.toISOString(), "2020-01-02T03:04:05.000Z");
  assert.equal(parseTimestamp("2020-02-30T03:04:05Z"), null);
  assert.equal(parseTimestamp(null), null);
  const cases: Array<[number, Record<string, string>, string]> = [
    [200, {}, "ok"],
    [401, {}, "unauthorized"],
    [404, {}, "not_found"],
    [451, {}, "unavailable"],
    [429, {}, "rate_limit"],
    [403, { "X-RateLimit-Remaining": "0" }, "rate_limit_primary"],
    [403, { "Retry-After": "30" }, "rate_limit_secondary"],
    [403, {}, "forbidden"],
    [503, {}, "server_error"],
  ];
  for (const [status, headers, expected] of cases)
    assert.equal(classifyStatus(status, headers), expected);
  assert.equal(rateLimitWait("rate_limit", { "Retry-After": "12" }, 0, 0), 12);
  assert.equal(rateLimitWait("rate_limit_primary", { "X-RateLimit-Reset": "100" }, 0, 0), 102);
  assert.ok(
    rateLimitWait("rate_limit_secondary", {}, 2, 0) >
      rateLimitWait("rate_limit_secondary", {}, 0, 0),
  );
});

test("native client maps success, errors, and token validation", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let response = new Response(
    JSON.stringify({ pushed_at: "2020-01-02T03:04:05Z", archived: true, stargazers_count: 42 }),
    { status: 200 },
  );
  globalThis.fetch = (async () => response) as typeof fetch;
  const client = new NativeGitHubClient("token");
  const repo = await client.fetchRepo("o", "r");
  assert.ok(
    repo.ok &&
      repo.archived &&
      repo.stars === 42 &&
      repo.pushedAt?.toISOString() === "2020-01-02T03:04:05.000Z",
  );
  response = new Response(JSON.stringify({ login: "octocat" }), {
    status: 200,
    headers: { "X-RateLimit-Limit": "5000", "X-RateLimit-Remaining": "4999" },
  });
  const token = await client.checkToken("token");
  assert.ok(token.ok && token.login === "octocat" && token.limit === 5000);
  response = new Response("", { status: 404 });
  const missing = await client.fetchRepo("o", "r");
  assert.ok(!missing.ok && missing.error.includes("deleted"));
  response = new Response("bad", { status: 200 });
  assert.ok(!(await client.fetchRepo("o", "r")).ok);
  response = new Response("", { status: 403, headers: { "X-RateLimit-Remaining": "0" } });
  const rateLimited = await client.fetchRepo("o", "r");
  assert.ok(!rateLimited.ok && rateLimited.rateLimited);
});

test("rate-limit coordinator waits once and honors cancellation", async () => {
  const controller = new AbortController();
  let waits = 0;
  const coordinator = new RateLimitCoordinator(
    controller.signal,
    async () => {
      waits += 1;
    },
    () => 0,
  );
  coordinator.setInitial(5, 100);
  assert.equal(await coordinator.waitUntilReset(), false);
  coordinator.setInitial(0, 100);
  assert.equal(await coordinator.waitUntilReset(), true);
  assert.equal(waits, 1);
  coordinator.setInitial(0, 100);
  controller.abort();
  assert.equal(await coordinator.waitUntilReset(), true);
  assert.equal(waits, 1);
});
