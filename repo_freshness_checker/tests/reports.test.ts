import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { generateHtmlReport, renderHtmlReport } from "../src/report-html.ts";
import {
  generateMarkdownReport,
  renderMarkdownReport,
} from "../src/report-markdown.ts";
import type { RepoRecord } from "../src/types.ts";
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
  assert.ok(html.includes("window.__ROWS__"));
  assert.ok(html.includes("textContent"));
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes('src="http'));
  assert.ok(!html.replaceAll("https://github.com", "").includes('href="http'));
  assert.ok(html.includes("aria-sort"));
  assert.ok(!html.includes('id="theme"'));
  assert.ok(!html.includes("data-light"));
});

test("HTML status filters copy the visible repository links one per line", async () => {
  const html = renderHtmlReport(
    [
      record("o/archived", 10, true),
      record("o/archived-older", 20, true),
      record("o/aging", 500),
    ],
    [],
    {
      now,
    },
  );
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 2);
  for (const script of scripts)
    assert.doesNotThrow(() => new Function(script[1] ?? ""));
  assert.ok(html.includes('id="copy-links"'));
  class FakeElement {
    value = "";
    options: { text: string }[] = [];
    selectedIndex = 0;
    disabled = false;
    textContent = "";
    className = "";
    href = "";
    target = "";
    rel = "";
    colSpan = 0;
    style: Record<string, string> = {};
    classList = { add: (): void => {} };
    onclick: (() => unknown) | null = null;
    oninput: (() => void) | null = null;
    onchange: (() => void) | null = null;

    appendChild(_child: FakeElement): void {}
    replaceChildren(): void {}
    setAttribute(_name: string, _value: string): void {}
    removeAttribute(_name: string): void {}
  }
  const elements = new Map<string, FakeElement>();
  for (const id of [
    "body",
    "search",
    "filter",
    "copy-links",
    "copy-status",
    "count",
  ])
    elements.set(id, new FakeElement());
  const filter = elements.get("filter")!;
  filter.options = [
    "All statuses",
    "Active",
    "Aging",
    "Old",
    "Stale",
    "Archived",
    "Unknown",
    "Unreachable",
  ].map((text) => ({ text }));
  filter.value = "archived";
  filter.selectedIndex = 5;
  const document = {
    getElementById: (id: string) => elements.get(id)!,
    createElement: () => new FakeElement(),
    querySelectorAll: () => [],
  };
  const copied: string[] = [];
  const navigator = {
    clipboard: {
      writeText: async (text: string): Promise<void> => void copied.push(text),
    },
  };
  const payload = /window\.__ROWS__ = (.*?);window\.__sortKey/.exec(html);
  assert.ok(payload?.[1]);
  const window = { __ROWS__: JSON.parse(payload[1]) as unknown[] };
  new Function("window", "document", "navigator", scripts[1]?.[1] ?? "")(
    window,
    document,
    navigator,
  );
  const copyButton = elements.get("copy-links")!;
  assert.equal(copyButton.textContent, "Copy Archived links");
  await copyButton.onclick?.();
  assert.equal(
    copied[0],
    "https://github.com/o/archived-older\nhttps://github.com/o/archived",
  );
  filter.value = "aging";
  filter.selectedIndex = 2;
  filter.onchange?.();
  assert.equal(copyButton.textContent, "Copy Aging links");
  await copyButton.onclick?.();
  assert.deepEqual(copied, [
    "https://github.com/o/archived-older\nhttps://github.com/o/archived",
    "https://github.com/o/aging",
  ]);
});

test("Markdown rows are grouped with older-risk categories first", () => {
  const markdown = renderMarkdownReport(
    [
      record("o/active", 10),
      record("o/unknown", null),
      record("o/aging", 2 * 365),
      record("o/stale", 6 * 365),
      record("o/archived", 1, true),
      record("o/old", 4 * 365),
      record("o/oldest", 5 * 365),
    ],
    [],
    { now },
  );
  const names = [...markdown.matchAll(/^\|\s*\d+\s+\|\s*\[([^\]]+)\]\(/gm)].map(
    (match) => match[1] ?? "",
  );
  assert.deepEqual(names, [
    "o/oldest",
    "o/old",
    "o/archived",
    "o/stale",
    "o/aging",
    "o/active",
    "o/unknown",
  ]);
});
