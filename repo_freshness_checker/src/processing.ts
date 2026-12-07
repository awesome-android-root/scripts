import { DEFAULT_WORKERS, MAX_RETRIES } from "./constants.ts";
import {
  type GitHubClient,
  NativeGitHubClient,
  RateLimitCoordinator,
  rateLimitWait,
} from "./github.ts";
import { sleep as defaultSleep, type Sleep } from "./time.ts";
import type {
  ErrorRecord,
  ProcessResult,
  ProgressInfo,
  RepoInfo,
  RepoPair,
  RepoRecord,
} from "./types.ts";

export interface ProcessOptions {
  token: string;
  maxWorkers?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  client?: GitHubClient;
  sleep?: Sleep;
  now?: () => number;
  onProgress?: (cur: number, total: number, info: ProgressInfo) => void;
  onLog?: (message: string) => void;
  onResult?: (record: RepoRecord | ErrorRecord) => void;
}
interface CheckedRepo {
  owner: string;
  repo: string;
  info: RepoInfo;
}

export async function processRepos(
  repos: readonly RepoPair[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const signal = options.signal,
    client = options.client ?? new NativeGitHubClient(options.token);
  const maxWorkers = Math.max(1, Math.trunc(options.maxWorkers ?? DEFAULT_WORKERS));
  const maxRetries = Math.max(0, Math.trunc(options.maxRetries ?? MAX_RETRIES));
  const sleeper = options.sleep ?? defaultSleep,
    now = options.now ?? Date.now;
  const coordinator = new RateLimitCoordinator(signal, sleeper, now);
  try {
    const initial = await client.fetchInitial(options.token, signal);
    if (initial) {
      if (initial.remaining !== null && initial.limit !== null)
        options.onLog?.(
          `${options.token ? "Authenticated" : "Unauthenticated"} - rate limit ${initial.remaining}/${initial.limit}`,
        );
      coordinator.setInitial(initial.remaining, initial.resetTs);
    }
  } catch {
    /* Preflight is advisory. */
  }
  const total = repos.length;
  if (!total) return { results: [], errors: [], cancelled: signal?.aborted ?? false };
  const results: RepoRecord[] = [],
    errors: ErrorRecord[] = [];
  let nextIndex = 0,
    processed = 0;
  const started = performance.now();
  const checkOne = async (pair: RepoPair): Promise<CheckedRepo | null> => {
    for (let attempt = 0; ; attempt += 1) {
      if (signal?.aborted) return null;
      await coordinator.waitUntilReset(options.onLog);
      if (signal?.aborted) return null;
      const info = await client.fetchRepo(pair.owner, pair.repo, signal);
      coordinator.noteResponse(info.status, info.headers);
      if (info.ok || (!info.rateLimited && !info.transient) || attempt >= maxRetries) {
        return {
          ...pair,
          info:
            !info.ok && info.rateLimited && attempt >= maxRetries
              ? {
                  ok: false,
                  error: "Rate-limited (retries exhausted)",
                  status: info.status,
                  headers: info.headers,
                }
              : info,
        };
      }
      const wait = info.rateLimited
        ? rateLimitWait(info.rateLimitKind ?? "rate_limit", info.headers, attempt, now() / 1000)
        : Math.min(60, 2 ** (attempt + 1));
      options.onLog?.(
        info.rateLimited
          ? `Rate-limited - waiting ${Math.round(wait)}s ...`
          : `${info.error} - retrying in ${Math.round(wait)}s ...`,
      );
      await coordinator.sleep(wait);
    }
  };
  const worker = async (): Promise<void> => {
    while (!signal?.aborted) {
      const pair = repos[nextIndex++];
      if (!pair) return;
      let checked: CheckedRepo | null;
      try {
        checked = await checkOne(pair);
      } catch (error) {
        options.onLog?.(
          `Worker error on ${pair.owner}/${pair.repo}: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      if (!checked) return;
      processed += 1;
      const rate = processed / Math.max(0.001, (performance.now() - started) / 1000);
      const progress: ProgressInfo = {
        cur: processed,
        total,
        eta: (total - processed) / rate,
        rate,
      };
      options.onProgress?.(processed, total, progress);
      const name = `${checked.owner}/${checked.repo}`,
        url = `https://github.com/${name}`;
      if (checked.info.ok) {
        const record: RepoRecord = {
          name,
          url,
          date: checked.info.pushedAt,
          archived: checked.info.archived,
          stars: checked.info.stars,
        };
        results.push(record);
        options.onResult?.(record);
        options.onLog?.(
          `[${processed}/${total}] OK ${name}  -  ${record.date?.toISOString().slice(0, 10) ?? "n/a"}${record.archived ? " [ARCHIVED]" : ""}`,
        );
      } else {
        const record: ErrorRecord = { name, url, error: checked.info.error };
        errors.push(record);
        options.onResult?.(record);
        options.onLog?.(`[${processed}/${total}] ERROR ${name}  -  ${record.error}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(maxWorkers, total) }, worker));
  return { results, errors, cancelled: signal?.aborted ?? false };
}
