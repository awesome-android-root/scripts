import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { TuiModel } from "../src/tui-model.ts";
import type { CheckRecord, ConfigPaths, RepoRecord, TokenInfo } from "../src/types.ts";
import { fakeClient, tempDir } from "./helpers.ts";

const now = new Date("2024-06-01T12:00:00Z");
const paths = (directory: string): ConfigPaths => ({
  directory,
  token: join(directory, "token"),
  gui: join(directory, "gui.json"),
});
const config = {
  lastInput: [] as string[],
  lastOutput: "freshness_report.md",
  lastWorkers: 15,
  lastFormat: "both" as const,
};
const record = (name: string, days: number): RepoRecord => ({
  name,
  url: `https://github.com/${name}`,
  date: new Date(now.getTime() - days * 86_400_000),
  archived: false,
  stars: 1,
});

test("loads inputs, filters and sorts results, and clamps selection", async (t) => {
  const directory = await tempDir(t),
    input = join(directory, "input.md");
  await writeFile(input, "https://github.com/o/active");
  const model = await TuiModel.create({
    paths: paths(directory),
    now: () => now,
    clientFactory: () =>
      fakeClient({
        checkToken: async () => ({
          ok: true,
          level: "ok",
          login: "octocat",
          limit: 5000,
          remaining: 4999,
          message: "Valid",
        }),
      }),
    loadConfig: async () => ({ ...config, lastInput: [input] }),
    loadToken: async () => "",
    saveConfig: async () => {},
  });
  assert.deepEqual(model.inputPaths, [input]);
  const records: CheckRecord[] = [
    record("o/old", 2000),
    record("o/new", 1),
    { name: "o/error", url: "https://github.com/o/error", error: "Timeout" },
  ];
  model.records = records;
  model.results = records.filter((item): item is RepoRecord => !("error" in item));
  model.errors = records.filter((item) => "error" in item) as Extract<
    CheckRecord,
    { error: string }
  >[];
  assert.deepEqual(
    model.getRows().map((row) => row.record.name),
    ["o/old", "o/new", "o/error"],
  );
  model.setQuery("timeout");
  assert.equal(model.getRows().length, 1);
  assert.equal(model.selectedUrl, "https://github.com/o/error");
  model.clearFilters();
  model.setFilter("Active");
  assert.deepEqual(
    model.getRows().map((row) => row.record.name),
    ["o/new"],
  );
  model.selectedRow = 99;
  assert.equal(model.selectedUrl, "https://github.com/o/new");
});

test("redacts tokens, timestamps logs, and confirms dangerous actions", async (t) => {
  const directory = await tempDir(t),
    input = join(directory, "input.md");
  await writeFile(input, "https://github.com/o/active");
  let cleared = false;
  const model = await TuiModel.create({
    paths: paths(directory),
    now: () => now,
    clientFactory: () =>
      fakeClient({
        checkToken: async () => ({
          ok: true,
          level: "ok",
          login: "octocat",
          limit: 5000,
          remaining: 4999,
          message: "Valid",
        }),
      }),
    loadConfig: async () => ({ ...config, lastInput: [input] }),
    loadToken: async () => "ghp_secret",
    saveConfig: async () => {},
    clearSavedToken: async () => {
      cleared = true;
    },
    process: async (_repos, options) => {
      options.onLog?.("Worker saw ghp_secret");
      options.onResult?.(record("o/active", 1));
      return { results: [record("o/active", 1)], errors: [], cancelled: false };
    },
    writeReports: async () => {},
  });
  await model.start();
  assert.ok(model.logs.some((line) => /^\d{2}:\d{2}:\d{2} INFO/.test(line)));
  assert.ok(model.logs.every((line) => !line.includes("ghp_secret")));
  assert.ok(model.logs.some((line) => line.includes("***")));
  model.requestConfirmation("clear-token");
  assert.equal(model.confirmation, "clear-token");
  await model.confirm();
  assert.equal(cleared, true);
  assert.equal(model.tokenDraft, "");
  model.requestConfirmation("reset-config");
  await model.confirm();
  assert.equal(model.output, "freshness_report.md");
  assert.equal(model.workersDraft, "15");
});

test("ignores stale token verification and survives verification errors", async () => {
  let resolve: ((info: TokenInfo) => void) | undefined;
  const model = await TuiModel.create({
    paths: paths("/tmp/unused-rfc"),
    loadConfig: async () => config,
    loadToken: async () => "old",
    saveConfig: async () => {},
    clientFactory: () =>
      fakeClient({
        checkToken: () =>
          new Promise<TokenInfo>((done) => {
            resolve = done;
          }),
      }),
  });
  const pending = model.verifyToken();
  model.setToken("new");
  resolve?.({
    ok: true,
    level: "ok",
    login: "octocat",
    limit: 5000,
    remaining: 4999,
    message: "Valid",
  });
  await pending;
  assert.equal(model.tokenInfo, null);
  const failing = await TuiModel.create({
    paths: paths("/tmp/unused-rfc"),
    loadConfig: async () => config,
    loadToken: async () => "bad",
    saveConfig: async () => {},
    clientFactory: () =>
      fakeClient({
        checkToken: async () => {
          throw new Error("offline");
        },
      }),
  });
  const info = await failing.verifyToken();
  assert.equal(info?.ok, false);
  assert.match(info?.message ?? "", /offline/);
});
