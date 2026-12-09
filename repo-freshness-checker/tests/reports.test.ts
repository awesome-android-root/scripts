import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { bucketForDays, statusLabel } from "../src/core/classification.ts";
import { generateHtmlReport } from "../src/reports/html.ts";
import {
  generateMarkdownReport,
  renderMarkdownReport,
} from "../src/reports/markdown.ts";
import { resolveOutputPaths } from "../src/reports/writer.ts";
import type { RepoRecord } from "../src/core/types.ts";
import { tempDir } from "./helpers.ts";

const now = new Date("2024-06-01T12:00:00Z");
const record = (
  name: string,
  days: number | null,
  archived = false,
): RepoRecord => ({
  name,
  url: `https://github.com/${name}`,
  date: days === null ? null : new Date(now.getTime() - days * 86_400_000),
  archived,
  stars: 3,
  sources: [],
});

test("Markdown report: buckets, grouping, incomplete accounting", () => {
  // Freshness boundaries and labels.
  assert.equal(bucketForDays(365), "active");
  assert.equal(bucketForDays(366), "aging");
  assert.equal(bucketForDays(1096), "old");
  assert.equal(bucketForDays(1826), "stale");
  assert.equal(statusLabel(null, false), "Unknown");

  const markdown = renderMarkdownReport(
    [
      record("o/active", 10),
      record("o/unknown", null),
      record("o/fresh", 20),
      record("o/weekly", 30),
      record("o/aging", 500),
      record("o/stale", 6 * 365),
      record("o/archived", 1, true),
      record("o/old", 4 * 365),
    ],
    [{ name: "o/dead", url: "https://github.com/o/dead", error: "Timeout" }],
    { now, cancelled: true, total: 10 },
  );
  const names = [...markdown.matchAll(/^\|\s*\d+\s+\|\s*\[([^\]]+)\]\(/gm)].map(
    (m) => m[1] ?? "",
  );
  assert.deepEqual(names.slice(0, 4), [
    "o/old",
    "o/archived",
    "o/stale",
    "o/aging",
  ]);
  for (const token of ["Incomplete report", "9 of 10", "1 unprocessed"])
    assert.ok(markdown.includes(token), token);
  assert.ok(!/[—–·×📊🟢🟡🟠🔴📦❓⚠️⭐]/u.test(markdown));

  assert.deepEqual(resolveOutputPaths("report.html", "both"), [
    "report.md",
    "report.html",
  ]);
  assert.deepEqual(resolveOutputPaths("", "md"), ["freshness_report.md"]);
});

test("HTML report is self-contained, XSS-safe, and written atomically", async (t) => {
  const directory = await tempDir(t);
  const path = join(directory, "report.html");
  await generateHtmlReport(
    [record("<img src=x onerror=alert(1)>", 10)],
    [
      {
        name: "o/<b>bad</b>",
        url: "https://github.com/o/bad",
        error: "<script>alert(1)</script>",
      },
    ],
    path,
    { now },
  );
  const html = await readFile(path, "utf8");
  assert.ok(html.includes("window.__ROWS__") && html.includes("textContent"));
  assert.ok(html.includes("aria-sort") && html.includes("Unreachable"));
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes('src="http'));
  assert.ok(!html.replaceAll("https://github.com", "").includes('href="http'));
  // Both embedded scripts are syntactically valid.
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 2);
  for (const script of scripts)
    assert.doesNotThrow(() => new Function(script[1] ?? ""));
  // Atomic writes leave no temporary files.
  assert.deepEqual(
    (await readdir(directory)).filter((name) => name.includes(".tmp")),
    [],
  );
  // Markdown generation is atomic too.
  await generateMarkdownReport(
    [record("o/a", 1)],
    [],
    join(directory, "a.md"),
    { now },
  );
  assert.deepEqual(
    (await readdir(directory)).filter((name) => name.includes(".tmp")),
    [],
  );
});
