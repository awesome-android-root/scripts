import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyStatus,
  makeGitHubClient,
  parseTimestamp,
  rateLimitWait,
  RateLimitCoordinator,
} from "../src/core/github.ts";
import type { RepoFailure, ResponseMeta } from "../src/core/types.ts";
import { meta } from "./helpers.ts";

test("classification and wait times follow real response signals", () => {
  assert.ok(parseTimestamp("2020-01-02T03:04:05Z"));
  assert.equal(parseTimestamp("2020-02-30T03:04:05Z"), null);
  const cases: Array<[number, ResponseMeta, string, string | undefined]> = [
    [200, meta(), "ok", undefined],
    [401, meta(), "unauthorized", undefined],
    [404, meta(), "not_found", undefined],
    [451, meta(), "unavailable", undefined],
    [429, meta(), "rate_limit", undefined],
    [403, meta({ rateLimitRemaining: "0" }), "rate_limit_primary", undefined],
    [403, meta({ retryAfter: "30" }), "rate_limit_secondary", undefined],
    [
      403,
      meta(),
      "rate_limit_secondary",
      "You have exceeded a secondary rate limit",
    ],
    [
      403,
      meta(),
      "rate_limit_secondary",
      "Abuse detection mechanism triggered",
    ],
    // X-RateLimit-Reset alone is NOT a secondary rate limit.
    [403, meta({ rateLimitReset: "1700000000" }), "forbidden", undefined],
    [403, meta(), "forbidden", "Resource not accessible by integration"],
    [503, meta(), "server_error", undefined],
    [422, meta(), "other_error", undefined],
  ];
  for (const [status, headers, expected, message] of cases)
    assert.equal(
      classifyStatus(status, headers, message),
      expected,
      `${status} ${message ?? ""}`,
    );

  assert.equal(
    rateLimitWait("rate_limit", meta({ retryAfter: "12" }), 0, 0),
    12,
  );
  assert.equal(
    rateLimitWait("rate_limit_primary", meta({ rateLimitReset: "100" }), 0, 0),
    102,
  );
  assert.ok(
    rateLimitWait("rate_limit_secondary", meta(), 2, 0) >
      rateLimitWait("rate_limit_secondary", meta(), 0, 0),
  );
});

test("client maps success and failure responses", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const client = makeGitHubClient("token");
  const seen: Array<Array<[string, string]>> = [];
  let response: Response = new Response(
    JSON.stringify({
      pushed_at: "2020-01-02T03:04:05Z",
      archived: true,
      stargazers_count: 42,
    }),
    { status: 200 },
  );
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    seen.push((init?.headers ?? []) as Array<[string, string]>);
    return response;
  }) as typeof fetch;

  const repo = await client.fetchRepo("o", "r");
  assert.ok(
    repo.ok &&
      repo.archived &&
      repo.stars === 42 &&
      repo.pushedAt?.toISOString() === "2020-01-02T03:04:05.000Z",
  );
  // Nothing is conditional: no If-None-Match header is ever sent.
  assert.equal(
    seen.at(-1)?.find(([key]) => key.toLowerCase() === "if-none-match")?.[1],
    undefined,
  );

  const fetchFail = async (value: Response): Promise<RepoFailure> => {
    response = value;
    const result = await client.fetchRepo("o", "r");
    assert.ok(!result.ok);
    return result;
  };
  assert.ok(
    (await fetchFail(new Response("", { status: 404 }))).error.includes(
      "deleted",
    ),
  );
  assert.equal(
    (await fetchFail(new Response("", { status: 401 }))).retry,
    undefined,
  );
  assert.equal(
    (
      await fetchFail(
        new Response("f", {
          status: 403,
          headers: { "X-RateLimit-Reset": "1700000000" },
        }),
      )
    ).retry,
    undefined,
  );
  assert.equal(
    (
      await fetchFail(
        new Response(
          JSON.stringify({
            message: "You have exceeded a secondary rate limit",
          }),
          { status: 403 },
        ),
      )
    ).retry?.kind,
    "rate-limit",
  );
  assert.equal(
    (await fetchFail(new Response("", { status: 429 }))).retry?.kind,
    "rate-limit",
  );
  assert.deepEqual((await fetchFail(new Response("", { status: 503 }))).retry, {
    kind: "transient",
  });

  globalThis.fetch = (async () => {
    const error = new Error("operation timed out");
    error.name = "TimeoutError";
    throw error;
  }) as typeof fetch;
  const timedOut = await client.fetchRepo("o", "r");
  assert.ok(
    !timedOut.ok &&
      timedOut.error === "Timeout" &&
      timedOut.retry?.kind === "transient",
  );

  const controller = new AbortController();
  controller.abort();
  globalThis.fetch = (async () => {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  }) as typeof fetch;
  const cancelled = await client.fetchRepo("o", "r", controller.signal);
  assert.ok(
    !cancelled.ok &&
      cancelled.error === "Cancelled" &&
      cancelled.retry === undefined,
  );
});

test("token checks and the shared rate-limit coordinator", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const client = makeGitHubClient("");
  const anonymous = await client.checkToken("");
  assert.ok(!anonymous.ok && anonymous.limit === 60);
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ login: "octocat" }), {
      status: 200,
      headers: { "X-RateLimit-Limit": "5000", "X-RateLimit-Remaining": "4999" },
    })) as typeof fetch;
  const valid = await client.checkToken("t");
  assert.ok(valid.ok && valid.login === "octocat" && valid.remaining === 4999);
  globalThis.fetch = (async () =>
    new Response("", { status: 401 })) as typeof fetch;
  assert.ok(!(await client.checkToken("bad")).ok);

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
  await coordinator.waitUntilReset(null);
  assert.equal(waits, 0);
  coordinator.setInitial(0, 100);
  await coordinator.waitUntilReset(null);
  assert.equal(waits, 1);
  coordinator.noteResponse(meta({ rateLimitRemaining: "1" }));
  await coordinator.waitUntilReset(null);
  assert.equal(waits, 1);
});
