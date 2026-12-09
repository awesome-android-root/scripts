import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "./errors.ts";
import type { RepoPair } from "./types.ts";

const GITHUB_URL =
  /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)/gi;

/** GitHub website routes that are never repository owners. */
const TOP_LEVEL_ROUTES = new Set(
  "about account apps blog codespaces collections contact copilot customer-stories dashboard deals docs enterprise events explore features gists git-guides issues join login logout marketplace new notifications oauth orgs pricing pulls reads search security settings site sponsors solutions teams topics trending u users".split(
    " ",
  ),
);

const TRAILING_PUNCTUATION = /[.,;:!?'"`\)\]\}]+$/;

const validOwner = (owner: string): boolean =>
  owner.length <= 39 && !TOP_LEVEL_ROUTES.has(owner.toLowerCase());

const validRepo = (repo: string): boolean =>
  repo.length > 0 && repo.length <= 100 && repo !== "." && repo !== "..";

/**
 * Clean a captured repository segment: drop trailing sentence punctuation and
 * an optional `.git` suffix (in either order), e.g. "repo.git." -> "repo".
 */
function cleanRepo(raw: string): string {
  let repo = raw.replace(TRAILING_PUNCTUATION, "");
  repo = repo.replace(/\.git$/i, "");
  repo = repo.replace(TRAILING_PUNCTUATION, "");
  return repo;
}

/**
 * Deduplicate case-insensitively, keeping the first-seen original casing and
 * merging the Markdown source files of duplicates.
 */
export function dedupeRepos(pairs: readonly RepoPair[]): RepoPair[] {
  const unique = new Map<string, RepoPair>();
  for (const pair of pairs) {
    const key = `${pair.owner}/${pair.repo}`.toLowerCase();
    const existing = unique.get(key);
    if (!existing) {
      unique.set(key, pair);
      continue;
    }
    const sources = [...existing.sources];
    for (const source of pair.sources)
      if (!sources.includes(source)) sources.push(source);
    unique.set(key, { owner: existing.owner, repo: existing.repo, sources });
  }
  return [...unique.values()];
}

/**
 * Extract GitHub repository pairs from Markdown text. Handles `.git`
 * suffixes, trailing punctuation, `www.` hosts, and ignores website routes
 * such as github.com/settings or github.com/features/x.
 */
export function parseRepos(contents: string): RepoPair[] {
  const output: RepoPair[] = [];
  for (const match of contents.matchAll(GITHUB_URL)) {
    const owner = match[1];
    const rawRepo = match[2];
    if (!owner || !rawRepo) continue;
    const repo = cleanRepo(rawRepo);
    if (!validOwner(owner) || !validRepo(repo)) continue;
    output.push({ owner, repo, sources: [] });
  }
  return dedupeRepos(output);
}

export interface ExtractResult {
  repos: RepoPair[];
  problems: string[];
}

/** Parse a list of files, tracking the source file of each repository. */
export async function extractRepos(
  filepaths: readonly string[],
): Promise<ExtractResult> {
  const problems: string[] = [];
  const parsed: RepoPair[][] = await Promise.all(
    filepaths.map(async (filepath): Promise<RepoPair[]> => {
      let contents: string;
      try {
        contents = await readFile(filepath, "utf8");
      } catch (error) {
        problems.push(`Cannot read ${filepath} (${errorMessage(error)})`);
        return [];
      }
      return parseRepos(contents).map((pair): RepoPair => ({
        owner: pair.owner,
        repo: pair.repo,
        sources: [filepath],
      }));
    }),
  );
  return { repos: dedupeRepos(parsed.flat()), problems };
}

/** Recursively find Markdown files, skipping hidden files and directories. */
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
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
        output.push(path);
    }
  };
  await walk(folder);
  return output.sort();
}

/** Expand input paths into concrete Markdown files, deduplicated. */
export async function expandInputPaths(
  paths: readonly string[],
): Promise<{ files: string[]; problems: string[] }> {
  const problems: string[] = [];
  const expanded: string[] = [];
  const seen = new Set<string>();
  const push = (path: string): void => {
    if (!seen.has(path)) {
      seen.add(path);
      expanded.push(path);
    }
  };
  for (const path of paths) {
    let info;
    try {
      info = await stat(path);
    } catch (error) {
      problems.push(`Cannot access input ${path} (${errorMessage(error)})`);
      continue;
    }
    if (info.isDirectory()) {
      for (const file of await findMarkdownFiles(path)) push(file);
    } else if (info.isFile()) {
      push(path);
    } else {
      problems.push(`Skipping ${path} (not a file or directory)`);
    }
  }
  return { files: expanded, problems };
}
