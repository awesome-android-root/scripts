import { homedir } from "node:os";
import { join } from "node:path";
import type { ConfigPaths } from "./core/types.ts";

export const VERSION = "3.0.0";
export const API_BASE = "https://api.github.com";
export const DEFAULT_WORKERS = 15;
export const MIN_WORKERS = 1;
export const MAX_WORKERS = 50;
export const REQUEST_TIMEOUT_MS = 15_000;
export const TOKEN_TIMEOUT_MS = 10_000;
export const MAX_RETRIES = 3;
export const SECONDARY_MIN_WAIT_SECONDS = 60;
export const DAY_MS = 86_400_000;
export const YEAR_DAYS = 365;
export const DEFAULT_OUTPUT = "freshness_report";

export function configPaths(home: string = homedir()): ConfigPaths {
  const directory = join(home, ".repo-freshness-checker");
  return {
    directory,
    token: join(directory, "token"),
  };
}

export const DEFAULT_CONFIG_PATHS = configPaths();
