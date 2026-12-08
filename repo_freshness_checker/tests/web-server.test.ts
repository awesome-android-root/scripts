import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { startWebApp } from "../src/web-server.ts";
import type { ConfigPaths, GuiConfig, RepoRecord } from "../src/types.ts";
import { saveGuiConfig } from "../src/preferences.ts";
import { loadToken, saveToken } from "../src/tokens.ts";
import { fakeClient, tempDir } from "./helpers.ts";

const config: GuiConfig = {
  lastFilename: "freshness_report",
  lastWorkers: 15,
  lastFormat: "both",
};

test("serves the browser app and reports run progress without exposing saved tokens", async (t) => {
  const directory = await tempDir(t);
  const paths: ConfigPaths = {
    directory,
    token: join(directory, "token"),
    gui: join(directory, "gui.json"),
  };
  await saveGuiConfig(config, paths);
  await saveToken("saved-secret", paths);
  const repo: RepoRecord = {
    name: "o/repo",
    url: "https://github.com/o/repo",
    date: new Date("2024-06-01T00:00:00Z"),
    archived: false,
    stars: 4,
  };
  const app = await startWebApp({
    port: 0,
    dependencies: {
      paths,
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
      process: async (repos, options) => {
        options.onProgress?.(1, repos.length, {
          cur: 1,
          total: repos.length,
          eta: 0,
          rate: 1,
        });
        return { results: [repo], errors: [], cancelled: false };
      },
    },
  });
  t.after(() => app.close());

  const page = await fetch(app.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  const pageHtml = await page.text();
  assert.doesNotMatch(pageHtml, /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
  const scripts = [...pageHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new Function(scripts[0]?.[1] ?? ""));
  assert.match(pageHtml, /Signed in as/);
  assert.match(pageHtml, /id="quota-info"/);
  assert.match(pageHtml, /type="file" webkitdirectory/);
  assert.match(pageHtml, /Choose a folder to upload its Markdown files/);
  assert.match(pageHtml, /\$\('folder-input'\)\.click\(\)/);
  assert.doesNotMatch(pageHtml, /showDirectoryPicker/);
  assert.match(pageHtml, /if\(!selectedFolderName\|\|!selectedFiles\.length\)/);
  assert.match(pageHtml, /setSelectedFolder\(relativePath\.split/);
  assert.match(pageHtml, /remove\.textContent='Remove'/);
  assert.match(pageHtml, /className='report-button'/);
  assert.doesNotMatch(pageHtml, /No live logs are collected or displayed\./);
  assert.doesNotMatch(
    pageHtml,
    /saved token available|data-light|rf-theme|id="theme"/,
  );

  let initial: {
    identity: { kind: string; username?: string };
    quota: { limit: number | null; remaining: number | null } | null;
    token?: string;
  } = {
    identity: { kind: "checking" },
    quota: null,
  };
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const initialResponse = await fetch(`${app.url}/api/state`);
    initial = await initialResponse.json();
    if (initial.identity.kind !== "checking") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.deepEqual(initial.identity, {
    kind: "signed-in",
    username: "octocat",
  });
  assert.deepEqual(initial.quota, { limit: 5000, remaining: 4999 });
  assert.ok(!JSON.stringify(initial).includes("saved-secret"));
  assert.equal("token" in initial, false);

  const runResponse = await fetch(`${app.url}/api/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: [{ name: "repos.md", content: "https://github.com/o/repo" }],
      token: "new-secret",
      saveToken: true,
      filename: "freshness.md",
      workers: 4,
      format: "html",
    }),
  });
  assert.equal(runResponse.status, 202);
  assert.equal((await runResponse.json()).total, 1);

  let completed = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const response = await fetch(`${app.url}/api/state`);
    const current = await response.json();
    if (!current.running) {
      assert.equal(current.hasRun, true);
      assert.equal(current.current, 1);
      assert.equal(current.reachable, 1);
      assert.equal("results" in current, false);
      assert.equal(current.hasHtmlReport, true);
      assert.deepEqual(current.reportNames, ["freshness.html"]);
      assert.deepEqual(current.quota, { limit: 5000, remaining: 4999 });
      completed = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(completed, true);
  assert.equal(await loadToken(paths), "new-secret");
  const report = await fetch(`${app.url}/api/report?format=html`);
  assert.equal(report.status, 200);
  assert.match(await report.text(), /<h1>Repository Freshness<\/h1>/);
});

test("rejects cross-origin app requests and malformed runs", async (t) => {
  const directory = await tempDir(t);
  const paths: ConfigPaths = {
    directory,
    token: join(directory, "token"),
    gui: join(directory, "gui.json"),
  };
  const app = await startWebApp({
    port: 0,
    dependencies: {
      paths,
    },
  });
  t.after(() => app.close());

  const blocked = await fetch(`${app.url}/api/run`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://attacker.example",
    },
    body: "{}",
  });
  assert.equal(blocked.status, 403);

  const invalid = await fetch(`${app.url}/api/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: [{ name: "repos.md", content: "https://github.com/o/repo" }],
      filename: "report",
      workers: 51,
      format: "html",
    }),
  });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /Workers must be between/);

  const invalidFilename = await fetch(`${app.url}/api/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: [{ name: "repos.md", content: "https://github.com/o/repo" }],
      filename: "../report",
      workers: 4,
      format: "html",
    }),
  });
  assert.equal(invalidFilename.status, 400);
  assert.match((await invalidFilename.json()).error, /without a folder path/);

  const nonMarkdown = await fetch(`${app.url}/api/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: [{ name: "repos.txt", content: "https://github.com/o/repo" }],
      filename: "report",
      workers: 4,
      format: "html",
    }),
  });
  assert.equal(nonMarkdown.status, 400);
  assert.match((await nonMarkdown.json()).error, /readable Markdown file/);
});

test("cancels the active run and reports a partial completion state", async (t) => {
  const directory = await tempDir(t);
  const paths: ConfigPaths = {
    directory,
    token: join(directory, "token"),
    gui: join(directory, "gui.json"),
  };
  const app = await startWebApp({
    port: 0,
    dependencies: {
      paths,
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
      process: async (_repos, options) =>
        new Promise((resolve) => {
          const cancelled = (): void =>
            resolve({ results: [], errors: [], cancelled: true });
          if (options.signal?.aborted) cancelled();
          else
            options.signal?.addEventListener("abort", cancelled, {
              once: true,
            });
        }),
    },
  });
  t.after(() => app.close());

  const run = await fetch(`${app.url}/api/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: [{ name: "repos.md", content: "https://github.com/o/repo" }],
      filename: "partial",
      workers: 1,
      format: "md",
    }),
  });
  assert.equal(run.status, 202);
  await fetch(`${app.url}/api/cancel`, { method: "POST" });

  let finalState: {
    running: boolean;
    status: string;
    current: number;
    total: number;
  } | null = null;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const response = await fetch(`${app.url}/api/state`);
    const state = await response.json();
    if (!state.running) {
      finalState = state;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(finalState);
  assert.match(finalState.status, /Cancelled/);
  assert.equal(finalState.current, 0);
  assert.equal(finalState.total, 1);
  const report = await fetch(`${app.url}/api/report?format=md`);
  assert.equal(report.status, 200);
  assert.match(await report.text(), /Incomplete report/);
});

test("rejects over-limit input with locale-independent error message (no ICU)", async (t) => {
  const directory = await tempDir(t);
  const paths: ConfigPaths = {
    directory,
    token: join(directory, "token"),
    gui: join(directory, "gui.json"),
  };
  const app = await startWebApp({ port: 0, dependencies: { paths } });
  t.after(() => app.close());
  const input = Array.from({ length: 2001 }, () => ({
    name: "f.md",
    content: "",
  }));
  const req = await fetch(`${app.url}/api/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input, filename: "r", workers: 1, format: "md" }),
  });
  assert.equal(req.status, 400);
  const body = await req.json();
  assert.match(body.error, /Choose no more than 2000 Markdown files\./);
  assert.ok(
    !body.error.includes(","),
    "error message must not contain locale-specific commas",
  );
});
