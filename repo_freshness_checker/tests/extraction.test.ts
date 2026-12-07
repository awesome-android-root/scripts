import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { expandInputPaths, extractRepos, findMarkdownFiles } from "../src/extraction.ts";
import { tempDir } from "./helpers.ts";

test("extracts, normalizes, deduplicates, and filters GitHub URLs", async (t) => {
  const directory = await tempDir(t),
    file = join(directory, "links.md");
  await writeFile(
    file,
    [
      "https://github.com/Owner/Repo",
      "https://github.com/owner/repo.git",
      "https://github.com/owner/repo/tree/main",
      "https://github.com/someuser/issues",
      "https://github.com/settings/profile",
      "http://github.com/a/b",
    ].join("\n"),
  );
  assert.deepEqual(await extractRepos([file]), [
    { owner: "Owner", repo: "Repo" },
    { owner: "someuser", repo: "issues" },
    { owner: "a", repo: "b" },
  ]);
  assert.deepEqual(await extractRepos([join(directory, "missing.md")]), []);
});

test("discovers Markdown recursively and ignores hidden directories", async (t) => {
  const root = await tempDir(t);
  await writeFile(join(root, "a.md"), "https://github.com/x/y");
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "sub", "b.md"), "https://github.com/x/z");
  await mkdir(join(root, ".hidden"));
  await writeFile(join(root, ".hidden", "c.md"), "https://github.com/x/hidden");
  assert.deepEqual(await findMarkdownFiles(root), [join(root, "a.md"), join(root, "sub", "b.md")]);
  assert.deepEqual(await expandInputPaths([root, join(root, "a.md")]), [
    join(root, "a.md"),
    join(root, "sub", "b.md"),
    join(root, "a.md"),
  ]);
});
