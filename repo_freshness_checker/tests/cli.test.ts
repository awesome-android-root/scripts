import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs, runCli } from "../src/cli.ts";
import type { ProcessResult } from "../src/types.ts";
import { fakeClient, tempDir } from "./helpers.ts";

const now = new Date("2024-06-01T12:00:00Z");
const success: ProcessResult = {
  results: [
    { name: "o/active", url: "https://github.com/o/active", date: now, archived: false, stars: 3 },
  ],
  errors: [],
  cancelled: false,
};
const failure: ProcessResult = {
  results: [],
  errors: [{ name: "o/dead", url: "https://github.com/o/dead", error: "Timeout" }],
  cancelled: false,
};

test("parses options and rejects invalid values", () => {
  assert.deepEqual(parseArgs(["--workers=2", "--format=both", "a.md"]), {
    action: "run",
    args: {
      inputs: ["a.md"],
      output: "freshness_report",
      format: "both",
      token: null,
      saveToken: false,
      workers: 2,
    },
  });
  assert.throws(() => parseArgs(["-w", "0", "a.md"]), /at least 1/);
  assert.throws(() => parseArgs(["-f", "xml", "a.md"]), /Invalid format/);
  assert.throws(() => parseArgs(["--unknown", "a.md"]), /Unknown option/);
});

test("runs each report format and preserves exit codes", async (t) => {
  const directory = await tempDir(t),
    input = join(directory, "input.md");
  await writeFile(input, "https://github.com/o/active");
  for (const format of ["md", "html", "both"] as const) {
    const output = join(directory, `report-${format}`);
    const code = await runCli([input, "-o", output, "-f", format], {
      clientFactory: () => fakeClient(),
      loadToken: async () => "",
      process: async () => success,
      log: () => {},
      error: () => {},
    });
    assert.equal(code, 0);
    await access(format === "html" ? `${output}.html` : `${output}.md`);
    if (format === "both") await access(`${output}.html`);
  }
  const base = {
    clientFactory: () => fakeClient(),
    loadToken: async () => "",
    log: () => {},
    error: () => {},
  };
  assert.equal(
    await runCli([input, "-o", join(directory, "failed")], {
      ...base,
      process: async () => failure,
    }),
    1,
  );
  assert.equal(
    await runCli([input, "-o", join(directory, "cancelled")], {
      ...base,
      process: async () => ({ results: [], errors: [], cancelled: true }),
    }),
    130,
  );
  assert.equal(await runCli(["-w", "0", input], base), 2);
  const empty = join(directory, "empty.md");
  await writeFile(empty, "nothing");
  assert.equal(await runCli(["-t", "", empty], base), 0);
  let interrupted = false,
    processed = false,
    output = "";
  const cancelled = await runCli([input, "-o", join(directory, "early-cancel")], {
    ...base,
    isTTY: true,
    stdout: {
      isTTY: true,
      write: (value: string) => {
        output += value;
        return true;
      },
    },
    installSignalHandler: (interrupt) => {
      interrupted = true;
      interrupt();
      return () => {};
    },
    process: async () => {
      processed = true;
      return success;
    },
  });
  assert.equal(interrupted, true);
  assert.equal(processed, false);
  assert.equal(cancelled, 130);
  assert.equal(output, "");
  assert.equal(
    await runCli([input], { ...base, isTTY: true, stdout: { isTTY: true, write: () => true } }),
    0,
  );
});

test("rejects bad tokens, saves valid tokens, and handles empty input", async (t) => {
  const directory = await tempDir(t),
    input = join(directory, "input.md"),
    empty = join(directory, "empty.md");
  await writeFile(input, "https://github.com/o/active");
  await writeFile(empty, "nothing");
  const rejected = fakeClient({
    checkToken: async () => ({
      ok: false,
      level: "error",
      login: null,
      limit: null,
      remaining: null,
      message: "Token rejected",
    }),
  });
  assert.equal(
    await runCli([input, "-t", "bad"], {
      clientFactory: () => rejected,
      log: () => {},
      error: () => {},
    }),
    2,
  );
  let saved = "";
  const accepted = fakeClient({
    checkToken: async () => ({
      ok: true,
      level: "ok",
      login: "octocat",
      limit: 5000,
      remaining: 4999,
      message: "Valid",
    }),
  });
  assert.equal(
    await runCli([empty, "-t", "good", "--save-token"], {
      clientFactory: () => accepted,
      saveToken: async (token) => {
        saved = token;
      },
      process: async () => {
        throw new Error("should not run");
      },
      log: () => {},
      error: () => {},
    }),
    0,
  );
  assert.equal(saved, "good");
});
