import {
  Button,
  Dialog,
  type Frame,
  Input,
  type Rect,
  ScrollArea,
  Select,
  Table,
  Tabs,
  type TableColumn,
  text,
} from "tui";
import { displayStatus } from "./classification.ts";
import { VERSION } from "./constants.ts";
import { clip } from "./format.ts";
import { GLYPHS, type Glyph } from "./glyphs.ts";
import { resolveOutputPaths } from "./output-paths.ts";
import type { SortColumn, Tab, TuiModel } from "./tui-model.ts";
import type { DisplayStatus, ReportFormat } from "./types.ts";

const FORMATS: ReadonlyArray<{ value: ReportFormat; label: string }> = [
  { value: "md", label: "Markdown" },
  { value: "html", label: "HTML" },
  { value: "both", label: "Both" },
];
const STATUSES: ReadonlyArray<{ value: DisplayStatus | "All"; label: string }> = [
  { value: "All", label: "All" },
  { value: "Active", label: "Active" },
  { value: "Aging", label: "Aging" },
  { value: "Old", label: "Old" },
  { value: "Stale", label: "Stale" },
  { value: "Archived", label: "Archived" },
  { value: "Unknown", label: "Unknown" },
  { value: "Unreachable", label: "Unreachable" },
];
const SCREEN_GLYPHS: Record<Tab, Glyph> = {
  dashboard: "dashboard",
  auth: "token",
  files: "input",
  output: "output",
  results: "results",
  logs: "logs",
  settings: "settings",
};

function right(
  frame: Frame,
  rect: Rect,
  y: number,
  value: string,
  style: Parameters<typeof text>[4] = 0,
): void {
  const shown = clip(value, rect.columns);
  text(frame, rect.x + rect.columns - [...shown].length, y, shown, style, rect);
}

function section(frame: Frame, x: number, y: number, title: string, glyph: Glyph): void {
  text(frame, x, y, `${GLYPHS[glyph]} ${title}`, frame.theme.heading);
}

interface FieldOptions {
  placeholder?: string;
  secret?: boolean;
  reveal?: boolean;
  onSubmit?: () => void;
}

function field(
  frame: Frame,
  id: string,
  label: string,
  value: string,
  onChange: (value: string) => void,
  rect: Rect,
  y: number,
  options: FieldOptions = {},
): void {
  const labelWidth = Math.min(14, Math.max(0, rect.columns - 4));
  text(frame, rect.x, y, label, frame.theme.muted, rect);
  const input: Rect = {
    x: rect.x + labelWidth,
    y,
    columns: Math.max(1, rect.columns - labelWidth),
    rows: 1,
  };
  Input.Root(
    frame,
    {
      id,
      label,
      value,
      autoFocus: true,
      ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
      ...(options.secret ? { agent: "hidden" as const } : {}),
      ...(options.onSubmit ? { onSubmit: options.onSubmit } : {}),
      onValueChange: onChange,
    },
    (root) => {
      Input.Field(root, input);
      if (options.secret && !options.reveal && value)
        text(frame, input.x, input.y, "*".repeat(Math.min(value.length, input.columns)), 0, input);
    },
  );
}

function button(
  frame: Frame,
  id: string,
  label: string,
  onPress: () => void,
  x: number,
  y: number,
  limit = Infinity,
  disabled = false,
): number {
  const width = Math.max(4, Math.min(Math.max(8, [...label].length + 4), limit - x));
  if (width < 4 || x + width > limit) return x;
  Button.Root(frame, { id, label, disabled, onPress }, (root) =>
    Button.Content(root, { x, y, columns: width, rows: 1 }),
  );
  return x + width + 1;
}

function buttonRow(
  frame: Frame,
  y: number,
  limit: number,
  items: ReadonlyArray<{ id: string; label: string; press: () => void; disabled?: boolean }>,
): void {
  let x = 0;
  for (const item of items)
    x = button(frame, item.id, item.label, item.press, x, y, limit, item.disabled);
}

function choice(
  frame: Frame,
  id: string,
  value: ReportFormat,
  onChange: (value: ReportFormat) => void,
  x: number,
  y: number,
): void {
  text(frame, x, y, "Format", frame.theme.muted);
  Select.Root(
    frame,
    { id, items: FORMATS, value, onValueChange: (next) => onChange(next as ReportFormat) },
    (root) => Select.Content(root, { x: x + 8, y, columns: 14, rows: 1 }),
  );
}

function tokenStatus(model: TuiModel): string {
  if (model.verifying) return "Checking GitHub authentication ...";
  if (!model.tokenDraft.trim()) return "No token. Public limit: 60 requests/hour.";
  if (!model.tokenInfo) return "Token not verified.";
  if (!model.tokenInfo.ok) return model.tokenInfo.message;
  return `Verified as ${model.tokenInfo.login ?? "?"}.${model.tokenInfo.remaining === null ? "" : ` ${model.tokenInfo.remaining} requests remaining.`}`;
}

function tokenActions(
  model: TuiModel,
): ReadonlyArray<{ id: string; label: string; press: () => void; disabled?: boolean }> {
  return [
    {
      id: "verify",
      label: "Verify",
      press: () => void model.verifyToken(),
      disabled: model.verifying,
    },
    { id: "save-token", label: "Save", press: () => void model.saveCurrentToken() },
    { id: "clear-token", label: "Clear", press: () => model.requestConfirmation("clear-token") },
    {
      id: "show-token",
      label: model.showToken ? "Hide" : "Show",
      press: () => model.toggleToken(),
    },
  ];
}

function summary(model: TuiModel, compact = false): string {
  const value = model.getSummary();
  if (!value) return "No repositories checked.";
  const health = value.live
    ? `${value.healthLabel} (${Math.round(value.ratio * 100)}%)`
    : value.healthLabel;
  return compact
    ? `Total ${value.total} | OK ${value.totalOk} | Error ${value.totalErr} | ${health}`
    : `Total: ${value.total}  Reachable: ${value.totalOk}  Unreachable: ${value.totalErr}  Health: ${health}`;
}

function duration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function recent(model: TuiModel, width: number): string[] {
  const now = new Date();
  return model.records
    .slice(-5)
    .reverse()
    .map((record) => {
      const status = displayStatus(record, now);
      const detail =
        "error" in record ? record.error : (record.date?.toISOString().slice(0, 10) ?? "n/a");
      return clip(`${statusGlyph(status)} ${record.name}  ${status}  ${detail}`, width);
    });
}

function inputBlock(frame: Frame, model: TuiModel, rect: Rect): void {
  section(frame, rect.x, rect.y, "Input", "input");
  field(
    frame,
    "input",
    "Input",
    model.inputDraft,
    (value) => (model.inputDraft = value),
    rect,
    rect.y + 2,
    {
      placeholder: "Markdown file or folder",
      onSubmit: () => void model.useInputPath(model.inputDraft),
    },
  );
  buttonRow(frame, rect.y + 3, rect.x + rect.columns, [
    { id: "choose-folder", label: "Select folder", press: () => model.setTab("files") },
    { id: "choose-file", label: "Select file", press: () => model.setTab("files") },
  ]);
}

function authBlock(frame: Frame, model: TuiModel, rect: Rect): void {
  section(frame, rect.x, rect.y, "Authentication", "token");
  field(
    frame,
    "token",
    "GitHub token",
    model.tokenDraft,
    (value) => model.setToken(value),
    rect,
    rect.y + 2,
    { secret: true, reveal: model.showToken, placeholder: "Personal access token (optional)" },
  );
  buttonRow(frame, rect.y + 3, rect.x + rect.columns, tokenActions(model));
  text(
    frame,
    rect.x,
    rect.y + 4,
    clip(tokenStatus(model), rect.columns),
    model.tokenInfo?.ok ? frame.theme.success : frame.theme.muted,
    rect,
  );
}

function outputBlock(frame: Frame, model: TuiModel, rect: Rect): void {
  section(frame, rect.x, rect.y, "Output", "output");
  field(
    frame,
    "output",
    "Output",
    model.output,
    (value) => (model.output = value),
    rect,
    rect.y + 2,
  );
  choice(frame, "format", model.format, (value) => model.setFormat(value), rect.x, rect.y + 3);
  text(frame, rect.x + 25, rect.y + 3, "Workers", frame.theme.muted);
  Input.Root(
    frame,
    {
      id: "workers",
      label: "Workers",
      value: model.workersDraft,
      onValueChange: (value) => (model.workersDraft = value),
      onSubmit: () => model.commitWorkers(),
    },
    (root) => Input.Field(root, { x: rect.x + 33, y: rect.y + 3, columns: 5, rows: 1 }),
  );
  text(
    frame,
    rect.x,
    rect.y + 4,
    clip(resolveOutputPaths(model.output, model.format).join("  "), rect.columns),
    frame.theme.muted,
    rect,
  );
}

function startButton(frame: Frame, model: TuiModel, x: number, y: number): void {
  button(frame, "start", `${GLYPHS.start} Start checking`, () => void model.start(), x, y);
}

function statusGlyph(status: DisplayStatus): string {
  return status === "Active"
    ? "🟢"
    : status === "Aging"
      ? "🟡"
      : status === "Old"
        ? "🟠"
        : status === "Stale"
          ? "🔴"
          : status === "Archived"
            ? GLYPHS.archived
            : status === "Unknown"
              ? GLYPHS.unknown
              : GLYPHS.unreachable;
}

function dashboard(frame: Frame, model: TuiModel, rect: Rect): void {
  if (model.running || model.status.startsWith("Checking") || model.status.startsWith("Cancelling"))
    return running(frame, model, rect);
  if (rect.columns >= 100) {
    const width = Math.floor((rect.columns - 2) / 2);
    const left: Rect = { ...rect, columns: width };
    const rightRect: Rect = {
      x: rect.x + width + 2,
      y: rect.y,
      columns: rect.columns - width - 2,
      rows: rect.rows,
    };
    inputBlock(frame, model, left);
    authBlock(frame, model, { ...left, y: rect.y + 6 });
    outputBlock(frame, model, rightRect);
    section(frame, rightRect.x, rightRect.y + 6, "Processing", "dashboard");
    startButton(frame, model, rightRect.x, rightRect.y + 8);
    button(
      frame,
      "stop",
      `${GLYPHS.stop} Stop`,
      () => model.cancel(),
      rightRect.x + 21,
      rightRect.y + 8,
      rightRect.x + rightRect.columns,
      true,
    );
    text(frame, rightRect.x, rightRect.y + 10, summary(model, true), frame.theme.muted, rightRect);
    if (model.records.length) {
      text(frame, rightRect.x, rightRect.y + 12, "Recent results", frame.theme.heading);
      recent(model, rightRect.columns).forEach((line, index) =>
        text(frame, rightRect.x, rightRect.y + 13 + index, line, frame.theme.muted, rightRect),
      );
    }
    return;
  }
  inputBlock(frame, model, rect);
  authBlock(frame, model, { ...rect, y: rect.y + 6 });
  section(frame, rect.x, rect.y + 12, "Output and processing", "settings");
  field(
    frame,
    "output",
    "Output",
    model.output,
    (value) => (model.output = value),
    rect,
    rect.y + 14,
  );
  choice(frame, "format", model.format, (value) => model.setFormat(value), rect.x, rect.y + 15);
  text(frame, rect.x + 25, rect.y + 15, "Workers", frame.theme.muted);
  Input.Root(
    frame,
    {
      id: "workers",
      label: "Workers",
      value: model.workersDraft,
      onValueChange: (value) => (model.workersDraft = value),
      onSubmit: () => model.commitWorkers(),
    },
    (root) => Input.Field(root, { x: rect.x + 33, y: rect.y + 15, columns: 5, rows: 1 }),
  );
  startButton(frame, model, rect.x, rect.y + 17);
  if (rect.rows > 18)
    text(
      frame,
      rect.x + 22,
      rect.y + 17,
      clip(summary(model, true), rect.columns - 22),
      frame.theme.muted,
      rect,
    );
}

function running(frame: Frame, model: TuiModel, rect: Rect): void {
  const { cur, total, eta } = model.progress;
  const percent = total ? Math.round((cur / total) * 100) : 0;
  const width = Math.min(52, rect.columns);
  const filled = Math.round(width * (total ? cur / total : 0));
  text(
    frame,
    rect.x,
    rect.y,
    model.status.startsWith("Cancelling") ? "Cancelling checks" : "Checking repositories",
    frame.theme.heading,
    rect,
  );
  text(frame, rect.x, rect.y + 2, `${cur} / ${total} completed`, 0, rect);
  right(frame, rect, rect.y + 2, `${percent}%`, frame.theme.muted);
  text(
    frame,
    rect.x,
    rect.y + 3,
    `[${"=".repeat(filled)}${"-".repeat(width - filled)}]`,
    frame.theme.primary,
    rect,
  );
  text(frame, rect.x, rect.y + 5, `Successful  ${model.results.length}`, frame.theme.success, rect);
  text(
    frame,
    rect.x,
    rect.y + 6,
    `Failed      ${model.errors.length}`,
    model.errors.length ? frame.theme.destructive : 0,
    rect,
  );
  text(frame, rect.x, rect.y + 7, `Workers     ${model.workers}`, 0, rect);
  text(frame, rect.x, rect.y + 8, `Elapsed     ${duration(model.elapsed)}`, 0, rect);
  text(frame, rect.x, rect.y + 9, `Remaining   ${eta ? duration(eta) : "--:--"}`, 0, rect);
  right(frame, rect, rect.y + 5, `Rate limit: ${model.rateLimitStatus}`, frame.theme.muted);
  text(frame, rect.x, rect.y + 11, "Recent results", frame.theme.heading, rect);
  recent(model, rect.columns)
    .slice(0, Math.max(0, rect.rows - 15))
    .forEach((line, index) =>
      text(frame, rect.x, rect.y + 12 + index, line, frame.theme.muted, rect),
    );
  button(
    frame,
    "stop",
    `${GLYPHS.stop} Stop checking`,
    () => model.cancel(),
    rect.x,
    rect.y + Math.max(13, rect.rows - 2),
    rect.x + rect.columns,
    !model.running,
  );
}

function auth(frame: Frame, model: TuiModel, rect: Rect): void {
  authBlock(frame, model, rect);
  const lines = [
    "Tokens are validated by GitHub before they are saved.",
    "Storage: ~/.repo-freshness-checker/token (mode 0600)",
    "Precedence: --token, saved token, GITHUB_TOKEN",
  ];
  if (model.tokenInfo?.ok)
    lines.push(
      `Login: ${model.tokenInfo.login ?? "?"}`,
      `Rate limit: ${model.tokenInfo.remaining ?? "unknown"} of ${model.tokenInfo.limit ?? "unknown"}`,
    );
  lines.forEach((line, index) =>
    text(frame, rect.x, rect.y + 7 + index, line, index < 3 ? frame.theme.muted : 0, rect),
  );
}

function files(frame: Frame, model: TuiModel, rect: Rect): void {
  section(frame, rect.x, rect.y, "Input files", "input");
  field(
    frame,
    "path",
    "Path",
    model.inputDraft,
    (value) => (model.inputDraft = value),
    rect,
    rect.y + 2,
    { onSubmit: () => void model.useInputPath(model.inputDraft) },
  );
  button(
    frame,
    "use-path",
    "Use path",
    () => void model.useInputPath(model.inputDraft),
    rect.x,
    rect.y + 3,
  );
  text(
    frame,
    rect.x,
    rect.y + 5,
    `${model.inputPaths.length} Markdown file(s) selected`,
    frame.theme.heading,
    rect,
  );
  model.inputPaths
    .slice(-12)
    .forEach((path, index) =>
      text(frame, rect.x, rect.y + 6 + index, clip(path, rect.columns), frame.theme.muted, rect),
    );
  if (!model.inputPaths.length)
    text(
      frame,
      rect.x,
      rect.y + 6,
      "Enter a Markdown file or folder path above.",
      frame.theme.muted,
      rect,
    );
}

function output(frame: Frame, model: TuiModel, rect: Rect): void {
  outputBlock(frame, model, rect);
  text(
    frame,
    rect.x,
    rect.y + 6,
    "The extension is derived from the selected format.",
    frame.theme.muted,
    rect,
  );
  button(
    frame,
    "output-start",
    "Save configuration and start",
    () => void model.start(),
    rect.x,
    rect.y + 8,
  );
}

function resultWidths(columns: readonly TableColumn[], room: number): number[] {
  const fixed = columns.reduce((sum, column) => sum + (column.width ?? 0), 0);
  const shared = columns.filter((column) => column.width === undefined).length;
  const left = Math.max(0, room - Math.max(0, columns.length - 1) - fixed);
  return columns.map((column) => column.width ?? (shared === 1 ? left : Math.floor(left / shared)));
}

function results(frame: Frame, model: TuiModel, rect: Rect): void {
  const rows = model.getRows();
  const selected = rows[Math.max(0, Math.min(rows.length - 1, model.selectedRow))];
  text(frame, rect.x, rect.y, "Repository results", frame.theme.heading, rect);
  text(frame, rect.x, rect.y + 1, summary(model), frame.theme.muted, rect);
  field(
    frame,
    "search",
    "Search",
    model.query,
    (value) => model.setQuery(value),
    { ...rect, columns: Math.max(24, rect.columns - 20) },
    rect.y + 2,
    { placeholder: "Repository, date, status" },
  );
  Select.Root(
    frame,
    {
      id: "filter",
      items: STATUSES,
      value: model.filter,
      onValueChange: (value) => model.setFilter(value as DisplayStatus | "All"),
    },
    (root) =>
      Select.Content(root, { x: rect.x + rect.columns - 18, y: rect.y + 2, columns: 18, rows: 1 }),
  );
  button(
    frame,
    "sort",
    `Sort: ${model.sortColumn} ${model.sortDesc ? "desc" : "asc"}`,
    () => model.cycleSort(),
    rect.x,
    rect.y + 3,
  );
  button(
    frame,
    "clear-filter",
    "Clear filters",
    () => model.clearFilters(),
    rect.x + 25,
    rect.y + 3,
  );
  right(
    frame,
    rect,
    rect.y + 3,
    `${rows.length} of ${model.records.length} shown`,
    frame.theme.muted,
  );
  const columns: TableColumn[] = [
    { label: "Repository" },
    { label: "Last push", width: 10, align: "right" },
    { label: "Age", width: 8, align: "right" },
    ...(rect.columns >= 100 ? [{ label: "Stars", width: 7, align: "right" as const }] : []),
    { label: "Status", width: 12 },
  ];
  const keys: readonly SortColumn[] =
    columns.length === 5
      ? ["name", "date", "age", "stars", "status"]
      : ["name", "date", "age", "status"];
  const widths = resultWidths(columns, rect.columns);
  const table: Rect = {
    x: rect.x,
    y: rect.y + 4,
    columns: rect.columns,
    rows: Math.max(2, rect.rows - 8),
  };
  if (!rows.length)
    text(
      frame,
      rect.x,
      table.y,
      model.records.length ? "No repositories match these filters." : "No repositories checked.",
      frame.theme.muted,
      table,
    );
  else
    Table.Root(
      frame,
      {
        id: "results-table",
        label: "Repository results",
        columns,
        rows: rows.map((row) => ({
          value: String(row.id),
          cells: [
            row.record.name,
            row.date,
            row.age,
            ...(columns.length === 5 ? [row.stars < 0 ? "-" : String(row.stars)] : []),
            `${statusGlyph(row.status)} ${row.status}`,
          ],
        })),
        onHighlight: (value) => {
          model.selectedRow = rows.findIndex((row) => String(row.id) === value);
          model.changed();
        },
        onValueChange: () => model.openSelected(),
      },
      (root) => Table.Content(root, table),
    );
  let x = rect.x;
  columns.forEach((column, index) => {
    const key = keys[index] ?? "name";
    const width = widths[index] ?? 0;
    const cell: Rect = { x, y: table.y, columns: width, rows: 1 };
    button(frame, `sort-${key}`, column.label, () => model.cycleSort(key), x, table.y, x + width);
    const style =
      frame.focused === `sort-${key}/content`
        ? frame.theme.highlight
        : model.sortColumn === key
          ? frame.theme.heading
          : frame.theme.muted;
    text(frame, x, table.y, " ".repeat(width), style, cell);
    const label = clip(column.label, width);
    text(
      frame,
      column.align === "right" ? x + width - label.length : x,
      table.y,
      label,
      style,
      cell,
    );
    x += width + 1;
  });
  if (selected) {
    const y = rect.y + rect.rows - 3;
    text(frame, rect.x, y, selected.record.name, frame.theme.heading, rect);
    text(frame, rect.x, y + 1, selected.record.url, frame.theme.muted, rect);
    text(
      frame,
      rect.x,
      y + 2,
      `Status: ${selected.status}  Age: ${selected.age}  Stars: ${selected.stars < 0 ? "-" : selected.stars}  Archived: ${"error" in selected.record ? "no" : selected.record.archived ? "yes" : "no"}`,
      frame.theme.muted,
      rect,
    );
  }
}

function logs(frame: Frame, model: TuiModel, rect: Rect): void {
  section(frame, rect.x, rect.y, "Logs", "logs");
  field(
    frame,
    "log-search",
    "Search",
    model.logQuery,
    (value) => model.setLogQuery(value),
    rect,
    rect.y + 2,
  );
  const needle = model.logQuery.trim().toLowerCase();
  const lines = (
    needle ? model.logs.filter((line) => line.toLowerCase().includes(needle)) : model.logs
  ).slice(-1000);
  const list: Rect = {
    x: rect.x,
    y: rect.y + 3,
    columns: rect.columns,
    rows: Math.max(1, rect.rows - 3),
  };
  if (!lines.length) text(frame, rect.x, list.y, "No log entries.", frame.theme.muted, list);
  else
    ScrollArea.Root(frame, { id: "logs", label: "Logs", lines, stickToEnd: true }, (root) =>
      ScrollArea.Viewport(root, list),
    );
}

function settings(frame: Frame, model: TuiModel, rect: Rect): void {
  section(frame, rect.x, rect.y, "Settings", "settings");
  field(
    frame,
    "settings-workers",
    "Workers",
    model.workersDraft,
    (value) => (model.workersDraft = value),
    rect,
    rect.y + 3,
    { onSubmit: () => model.commitWorkers() },
  );
  text(frame, rect.x, rect.y + 4, "Allowed range: 1-50. Default: 15.", frame.theme.muted, rect);
  field(
    frame,
    "settings-output",
    "Output",
    model.output,
    (value) => (model.output = value),
    rect,
    rect.y + 6,
  );
  choice(
    frame,
    "settings-format",
    model.format,
    (value) => model.setFormat(value),
    rect.x,
    rect.y + 8,
  );
  text(frame, rect.x, rect.y + 10, "Recent input paths", frame.theme.heading, rect);
  const paths = model.inputPaths.slice(-5);
  if (!paths.length) text(frame, rect.x, rect.y + 11, "None", frame.theme.muted, rect);
  else
    paths.forEach((path, index) =>
      text(frame, rect.x, rect.y + 11 + index, clip(path, rect.columns), frame.theme.muted, rect),
    );
  text(
    frame,
    rect.x,
    rect.y + 17,
    "Uses the terminal theme. NO_COLOR is supported.",
    frame.theme.muted,
    rect,
  );
  button(
    frame,
    "reset",
    "Reset configuration",
    () => model.requestConfirmation("reset-config"),
    rect.x,
    rect.y + Math.max(18, rect.rows - 2),
    rect.x + rect.columns,
  );
}

function modalRect(rect: Rect, width: number, height: number): Rect {
  const columns = Math.max(20, Math.min(width, rect.columns));
  const rows = Math.max(4, Math.min(height, rect.rows));
  return {
    x: rect.x + Math.floor((rect.columns - columns) / 2),
    y: rect.y + Math.floor((rect.rows - rows) / 2),
    columns,
    rows,
  };
}

function confirm(frame: Frame, model: TuiModel, rect: Rect): void {
  if (!model.confirmation) return;
  const clearing = model.confirmation === "clear-token";
  const box = modalRect(rect, 58, 7);
  Dialog.Root(
    frame,
    {
      id: "confirmation",
      title: clearing ? "Clear token" : "Reset configuration",
      open: true,
      onOpenChange: (open) => {
        if (!open) model.dismissConfirmation();
      },
    },
    (root) => {
      Dialog.Content(root, box, () => {
        text(
          frame,
          box.x + 1,
          box.y + 2,
          clearing
            ? "Remove the saved token and clear this session?"
            : "Reset input, output, workers, and format to defaults?",
          0,
          box,
        );
        button(
          frame,
          "confirm-action",
          clearing ? "Clear token" : "Reset",
          () => void model.confirm(),
          box.x + 1,
          box.y + 4,
          box.x + box.columns,
        );
        button(
          frame,
          "cancel-action",
          "Cancel",
          () => model.dismissConfirmation(),
          box.x + 18,
          box.y + 4,
          box.x + box.columns,
        );
      });
    },
  );
}

const SCREENS: Record<Tab, (frame: Frame, model: TuiModel, rect: Rect) => void> = {
  dashboard,
  auth,
  files,
  output,
  results,
  logs,
  settings,
};

export function renderTui(frame: Frame, model: TuiModel): void {
  const { columns, rows } = frame.rect;
  const compact = rows < 16 || columns < 60;
  const header = compact ? 1 : 2;
  const content: Rect = { x: 0, y: header + 1, columns, rows: Math.max(1, rows - header - 3) };
  text(
    frame,
    0,
    0,
    `${GLYPHS[SCREEN_GLYPHS[model.tab]]} Repo Freshness Checker`,
    frame.theme.heading,
  );
  right(frame, frame.rect, 0, `v${VERSION}`, frame.theme.muted);
  if (!compact) text(frame, 0, 1, clip(model.status, columns), frame.theme.muted);
  if (model.confirmation) return confirm(frame, model, frame.rect);
  Tabs.Root(
    frame,
    {
      id: "navigation",
      label: "Screens",
      items: model.tabs,
      value: model.tab,
      onValueChange: (value) => model.setTab(value as Tab),
    },
    (root) => Tabs.List(root, { x: 0, y: header, columns, rows: 1 }),
  );
  SCREENS[model.tab](frame, model, content);
  const footer: Rect = { x: 0, y: Math.max(0, rows - 2), columns, rows: 2 };
  text(frame, 0, footer.y, clip(`Status: ${model.status}`, columns), frame.theme.muted, footer);
  const hints =
    model.tab === "results"
      ? "Enter Open  Ctrl+Y Copy  / Search  F Filter  Tab Sort headers  Esc Back"
      : model.tab === "files"
        ? "Enter Open directory or select file  Esc Back"
        : model.tab === "logs"
          ? "Up/Down Scroll  / Search  Esc Back"
          : "Ctrl+R Start  Ctrl+X Stop  Alt+1-7 Screens  Ctrl+Q Quit";
  text(frame, 0, footer.y + 1, clip(hints, columns), frame.theme.muted, footer);
}
