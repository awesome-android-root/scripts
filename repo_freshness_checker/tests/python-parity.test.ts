import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { summarize } from "../src/classification.ts";
import { extractRepos } from "../src/extraction.ts";
import { resolveOutputPaths } from "../src/output-paths.ts";
import { generateHtmlReport } from "../src/report-html.ts";
import { generateMarkdownReport } from "../src/report-markdown.ts";
import type { ErrorRecord, RepoRecord } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

interface Fixture {
  now: string;
  records: Array<Omit<RepoRecord, "date"> & { date: string | null }>;
  errors: ErrorRecord[];
  summary: Record<string, unknown>;
  markdown: string;
  html_rows: Array<Record<string, unknown>>;
  extracted: Array<[string, string]>;
  output_paths: Record<string, string[]>;
}
const fixture = JSON.parse(
  await readFile(
    new URL("../python/tests/fixtures/python-parity.json", import.meta.url),
    "utf8",
  ),
) as Fixture;
const plain = (value: string): string =>
  value
    .replace(/⭐/g, "Stars")
    .replace(/<sub>[\s\S]*?<\/sub>/g, "")
    .replace(/\p{Extended_Pictographic}[\uFE0F\u200D]*/gu, "")
    .replace(/[—–]/g, "-")
    .replace(/·/g, "|")
    .replace(/×/g, "")
    .replace(/Stars (\*\*)/g, "$1")
    .replace(/\*\*\s+/g, "**")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
const records: RepoRecord[] = fixture.records.map((record) => ({
  ...record,
  date: record.date === null ? null : new Date(record.date),
}));
const now = new Date(fixture.now);

test("classification and extraction match the frozen Python fixture", async (t) => {
  assert.equal(summarize([], [], now).healthLabel, "No data");
  const summary = summarize(records, fixture.errors, now),
    expected = fixture.summary;
  assert.deepEqual(summary.counts, expected.counts);
  for (const [key, pythonKey] of [
    ["totalOk", "total_ok"],
    ["totalErr", "total_err"],
    ["total", "total"],
    ["stars", "stars"],
    ["medianDays", "median_days"],
    ["fresh", "fresh"],
    ["live", "live"],
    ["ratio", "ratio"],
    ["healthLabel", "health_label"],
    ["errorKinds", "error_kinds"],
  ] as const)
    assert.deepEqual(summary[key], expected[pythonKey], key);
  assert.equal(
    summary.oldest?.date?.toISOString(),
    new Date(
      String(expected.oldest && (expected.oldest as { date: string }).date),
    ).toISOString(),
  );
  assert.equal(
    summary.newest?.date?.toISOString(),
    new Date(
      String(expected.newest && (expected.newest as { date: string }).date),
    ).toISOString(),
  );
  const directory = await tempDir(t),
    source = join(directory, "links.md");
  await writeFile(
    source,
    [
      "https://github.com/Owner/Repo",
      "https://github.com/owner/repo.git",
      "https://github.com/owner/repo/tree/main",
      "https://github.com/someuser/issues",
      "https://github.com/settings/profile",
      "http://github.com/a/b",
    ].join("\n"),
  );
  assert.deepEqual(
    (await extractRepos([source])).map((pair) => [pair.owner, pair.repo]),
    fixture.extracted,
  );
  assert.deepEqual(resolveOutputPaths("", "md"), fixture.output_paths.default);
  assert.deepEqual(
    resolveOutputPaths("report.html", "both"),
    fixture.output_paths.both,
  );
  assert.deepEqual(
    resolveOutputPaths("archive.tar.gz", "html"),
    fixture.output_paths.html,
  );
});

test("Markdown content and HTML rows match Python apart from requested Markdown ordering", async (t) => {
  const directory = await tempDir(t),
    markdown = join(directory, "report.md"),
    html = join(directory, "report.html");
  await generateMarkdownReport(records, fixture.errors, markdown, {
    now,
    cancelled: true,
    total: 12,
  });
  await generateHtmlReport(records, fixture.errors, html, {
    now,
    cancelled: true,
    total: 12,
  });
  const markdownText = await readFile(markdown, "utf8");
  const normalizeMarkdown = (value: string): string =>
    plain(
      value
        .replace(
          "Grouped by status: Old, Archived, Stale, Aging, Active, then Unknown; oldest first within each status.",
          "Oldest first.",
        )
        .replace(
          /^\|\s*\d+\s+\|\s*\[[^\]]+\]\(https:\/\/github\.com\/[^)]+\)\s+\|[^|]*\|[^|]*\|[^|]*\|[^|]*\|\s*$/gm,
          "",
        ),
    );
  const markdownRows = (value: string): string[] =>
    value
      .split("\n")
      .filter((line) =>
        /^\|\s*\d+\s+\|\s*\[[^\]]+\]\(https:\/\/github\.com\//.test(line),
      )
      .map((line) => plain(line.replace(/^\|\s*\d+\s+\|/, "|")))
      .sort();
  assert.equal(
    normalizeMarkdown(markdownText),
    normalizeMarkdown(fixture.markdown),
  );
  assert.deepEqual(markdownRows(markdownText), markdownRows(fixture.markdown));
  const payload = /window\.__ROWS__ = (.*?);window\.__sortKey/.exec(
    await readFile(html, "utf8"),
  );
  assert.ok(payload?.[1]);
  const rows = JSON.parse(payload[1]) as Array<Record<string, unknown>>;
  const normalized = rows.map((row) => ({
    ...row,
    age: String(row.age).replace("–", "-"),
    label: String(row.label)
      .replace(/\p{Extended_Pictographic}[\uFE0F\u200D]*/gu, "")
      .trim(),
  }));
  const expected = fixture.html_rows.map((row) => ({
    ...row,
    age: String(row.age).replace("–", "-"),
    label: String(row.label)
      .replace(/\p{Extended_Pictographic}[\uFE0F\u200D]*/gu, "")
      .trim(),
  }));
  assert.deepEqual(normalized, expected);
});
