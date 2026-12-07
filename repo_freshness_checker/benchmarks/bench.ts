import { performance } from "node:perf_hooks";
import { summarize } from "../src/classification.ts";
import { parseRepos } from "../src/extraction.ts";
import type { GitHubClient } from "../src/github.ts";
import { processRepos } from "../src/processing.ts";

const now = new Date("2024-06-01T12:00:00Z");
const count = Number(process.argv[2] ?? 10000);
if (!Number.isSafeInteger(count) || count < 1) throw new Error("count must be a positive integer");
const records = Array.from({ length: count }, (_, index) => ({
  name: `owner/repo-${index}`,
  url: `https://github.com/owner/repo-${index}`,
  date: new Date(now.getTime() - (index % 3000) * 86400000),
  archived: index % 31 === 0,
  stars: index,
}));
const markdown = records.map((record) => `https://github.com/${record.name}`).join("\n");
const client: GitHubClient = {
  async checkToken() {
    return {
      ok: true,
      level: "ok",
      login: "benchmark",
      limit: 5000,
      remaining: 5000,
      message: "Valid",
    };
  },
  async fetchRepo() {
    return {
      ok: true,
      pushedAt: now,
      archived: false,
      stars: 1,
      description: "",
      status: 200,
      headers: {},
    };
  },
  async fetchInitial() {
    return { limit: 5000, remaining: 5000, resetTs: now.getTime() / 1000 + 3600 };
  },
};
const cases: Record<string, () => Promise<unknown>> = {
  extraction: async () => parseRepos(markdown),
  classification: async () => summarize(records, [], now),
  processing: () =>
    processRepos(
      Array.from({ length: count }, (_, index) => ({
        owner: `owner-${index % 100}`,
        repo: `repo-${index}`,
      })),
      { token: "", client, maxWorkers: 64, now: () => now.getTime() },
    ),
};

for (const [name, run] of Object.entries(cases)) {
  await run();
  const samples: number[] = [];
  for (let index = 0; index < 5; index += 1) {
    const start = performance.now();
    await run();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(`${name.padEnd(20)} ${(samples[2] ?? 0).toFixed(2)} ms median (${count} repos)`);
}
