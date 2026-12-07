import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parseGuiConfig, loadGuiConfig, saveGuiConfig } from "../src/preferences.ts";
import { clearSavedToken, loadToken, saveToken } from "../src/tokens.ts";
import type { ConfigPaths } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

const paths = (directory: string): ConfigPaths => ({
  directory,
  token: join(directory, "token"),
  gui: join(directory, "gui.json"),
});

test("parses malformed and partial GUI configuration safely", () => {
  assert.deepEqual(parseGuiConfig("bad"), {
    lastInput: [],
    lastOutput: "freshness_report.md",
    lastWorkers: 15,
    lastFormat: "both",
  });
  assert.deepEqual(
    parseGuiConfig(
      JSON.stringify({
        last_input: "a.md",
        last_output: "",
        last_workers: 999,
        last_format: "bad",
      }),
    ),
    { lastInput: ["a.md"], lastOutput: "freshness_report.md", lastWorkers: 50, lastFormat: "both" },
  );
});

test("persists configuration and tokens with restrictive permissions", async (t) => {
  const directory = await tempDir(t),
    configPaths = paths(directory);
  await saveGuiConfig(
    { lastInput: ["a.md"], lastOutput: "report", lastWorkers: 4, lastFormat: "html" },
    configPaths,
  );
  assert.deepEqual(await loadGuiConfig(configPaths), {
    lastInput: ["a.md"],
    lastOutput: "report",
    lastWorkers: 4,
    lastFormat: "html",
  });
  await saveToken("  secret  ", configPaths);
  assert.equal(await readFile(configPaths.token, "utf8"), "secret");
  if (process.platform !== "win32")
    assert.equal((await stat(configPaths.token)).mode & 0o777, 0o600);
  const previous = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "environment";
  assert.equal(await loadToken(configPaths), "secret");
  await clearSavedToken(configPaths);
  assert.equal(await loadToken(configPaths), "environment");
  if (previous === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = previous;
  await writeFile(configPaths.gui, "bad");
  assert.deepEqual(await loadGuiConfig(configPaths), {
    lastInput: [],
    lastOutput: "freshness_report.md",
    lastWorkers: 15,
    lastFormat: "both",
  });
});

test("interruptible sleep resolves immediately for zero delays and cancellation", async () => {
  const { sleep } = await import("../src/time.ts");
  const controller = new AbortController();
  controller.abort();
  const started = performance.now();
  await sleep(0);
  await sleep(3600, controller.signal);
  assert.ok(performance.now() - started < 100);
});
