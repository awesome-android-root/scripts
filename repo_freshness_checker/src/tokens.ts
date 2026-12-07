import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { writeTextAtomic } from "./storage.ts";
import type { ConfigPaths } from "./types.ts";

export async function loadToken(paths: ConfigPaths): Promise<string> {
  try {
    const saved = (await readFile(paths.token, "utf8")).trim();
    if (saved) return saved;
  } catch {
    // A missing or unreadable token store falls back to the environment.
  }
  return process.env.GITHUB_TOKEN?.trim() ?? "";
}

export async function saveToken(token: string, paths: ConfigPaths): Promise<void> {
  const trimmed = token.trim();
  if (!trimmed) throw new Error("Nothing to save");
  await mkdir(dirname(paths.token), { recursive: true, mode: 0o700 });
  await writeTextAtomic(paths.token, trimmed, 0o600);
  if (process.platform !== "win32") await chmod(paths.token, 0o600);
}

export async function clearSavedToken(paths: ConfigPaths): Promise<void> {
  await rm(paths.token, { force: true }).catch(() => undefined);
}
