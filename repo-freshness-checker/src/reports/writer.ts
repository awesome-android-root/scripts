import { extname } from "node:path";
import type { ErrorRecord, RepoRecord, ReportFormat } from "../core/types.ts";
import { generateHtmlReport, renderHtmlReport } from "./html.ts";
import {
  generateMarkdownReport,
  renderMarkdownReport,
  type ReportOptions,
} from "./markdown.ts";

export type { ReportOptions } from "./markdown.ts";

export interface RenderedReport {
  format: "md" | "html";
  content: string;
}

const FORMAT_EXTENSIONS: Record<ReportFormat, readonly string[]> = {
  md: ["md"],
  html: ["html"],
  both: ["md", "html"],
};

/**
 * Resolve the report file paths for an output base name. The extension is
 * derived from the chosen format, never blindly from the output name, so
 * `--output report.html --both` writes `report.md` + `report.html`.
 */
export function resolveOutputPaths(
  output: string,
  format: ReportFormat,
): string[] {
  const chosen = output.trim() || "freshness_report";
  const extension = extname(chosen);
  const base = extension ? chosen.slice(0, -extension.length) : chosen;
  return FORMAT_EXTENSIONS[format].map((value) => `${base}.${value}`);
}

export function renderReports(
  results: readonly RepoRecord[],
  errors: readonly ErrorRecord[],
  format: ReportFormat,
  options: ReportOptions = {},
): RenderedReport[] {
  const formats: ("md" | "html")[] =
    format === "both" ? ["md", "html"] : [format];
  return formats.map((value) => ({
    format: value,
    content:
      value === "html"
        ? renderHtmlReport(results, errors, options)
        : renderMarkdownReport(results, errors, options),
  }));
}

/** Write reports atomically: no partially written files are observable. */
export async function writeReports(
  results: readonly RepoRecord[],
  errors: readonly ErrorRecord[],
  paths: readonly string[],
  options: ReportOptions = {},
): Promise<void> {
  await Promise.all(
    paths.map((path) =>
      path.endsWith(".html")
        ? generateHtmlReport(results, errors, path, options)
        : generateMarkdownReport(results, errors, path, options),
    ),
  );
}
