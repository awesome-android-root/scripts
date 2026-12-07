import { generateHtmlReport, renderHtmlReport } from "./report-html.ts";
import {
  generateMarkdownReport,
  renderMarkdownReport,
  type ReportOptions,
} from "./report-markdown.ts";
import type { ErrorRecord, RepoRecord, ReportFormat } from "./types.ts";

export interface RenderedReport {
  format: "md" | "html";
  content: string;
}

export function renderReports(
  results: readonly RepoRecord[],
  errors: readonly ErrorRecord[],
  format: ReportFormat,
  options: ReportOptions,
): RenderedReport[] {
  const formats: ("md" | "html")[] = format === "both" ? ["md", "html"] : [format];
  return formats.map((format) => ({
    format,
    content:
      format === "html"
        ? renderHtmlReport(results, errors, options)
        : renderMarkdownReport(results, errors, options),
  }));
}

export async function writeReports(
  results: readonly RepoRecord[],
  errors: readonly ErrorRecord[],
  paths: readonly string[],
  options: ReportOptions,
): Promise<void> {
  await Promise.all(
    paths.map((path) =>
      path.endsWith(".html")
        ? generateHtmlReport(results, errors, path, options)
        : generateMarkdownReport(results, errors, path, options),
    ),
  );
}
