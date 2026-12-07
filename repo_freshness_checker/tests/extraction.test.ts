import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { expandInputPaths, findMarkdownFiles } from "../src/extraction.ts";
import { tempDir } from "./helpers.ts";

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
