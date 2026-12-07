import assert from "node:assert/strict";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parseGuiConfig, loadGuiConfig, saveGuiConfig } from "../src/preferences.ts";
import { loadToken, saveToken } from "../src/tokens.ts";
import type { ConfigPaths } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

const paths = (directory: string): ConfigPaths => ({
  directory,
  token: join(directory, "token"),
  gui: join(directory, "gui.json"),
});

test("parses malformed and partial GUI configuration safely", () => {
  assert.deepEqual(parseGuiConfig("bad"), {
    lastFilename: "freshness_report",
    lastWorkers: 15,
    lastFormat: "both",
  });
  assert.deepEqual(
    parseGuiConfig(
      JSON.stringify({
        last_output: "",
        last_workers: 999,
        last_format: "bad",
      }),
    ),
    { lastFilename: "freshness_report", lastWorkers: 50, lastFormat: "both" },
  );
  assert.deepEqual(
    parseGuiConfig(JSON.stringify({ last_output: "/old/path/report.md" })).lastFilename,
    "report",
  );
});

test("persists configuration and tokens with restrictive permissions", async (t) => {
  const directory = await tempDir(t),
    configPaths = paths(directory);
  await saveGuiConfig({ lastFilename: "report", lastWorkers: 4, lastFormat: "html" }, configPaths);
  assert.deepEqual(await loadGuiConfig(configPaths), {
    lastFilename: "report",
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
  await rm(configPaths.token);
  assert.equal(await loadToken(configPaths), "environment");
  if (previous === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = previous;
  await writeFile(configPaths.gui, "bad");
  assert.deepEqual(await loadGuiConfig(configPaths), {
    lastFilename: "freshness_report",
    lastWorkers: 15,
    lastFormat: "both",
  });
});
