import { extname } from "node:path";
import type { ReportFormat } from "./types.ts";

const FORMAT_EXTENSIONS: Record<ReportFormat, readonly string[]> = {
  md: ["md"],
  html: ["html"],
  both: ["md", "html"],
};

export function resolveOutputPaths(output: string, format: ReportFormat): string[] {
  const chosen = output.trim() || "freshness_report";
  const extension = extname(chosen);
  const base = extension ? chosen.slice(0, -extension.length) : chosen;
  return FORMAT_EXTENSIONS[format].map((value) => `${base}.${value}`);
}
