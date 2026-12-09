import { errorMessage } from "./errors.ts";
import {
  rateLimitWait,
  RateLimitCoordinator,
  type GitHubClient,
} from "./github.ts";
import type { Sleep } from "./time.ts";
import type {
  ErrorRecord,
  ProgressInfo,
  RateLimitInfo,
  RepoRecord,
  RepoPair,
  ProcessResult,
} from "./types.ts";

export interface ProcessOptions {
  readonly client: GitHubClient;
  readonly maxWorkers: number;
  readonly maxRetries: number;
  readonly sleep: Sleep;
  readonly now: () => number;
  readonly signal: AbortSignal | null;
  readonly onLog: (message: string) => void;
  readonly onProgress: (info: ProgressInfo) => void;
  readonly initialRate: RateLimitInfo | null;
}

type PairOutcome =
  | { kind: "ok"; record: RepoRecord }
  | { kind: "error"; record: ErrorRecord }
  | { kind: "cancelled" };

/**
 * Check repositories with a bounded worker pool over one shared iterator.
 *
 * Lossless invariant: discovered = results + errors + unprocessed. Worker
 * exceptions become ErrorRecords so one bad repository cannot end the run.
 */
export async function processRepos(
  repos: readonly RepoPair[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const { client, maxRetries, sleep: sleeper, now } = options;
  const signal = options.signal;
  const onLog = options.onLog;
  const onProgress = options.onProgress;
  const coordinator = new RateLimitCoordinator(signal, sleeper, now);
  if (options.initialRate !== null)
    coordinator.setInitial(
      options.initialRate.remaining,
      options.initialRate.resetTs,
    );
  const total = repos.length;
  if (total === 0)
    return {
      results: [],
      errors: [],
      cancelled: signal !== null && signal.aborted,
      unprocessed: 0,
    };

  const results: RepoRecord[] = [];
  const errors: ErrorRecord[] = [];
  const queue = repos.values();
  let processed = 0;
  const started = performance.now();

  const checkOne = async (pair: RepoPair): Promise<PairOutcome> => {
    const name = `${pair.owner}/${pair.repo}`;
    const url = `https://github.com/${name}`;
    const sources = [...pair.sources];
    for (let attempt = 0; ; attempt += 1) {
      if (signal !== null && signal.aborted) return { kind: "cancelled" };

      await coordinator.waitUntilReset(onLog);
      if (signal !== null && signal.aborted) return { kind: "cancelled" };

      const info = await client.fetchRepo(pair.owner, pair.repo, signal);
      coordinator.noteResponse(info.meta);

      if (info.ok)
        return {
          kind: "ok",
          record: {
            name,
            url,
            date: info.pushedAt,
            archived: info.archived,
            stars: info.stars,
            sources,
          },
        };

      if (!info.retry)
        return { kind: "error", record: { name, url, error: info.error } };
      if (attempt >= maxRetries)
        return {
          kind: "error",
          record: {
            name,
            url,
            error:
              info.retry.kind === "rate-limit"
                ? "Rate-limited (retries exhausted)"
                : `${info.error} (retries exhausted)`,
          },
        };
      const wait =
        info.retry.kind === "rate-limit"
          ? rateLimitWait(info.retry.limit, info.meta, attempt, now() / 1000)
          : Math.min(60, 2 ** (attempt + 1));
      onLog(
        info.retry.kind === "rate-limit"
          ? `Rate-limited - waiting ${Math.round(wait)}s ...`
          : `${info.error} - retrying in ${Math.round(wait)}s ...`,
      );
      await sleeper(wait, signal);
    }
  };

  const worker = async (): Promise<void> => {
    for (const pair of queue) {
      if (signal !== null && signal.aborted) return;
      let outcome: PairOutcome;
      try {
        outcome = await checkOne(pair);
      } catch (error) {
        outcome = {
          kind: "error",
          record: {
            name: `${pair.owner}/${pair.repo}`,
            url: `https://github.com/${pair.owner}/${pair.repo}`,
            error: `Worker error: ${errorMessage(error)}`,
          },
        };
      }
      if (outcome.kind === "cancelled") return;
      if (outcome.kind === "ok") results.push(outcome.record);
      else errors.push(outcome.record);
      processed += 1;
      const elapsed = (performance.now() - started) / 1000;
      const rate = elapsed > 0 ? processed / elapsed : 0;
      onProgress({
        cur: processed,
        total,
        eta: rate > 0 ? (total - processed) / rate : 0,
        rate,
      });
    }
  };

  const workers = Array.from(
    { length: Math.max(1, Math.min(Math.trunc(options.maxWorkers), total)) },
    () => worker(),
  );
  await Promise.all(workers);

  // Deterministic report order: the order the repositories were discovered.
  const order = new Map<string, number>();
  repos.forEach((pair, index) =>
    order.set(`${pair.owner}/${pair.repo}`.toLowerCase(), index),
  );
  results.sort(
    (a: RepoRecord, b: RepoRecord): number =>
      (order.get(a.name.toLowerCase()) ?? 0) -
      (order.get(b.name.toLowerCase()) ?? 0),
  );
  errors.sort(
    (a: ErrorRecord, b: ErrorRecord): number =>
      (order.get(a.name.toLowerCase()) ?? 0) -
      (order.get(b.name.toLowerCase()) ?? 0),
  );

  return {
    results,
    errors,
    cancelled: signal !== null && signal.aborted,
    unprocessed: total - processed,
  };
}
