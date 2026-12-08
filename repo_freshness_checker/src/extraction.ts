import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { RepoPair } from "./types.ts";

const GITHUB_URL =
  /https?:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)/gi;
const TOP_LEVEL_ROUTES = new Set([
  "about",
  "account",
  "apps",
  "blog",
  "codespaces",
  "collections",
  "contact",
  "dashboard",
  "deals",
  "events",
  "explore",
  "features",
  "gists",
  "join",
  "login",
  "logout",
  "marketplace",
  "new",
  "notifications",
  "oauth",
  "orgs",
  "pricing",
  "reads",
  "search",
  "security",
  "settings",
  "site",
  "sponsors",
  "teams",
  "topics",
  "trending",
]);
const validOwner = (owner: string): boolean =>
  owner.length <= 39 && !TOP_LEVEL_ROUTES.has(owner.toLowerCase());
const validRepo = (repo: string): boolean =>
  repo.length > 0 && repo.length <= 100 && repo !== "." && repo !== "..";

export function dedupeRepos(pairs: Iterable<RepoPair>): RepoPair[] {
  const unique = new Map<string, RepoPair>();
  for (const pair of pairs) {
    const key = `${pair.owner}/${pair.repo}`.toLowerCase();
    if (!unique.has(key)) unique.set(key, pair);
  }
  return [...unique.values()];
}

export function parseRepos(contents: string): RepoPair[] {
  const output: RepoPair[] = [];
  for (const match of contents.matchAll(GITHUB_URL)) {
    const owner = match[1],
      rawRepo = match[2];
    if (!owner || !rawRepo) continue;
    const repo = rawRepo.replace(/\.git$/, "");
    if (!validOwner(owner) || !validRepo(repo)) continue;
    output.push({ owner, repo });
  }
  return dedupeRepos(output);
}

export async function extractRepos(filepaths: readonly string[]): Promise<RepoPair[]> {
  const parsed = await Promise.all(
    filepaths.map(async (filepath) =>
      parseRepos(await readFile(filepath, "utf8").catch(() => "")),
    ),
  );
  return dedupeRepos(parsed.flat());
}

export async function findMarkdownFiles(folder: string): Promise<string[]> {
  const output: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && entry.name.endsWith(".md")) output.push(path);
    }
  };
  await walk(folder);
  return output.sort();
}

export async function expandInputPaths(paths: readonly string[]): Promise<string[]> {
  const expanded: string[] = [];
  for (const path of paths) {
    try {
      const info = await stat(path);
      if (info.isDirectory()) expanded.push(...(await findMarkdownFiles(path)));
      else if (info.isFile()) expanded.push(path);
    } catch {
      /* Missing and inaccessible inputs are skipped. */
    }
  }
  return expanded;
}
