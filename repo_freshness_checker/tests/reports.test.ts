import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { resolveOutputPaths } from "../src/output-paths.ts";
import { generateHtmlReport } from "../src/report-html.ts";
import { generateMarkdownReport } from "../src/report-markdown.ts";
import type { RepoRecord } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

const now = new Date("2024-06-01T12:00:00Z");
const record = (name: string, days: number | null, archived = false): RepoRecord => ({
  name,
  url: `https://github.com/${name}`,
  date: days === null ? null : new Date(now.getTime() - days * 86_400_000),
  archived,
  stars: 3,
});

test("resolves report paths for every format", () => {
  assert.deepEqual(resolveOutputPaths("", "md"), ["freshness_report.md"]);
  assert.deepEqual(resolveOutputPaths("report.html", "md"), ["report.md"]);
  assert.deepEqual(resolveOutputPaths("report.md", "html"), ["report.html"]);
  assert.deepEqual(resolveOutputPaths("report.html", "both"), ["report.md", "report.html"]);
  assert.deepEqual(resolveOutputPaths("archive.tar.gz", "html"), ["archive.tar.html"]);
});

test("writes readable Markdown and cancellation details", async (t) => {
  const directory = await tempDir(t),
    path = join(directory, "report.md");
  await generateMarkdownReport(
    [record("o/active", 10), record("o/unknown", null)],
    [{ name: "o/dead", url: "https://github.com/o/dead", error: "Timeout" }],
    path,
    { now, cancelled: true, total: 5 },
  );
  const text = await readFile(path, "utf8");
  for (const token of [
    "Repository Freshness",
    "Active",
    "Unknown",
    "Unreachable",
    "Last push",
    "Incomplete report",
    "3 of 5",
  ])
    assert.ok(text.includes(token), token);
  assert.ok(!/[—–·×📊🟢🟡🟠🔴📦❓⚠️⭐]/u.test(text));
});

test("writes safe, self-contained, interactive HTML", async (t) => {
  const directory = await tempDir(t),
    path = join(directory, "report.html");
  await generateHtmlReport(
    [record("<img src=x onerror=alert(1)>", 10), record("o/unknown", null)],
    [{ name: "o/<b>bad</b>", url: "https://github.com/o/bad", error: "<script>alert(1)</script>" }],
    path,
    { now },
  );
  const html = await readFile(path, "utf8");
  assert.ok(html.includes("window.__ROWS__"));
  assert.ok(html.includes("textContent"));
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes('src="http'));
  assert.ok(!html.replaceAll("https://github.com", "").includes('href="http'));
  assert.ok(html.includes("aria-sort"));
});
