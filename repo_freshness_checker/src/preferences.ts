import { readFile } from "node:fs/promises";
import { DEFAULT_WORKERS, MAX_WORKERS, MIN_WORKERS } from "./constants.ts";
import { writeTextAtomic } from "./storage.ts";
import type { ConfigPaths, GuiConfig, ReportFormat } from "./types.ts";

export const DEFAULT_GUI_CONFIG: GuiConfig = {
  lastFilename: "freshness_report",
  lastWorkers: DEFAULT_WORKERS,
  lastFormat: "both",
};
const defaults = (): GuiConfig => ({ ...DEFAULT_GUI_CONFIG });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isFormat = (value: unknown): value is ReportFormat =>
  value === "md" || value === "html" || value === "both";
function reportFilename(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_GUI_CONFIG.lastFilename;
  const filename = value
    .trim()
    .replaceAll("\\", "/")
    .split("/")
    .at(-1)
    ?.replace(/\.(?:md|html)$/i, "")
    .trim();
  return filename &&
    filename !== "." &&
    filename !== ".." &&
    !/[<>:"/\\|?*\u0000-\u001f]/.test(filename)
    ? filename
    : DEFAULT_GUI_CONFIG.lastFilename;
}

export function parseGuiConfig(raw: string): GuiConfig {
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return defaults();
    const workers = value.last_workers;
    return {
      lastFilename: reportFilename(value.last_filename ?? value.last_output),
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
    last_filename: config.lastFilename,
    last_workers: config.lastWorkers,
    last_format: config.lastFormat,
  };
  await writeTextAtomic(paths.gui, `${JSON.stringify(value, null, 2)}\n`, 0o600);
}
