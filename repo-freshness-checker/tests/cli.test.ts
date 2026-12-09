import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { HELP, parseArgs } from "../src/cli/args.ts";
import {
  defaultDependencies,
  runCli,
  type CliDependencies,
} from "../src/cli/main.ts";
import type { ProcessResult } from "../src/core/types.ts";
import { fakeClient, tempDir } from "./helpers.ts";

const now = new Date("2024-06-01T12:00:00Z");
const success: ProcessResult = {
  results: [
    {
      name: "o/active",
      url: "https://github.com/o/active",
      date: now,
      archived: false,
      stars: 3,
      sources: [],
    },
  ],
  errors: [],
  cancelled: false,
  unprocessed: 0,
};
const failure: ProcessResult = {
  results: [],
  errors: [
    { name: "o/dead", url: "https://github.com/o/dead", error: "Timeout" },
  ],
  cancelled: false,
  unprocessed: 0,
};
const deps = (
  directory: string,
  overrides: Partial<CliDependencies> = {},
): CliDependencies => ({
  ...defaultDependencies(),
  paths: {
    directory,
    token: join(directory, "token"),
  },
  clientFactory: () => fakeClient(),
  loadToken: async () => "",
  log: () => {},
  error: () => {},
  now: () => now,
  ...overrides,
});

test("parses the documented syntax and rejects invalid input", () => {
  assert.match(HELP, /--md/);
  const run = parseArgs(["--workers=20", "--output", "report", "a.md"]);
  assert.ok(run.ok && run.value.action === "run");
  assert.deepEqual(
    run.ok && run.value.action === "run" ? run.value.args : null,
    {
      inputs: ["a.md"],
      output: "report",
      format: "md",
      token: null,
      saveToken: false,
      workers: 20,
    },
  );
  const format = (argv: string[]): string => {
    const parsed = parseArgs(argv);
    assert.ok(parsed.ok && parsed.value.action === "run");
    return parsed.ok && parsed.value.action === "run"
      ? parsed.value.args.format
      : "";
  };
  assert.equal(format(["a.md"]), "md");
  assert.equal(format(["--md", "a.md"]), "md");
  assert.equal(format(["--html", "a.md"]), "html");
  assert.equal(format(["--both", "a.md"]), "both");
  assert.deepEqual(parseArgs(["--version"]), {
    ok: true,
    value: { action: "version" },
  });
  assert.deepEqual(parseArgs(["--help"]), {
    ok: true,
    value: { action: "help" },
  });
  for (const argv of [
    ["--md", "--html", "a.md"],
    ["-w", "0", "a.md"],
    ["-w", "99", "a.md"],
    ["--max-age", "6h", "a.md"],
    ["--refresh", "a.md"],
    ["--bogus", "a.md"],
    [],
  ]) {
    const parsed = parseArgs(argv);
    assert.equal(parsed.ok, false, argv.join(" "));
  }
});

test("writes the documented reports and preserves exit codes", async (t) => {
  const directory = await tempDir(t);
  const input = join(directory, "input.md");
  await writeFile(input, "https://github.com/o/active");
  const previousCwd = process.cwd();
  process.chdir(directory);
  t.after(() => process.chdir(previousCwd));

  for (const [flags, expected] of [
    [["--md", input], ["freshness_report.md"]],
    [["--html", input], ["freshness_report.html"]],
    [
      ["--both", input],
      ["freshness_report.md", "freshness_report.html"],
    ],
    [[input], ["freshness_report.md"]],
    [
      ["--both", input, "--output", join(directory, "named.html")],
      ["named.md", "named.html"],
    ],
  ] as [string[], string[]][]) {
    const code = await runCli(
      flags,
      deps(directory, { process: async () => success }),
    );
    assert.equal(code, 0);
    for (const name of expected) await access(join(directory, name));
  }

  assert.equal(
    await runCli([input, "--output", join(directory, "failed")], {
      ...deps(directory),
      process: async () => failure,
    }),
    1,
  );
  assert.equal(
    await runCli([input, "--output", join(directory, "cancelled")], {
      ...deps(directory),
      process: async () => ({
        results: [],
        errors: [],
        cancelled: true,
        unprocessed: 1,
      }),
    }),
    130,
  );
  assert.equal(await runCli(["--bogus", input], deps(directory)), 2);
  const empty = join(directory, "empty.md");
  await writeFile(empty, "nothing");
  assert.equal(await runCli([empty], deps(directory)), 0);
});

test("tokens and SIGINT behave as documented", async (t) => {
  const directory = await tempDir(t);
  const input = join(directory, "input.md");
  await writeFile(input, "https://github.com/o/active");
  const empty = join(directory, "empty.md");
  await writeFile(empty, "nothing");

  // Rejected token -> exit 2.
  const rejected = fakeClient({
    checkToken: async () => ({
      ok: false,
      level: "error",
      login: null,
      limit: null,
      remaining: null,
      resetTs: null,
      message: "Token rejected",
    }),
  });
  assert.equal(
    await runCli([input, "-t", "bad"], {
      ...deps(directory),
      clientFactory: () => rejected,
    }),
    2,
  );

  // Valid token is saved on request; saved token is loaded when none is given.
  let saved = "";
  let usedToken = "";
  const accepted = fakeClient({
    checkToken: async () => ({
      ok: true,
      level: "ok",
      login: "octocat",
      limit: 5000,
      remaining: 4999,
      resetTs: 0,
      message: "Valid",
    }),
  });
  assert.equal(
    await runCli([empty, "-t", "good", "--save-token"], {
      ...deps(directory),
      clientFactory: () => accepted,
      saveToken: async (token) => {
        saved = token;
      },
    }),
    0,
  );
  assert.equal(saved, "good");
  assert.equal(
    await runCli([empty], {
      ...deps(directory),
      clientFactory: (token) => {
        usedToken = token;
        return accepted;
      },
      loadToken: async () => "saved-secret",
    }),
    0,
  );
  assert.equal(usedToken, "saved-secret");

  // SIGINT before work starts: exit 130, partial report still written.
  let processed = false;
  const code = await runCli([input, "-o", join(directory, "early-cancel")], {
    ...deps(directory),
    stdout: { isTTY: false, write: () => true },
    installSignalHandler: (interrupt) => {
      interrupt();
      return () => {};
    },
    process: async () => {
      processed = true;
      return success;
    },
  });
  assert.equal(code, 130);
  assert.equal(processed, false);
  assert.match(
    await readFile(join(directory, "early-cancel.md"), "utf8"),
    /Incomplete report/,
  );
});

test("multiple input directories are merged and warnings are reported", async (t) => {
  const directory = await tempDir(t);
  const dirA = join(directory, "a");
  const dirB = join(directory, "b");
  await mkdir(dirA);
  await mkdir(dirB);
  await writeFile(
    join(dirA, "a.md"),
    "https://github.com/o/shared\nhttps://github.com/o/one",
  );
  await writeFile(
    join(dirB, "b.md"),
    "https://github.com/o/shared\nhttps://github.com/o/two",
  );
  let discovered: string[] = [];
  const logs: string[] = [];
  const code = await runCli(
    [
      dirA,
      dirB,
      join(directory, "missing"),
      "--md",
      "-o",
      join(directory, "m"),
    ],
    {
      ...deps(directory),
      log: (message) => logs.push(message),
      error: (message) => logs.push(message),
      process: async (repos) => {
        discovered = repos.map((pair) => pair.repo).sort();
        return success;
      },
    },
  );
  assert.equal(code, 0);
  assert.deepEqual(discovered, ["one", "shared", "two"]);
  assert.ok(logs.some((line) => line.includes("Warning: Cannot access input")));
});
