/**
 * In-process benchmarks: extraction, classification, processing (mock GitHub
 * client - no network). Deterministic fixtures, warmup
 * plus 5 measured iterations, medians and p95. Run: bun benchmarks/bench.ts
 */
import { writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { summarize } from "../src/core/classification.ts";
import { parseRepos } from "../src/core/extraction.ts";
import type { GitHubClient } from "../src/core/github.ts";
import { processRepos, type ProcessOptions } from "../src/core/processing.ts";
import type { RepoPair, RepoRecord } from "../src/core/types.ts";

const ITERATIONS = 5;
const stats = (samples: number[]): string => {
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const p95 =
    sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ??
    0;
  return `median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms`;
};
async function measure(
  name: string,
  run: () => Promise<unknown> | unknown,
): Promise<string> {
  await run();
  const samples: number[] = [];
  for (let i = 0; i < ITERATIONS; i += 1) {
    const start = performance.now();
    await run();
    samples.push(performance.now() - start);
  }
  return `${name.padEnd(28)} ${stats(samples)}`;
}

// Deterministic fixtures -----------------------------------------------------
const now = new Date("2026-06-01T12:00:00Z");
function markdownFor(count: number): string {
  const lines: string[] = [];
  for (let i = 0; i < count; i += 1) {
    lines.push(`- https://github.com/owner-${i % 200}/repo-${i}`);
    if (i % 12 === 0)
      lines.push(`- https://github.com/owner-${i % 200}/repo-${i}.git`); // duplicate
    if (i % 40 === 0) lines.push("- https://github.com/settings/profile"); // not a repo
    if (i % 40 === 1) lines.push("- https://example.com/owner/repo"); // not GitHub
  }
  return lines.join("\n");
}
const records = (count: number): RepoRecord[] =>
  Array.from({ length: count }, (_, i) => ({
    name: `owner-${i % 200}/repo-${i}`,
    url: `https://github.com/owner-${i % 200}/repo-${i}`,
    date: new Date(now.getTime() - (i % 3000) * 86_400_000),
    archived: i % 31 === 0,
    stars: i,
    sources: [],
  }));
const pairs = (count: number): RepoPair[] =>
  Array.from({ length: count }, (_, i) => ({
    owner: `owner-${i % 200}`,
    repo: `repo-${i}`,
    sources: [],
  }));

const emptyMeta = {
  retryAfter: null,
  rateLimitLimit: null,
  rateLimitRemaining: null,
  rateLimitReset: null,
};

const engineDefaults = (): ProcessOptions => ({
  client: mockClient(0),
  maxWorkers: 15,
  maxRetries: 3,
  sleep: async () => {},
  now: () => now.getTime(),
  signal: null,
  onLog: () => {},
  onProgress: () => {},
  initialRate: null,
});

function mockClient(
  latencyMs: number,
  failEvery = 0,
): GitHubClient & { calls: number } {
  const client = {
    calls: 0,
    async checkToken() {
      return {
        ok: true as const,
        level: "ok" as const,
        login: "bench",
        limit: 5000,
        remaining: 5000,
        resetTs: 0,
        message: "Valid",
      };
    },
    async fetchRepo(_owner: string, _repo: string) {
      client.calls += 1;
      if (latencyMs > 0)
        await new Promise((resolve) => setTimeout(resolve, latencyMs));
      if (failEvery && client.calls % failEvery === 0)
        return {
          ok: false as const,
          error: "Server error",
          meta: emptyMeta,
          retry: { kind: "transient" as const },
        };
      return {
        ok: true as const,
        pushedAt: now,
        archived: false,
        stars: 1,
        meta: emptyMeta,
      };
    },
  };
  return client;
}

const rows: string[] = ["scenario,value,unit"];
const record = (scenario: string, value: number, unit: string): void => {
  rows.push(`${scenario},${value.toFixed(2)},${unit}`);
  console.log(`  ${scenario.padEnd(34)} ${value.toFixed(2)} ${unit}`);
};

console.log("Benchmark B - extraction and deduplication");
for (const count of [100, 1_000, 10_000]) {
  const text = markdownFor(count);
  const line = await measure(`${count} repos`, () => parseRepos(text));
  console.log(`  ${line}`);
  const ms = Number(line.match(/median ([\d.]+)/)?.[1] ?? 0);
  record(`extraction-${count}`, ms, "ms");
}

console.log("Benchmark C - classification and report preparation");
for (const count of [1_000, 10_000, 100_000]) {
  const data = records(count);
  const line = await measure(`${count} records`, () =>
    summarize(data, [], now),
  );
  console.log(`  ${line}`);
  const ms = Number(line.match(/median ([\d.]+)/)?.[1] ?? 0);
  record(`classification-${count}`, ms, "ms");
}

console.log("Benchmark D - processing engine (mock client, 1ms latency)");
{
  const size = 1_000;
  let maxConcurrent = 0;
  const line = await measure(`${size} repos, 15 workers`, async () => {
    let active = 0;
    const inner = mockClient(1);
    const outcome = await processRepos(pairs(size), {
      ...engineDefaults(),
      client: {
        checkToken: inner.checkToken,
        fetchRepo: async (
          o: string,
          r: string,
          signal?: AbortSignal | null,
        ) => {
          active += 1;
          maxConcurrent = Math.max(maxConcurrent, active);
          const value = await inner.fetchRepo(o, r, signal);
          active -= 1;
          return value;
        },
      },
    });
    if (outcome.results.length !== size) throw new Error("lost outcomes");
  });
  console.log(`  ${line}`);
  const ms = Number(line.match(/median ([\d.]+)/)?.[1] ?? 0);
  record("processing-1000", ms, "ms");
  record("processing-throughput", (size / ms) * 1000, "repos/s");
  record("processing-max-concurrent", maxConcurrent, "ops");

  // Retry overhead: every 10th call fails transiently and succeeds on retry.
  const retryClient = mockClient(0, 10);
  const retryLine = await measure(
    `${size} repos, 10% transient failures`,
    async () => {
      retryClient.calls = 0;
      const outcome = await processRepos(pairs(size), {
        ...engineDefaults(),
        client: retryClient,
      });
      if (outcome.results.length !== size) throw new Error("lost outcomes");
    },
  );
  console.log(`  ${retryLine}`);
  record(
    "processing-retries",
    Number(retryLine.match(/median ([\d.]+)/)?.[1] ?? 0),
    "ms",
  );

  // Cancellation overhead: abort after ~half the work.
  const cancelLine = await measure(
    `${size} repos, cancelled at 50%`,
    async () => {
      const controller = new AbortController();
      let calls = 0;
      const inner = mockClient(0);
      await processRepos(pairs(size), {
        ...engineDefaults(),
        client: {
          checkToken: inner.checkToken,
          fetchRepo: async (
            o: string,
            r: string,
            signal?: AbortSignal | null,
          ) => {
            calls += 1;
            if (calls >= size / 2) controller.abort();
            return inner.fetchRepo(o, r, signal);
          },
        },
        signal: controller.signal,
      });
    },
  );
  console.log(`  ${cancelLine}`);
  record(
    "processing-cancel",
    Number(cancelLine.match(/median ([\d.]+)/)?.[1] ?? 0),
    "ms",
  );
}

await writeFile("benchmarks/results.csv", `${rows.join("\n")}\n`);
console.log("\nWrote benchmarks/results.csv");
