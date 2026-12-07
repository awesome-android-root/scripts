import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { RepoPair } from "./types.ts";

const GITHUB_URL =
  /https?:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)/gi;
const TOP_LEVEL_ROUTES = new Set(
  "about apps blog collections contact dashboard explore features gists login logout join marketplace new notifications oauth orgs pricing reads search security settings sponsors topics trending events codespaces account teams site deals".split(
    " ",
  ),
);
const validOwner = (owner: string): boolean =>
  owner.length <= 39 && !TOP_LEVEL_ROUTES.has(owner.toLowerCase());
const validRepo = (repo: string): boolean =>
  repo.length > 0 && repo.length <= 100 && repo !== "." && repo !== "..";

export function parseRepos(contents: string): RepoPair[] {
  const seen = new Set<string>(),
    output: RepoPair[] = [];
  {
    for (const match of contents.matchAll(GITHUB_URL)) {
      const owner = match[1],
        rawRepo = match[2];
      if (!owner || !rawRepo) continue;
      const repo = rawRepo.replace(/\.git$/, ""),
        key = `${owner}/${repo}`.toLowerCase();
      if (!validOwner(owner) || !validRepo(repo) || seen.has(key)) continue;
      seen.add(key);
      output.push({ owner, repo });
    }
  }
  return output;
}

export async function extractRepos(filepaths: readonly string[]): Promise<RepoPair[]> {
  const output: RepoPair[] = [];
  for (const filepath of filepaths)
    output.push(...parseRepos(await readFile(filepath, "utf8").catch(() => "")));
  return [
    ...new Map(output.map((pair) => [`${pair.owner}/${pair.repo}`.toLowerCase(), pair])).values(),
  ];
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
