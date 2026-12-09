import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  dedupeRepos,
  expandInputPaths,
  extractRepos,
  findMarkdownFiles,
  parseRepos,
} from "../src/core/extraction.ts";
import { tempDir } from "./helpers.ts";

test("normalizes GitHub URLs and rejects website routes", () => {
  for (const text of [
    "https://github.com/o/r.git",
    "see https://github.com/o/r.git. done",
    "[link](https://github.com/o/r)",
    "https://github.com/o/r/issues/123",
    "https://github.com/o/r/tree/main/src/x.ts",
    "https://github.com/o/r?tab=readme-ov_file#readme",
    "https://www.github.com/o/r!",
    "HTTPS://GitHub.com/Owner/Repo",
  ])
    assert.equal(parseRepos(text).length, 1, text);
  assert.deepEqual(parseRepos("https://github.com/o/r.git"), [
    { owner: "o", repo: "r", sources: [] },
  ]);
  assert.deepEqual(parseRepos("HTTPS://GitHub.com/Owner/Repo"), [
    { owner: "Owner", repo: "Repo", sources: [] },
  ]);
  for (const text of [
    "https://github.com/settings/profile",
    "https://github.com/features/copilot",
    "https://github.com/orgs/foo/repositories",
    "https://gitlab.com/o/r",
    "https://github.com/o/..",
  ])
    assert.deepEqual(parseRepos(text), [], text);

  // Repos resolve only from real github.com URLs; bare owner/repo text never
  // resolves (a markdown link is fine - it resolves through its URL).
  for (const text of [
    "awesome-android-root/awesome-android-root",
    "link to owner/repo here",
    "unitycatalog/unitycatalog",
    "Restore/app.",
  ])
    assert.deepEqual(parseRepos(text), [], text);
  assert.deepEqual(
    parseRepos(
      "[awesome-android-root/awesome-android-root](https://github.com/awesome-android-root/awesome-android-root)",
    ),
    [
      {
        owner: "awesome-android-root",
        repo: "awesome-android-root",
        sources: [],
      },
    ],
  );

  const merged = dedupeRepos([
    { owner: "Owner", repo: "Repo", sources: ["a.md"] },
    { owner: "owner", repo: "repo", sources: ["b.md"] },
    { owner: "OWNER", repo: "REPO", sources: ["c.md"] },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.owner, "Owner");
  assert.deepEqual(merged[0]?.sources, ["a.md", "b.md", "c.md"]);
});

test("discovers inputs, skips hidden paths, and reports inaccessible ones", async (t) => {
  const root = await tempDir(t);
  const dirA = join(root, "a");
  await mkdir(join(root, "b", ".hidden"), { recursive: true });
  await mkdir(dirA);
  await writeFile(join(root, "a.md"), "https://github.com/x/shared");
  await writeFile(join(root, "A.MD"), "https://github.com/x/upper");
  await writeFile(join(root, ".dot.md"), "x");
  await writeFile(
    join(dirA, "one.md"),
    "https://github.com/x/shared\nhttps://github.com/x/one",
  );
  await writeFile(join(root, "b", ".hidden", "c.md"), "x");
  await writeFile(join(root, "b", "two.md"), "https://github.com/x/two");

  const found = await findMarkdownFiles(root);
  assert.ok(
    found.includes(join(root, "a.md")) && found.includes(join(root, "A.MD")),
  );
  assert.ok(
    !found.some((path) => path.includes(".hidden") || path.includes(".dot")),
  );

  const { files, problems } = await expandInputPaths([
    dirA,
    join(root, "b"),
    join(root, "a.md"),
    join(root, "a.md"),
    join(root, "missing.md"),
  ]);
  assert.equal(problems.length, 1);
  assert.ok(problems[0]?.includes("missing.md"));
  assert.equal(files.length, 3);

  const { repos } = await extractRepos([
    join(root, "a.md"),
    join(dirA, "one.md"),
  ]);
  const shared = repos.find((pair) => pair.repo === "shared");
  assert.deepEqual(shared?.sources, [join(root, "a.md"), join(dirA, "one.md")]);
  assert.equal(repos.length, 2);

  const locked = join(root, "locked.md");
  await writeFile(locked, "https://github.com/x/y");
  await chmod(locked, 0o000);
  t.after(() => chmod(locked, 0o600).catch(() => undefined));
  const unreadable = await extractRepos([locked]);
  assert.equal(unreadable.repos.length, 0);
  assert.ok(unreadable.problems[0]?.includes("locked.md"));
});
