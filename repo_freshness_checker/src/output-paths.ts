import { extname } from "node:path";
import type { ReportFormat } from "./types.ts";

export function resolveOutputPaths(output: string, format: ReportFormat): string[] {
  const chosen = output.trim() || "freshness_report";
  const extension = extname(chosen);
  const base = extension ? chosen.slice(0, -extension.length) : chosen;
  if (format === "html") return [`${base}.html`];
  if (format === "both") return [`${base}.md`, `${base}.html`];
  return [`${base}.md`];
}
