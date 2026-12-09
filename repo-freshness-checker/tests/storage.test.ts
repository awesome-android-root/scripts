import assert from "node:assert/strict";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadToken, saveToken } from "../src/storage/tokens.ts";
import type { ConfigPaths } from "../src/core/types.ts";
import { tempDir } from "./helpers.ts";

test("tokens are stored securely and fall back to the environment", async (t) => {
  const directory = await tempDir(t);
  const paths: ConfigPaths = {
    directory,
    token: join(directory, "token"),
  };
  await saveToken("  secret  ", paths);
  assert.equal(await readFile(paths.token, "utf8"), "secret");
  if (process.platform !== "win32")
    assert.equal((await stat(paths.token)).mode & 0o777, 0o600);
  await assert.rejects(saveToken("   ", paths), /Nothing to save/);

  const previous = process.env.GITHUB_TOKEN;
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previous;
  });
  process.env.GITHUB_TOKEN = "environment";
  assert.equal(await loadToken(paths), "secret");
  await rm(paths.token);
  assert.equal(await loadToken(paths), "environment");
  delete process.env.GITHUB_TOKEN;
  assert.equal(await loadToken(paths), "");
});
