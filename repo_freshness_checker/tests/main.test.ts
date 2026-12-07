import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

const entry = new URL("../src/main.ts", import.meta.url);
const bun = process.execPath;
const run = (args: readonly string[], env: NodeJS.ProcessEnv = {}) =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(bun, [entry.pathname, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (data: Buffer) => {
      stdout += data;
    });
    child.stderr.on("data", (data: Buffer) => {
      stderr += data;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });

test("entrypoint dispatches version, help, and argument errors", async () => {
  assert.equal((await run(["--version"])).stdout.trim(), "2.5.0");
  assert.match((await run(["--help"])).stdout, /Usage: repo-freshness-checker/);
  assert.equal((await run(["--workers", "0", "input.md"])).code, 2);
});
