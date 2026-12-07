import { readFile } from "node:fs/promises";
import { DEFAULT_WORKERS, MAX_WORKERS, MIN_WORKERS } from "./constants.ts";
import { writeTextAtomic } from "./storage.ts";
import type { ConfigPaths, GuiConfig, ReportFormat } from "./types.ts";

export const DEFAULT_GUI_CONFIG: GuiConfig = {
  lastInput: [],
  lastOutput: "freshness_report.md",
  lastWorkers: DEFAULT_WORKERS,
  lastFormat: "both",
};
const defaults = (): GuiConfig => ({ ...DEFAULT_GUI_CONFIG, lastInput: [] });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isFormat = (value: unknown): value is ReportFormat =>
  value === "md" || value === "html" || value === "both";

export function parseGuiConfig(raw: string): GuiConfig {
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return defaults();
    const input = typeof value.last_input === "string" ? [value.last_input] : value.last_input;
    const workers = value.last_workers;
    return {
      lastInput: Array.isArray(input)
        ? input.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
        : [],
      lastOutput:
        typeof value.last_output === "string" && value.last_output.trim()
          ? value.last_output
          : DEFAULT_GUI_CONFIG.lastOutput,
      lastWorkers:
        typeof workers === "number" && Number.isFinite(workers)
          ? Math.max(MIN_WORKERS, Math.min(MAX_WORKERS, Math.trunc(workers)))
          : DEFAULT_WORKERS,
      lastFormat: isFormat(value.last_format) ? value.last_format : DEFAULT_GUI_CONFIG.lastFormat,
    };
  } catch {
    return defaults();
  }
}
export async function loadGuiConfig(paths: ConfigPaths): Promise<GuiConfig> {
  try {
    return parseGuiConfig(await readFile(paths.gui, "utf8"));
  } catch {
    return defaults();
  }
}
export async function saveGuiConfig(config: GuiConfig, paths: ConfigPaths): Promise<void> {
  const value = {
    last_input: config.lastInput,
    last_output: config.lastOutput,
    last_workers: config.lastWorkers,
    last_format: config.lastFormat,
  };
  await writeTextAtomic(paths.gui, `${JSON.stringify(value, null, 2)}\n`, 0o600);
}
