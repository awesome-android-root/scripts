import { DAY_MS, YEAR_DAYS } from "./constants.ts";
import type {
  DisplayStatus,
  ErrorRecord,
  HealthLabel,
  RepoRecord,
  StatusKey,
  Summary,
} from "./types.ts";

export type { Summary } from "./types.ts";
export const STATUS_BUCKETS: ReadonlyArray<readonly [StatusKey, DisplayStatus, string]> = [
  ["active", "Active", "< 1 yr"],
  ["aging", "Aging", "1-3 yrs"],
  ["old", "Old", "3-5 yrs"],
  ["stale", "Stale", "5+ yrs"],
  ["archived", "Archived", "read-only"],
  ["unknown", "Unknown", "no push date"],
];
export const STATUS_LABEL: Record<StatusKey, DisplayStatus> = {
  active: "Active",
  aging: "Aging",
  old: "Old",
  stale: "Stale",
  archived: "Archived",
  unknown: "Unknown",
};
export const STATUS_ORDER: Record<DisplayStatus, number> = {
  Stale: 0,
  Old: 1,
  Aging: 2,
  Active: 3,
  Archived: 4,
  Unknown: 5,
  Unreachable: 6,
};

export function ageDays(record: RepoRecord | Pick<RepoRecord, "date">, now: Date): number | null {
  return record.date === null
    ? null
    : Math.max(0, Math.floor((now.getTime() - record.date.getTime()) / DAY_MS));
}
export function bucketForDays(days: number): Exclude<StatusKey, "archived" | "unknown"> {
  return days > 5 * YEAR_DAYS
    ? "stale"
    : days > 3 * YEAR_DAYS
      ? "old"
      : days > YEAR_DAYS
        ? "aging"
        : "active";
}
export function bucket(
  record: RepoRecord | Pick<RepoRecord, "date" | "archived">,
  now: Date,
): StatusKey {
  if (record.archived) return "archived";
  const days = ageDays(record, now);
  return days === null ? "unknown" : bucketForDays(days);
}
export function statusLabel(days: number | null, archived: boolean): DisplayStatus {
  return archived ? "Archived" : days === null ? "Unknown" : STATUS_LABEL[bucketForDays(days)];
}
export function displayStatus(record: RepoRecord | ErrorRecord, now: Date): DisplayStatus {
  return "error" in record ? "Unreachable" : STATUS_LABEL[bucket(record, now)];
}
export function ageString(days: number): string {
  if (days <= 0) return "today";
  const years = Math.trunc(days / YEAR_DAYS);
  const months = Math.trunc((days % YEAR_DAYS) / 30);
  return years
    ? `${years}y${months ? ` ${months}m` : ""}`
    : months
      ? `${months}m`
      : `${Math.trunc(days)}d`;
}
export function groupErrors(errors: readonly ErrorRecord[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const error of errors)
    counts.set(
      error.error || "Unknown error",
      (counts.get(error.error || "Unknown error") ?? 0) + 1,
    );
  return Object.fromEntries([...counts].sort(([a, ac], [b, bc]) => bc - ac || a.localeCompare(b)));
}

export function summarize(
  results: readonly RepoRecord[],
  errors: readonly ErrorRecord[],
  now: Date,
): Summary {
  const counts: Record<StatusKey, number> = {
    active: 0,
    aging: 0,
    old: 0,
    stale: 0,
    archived: 0,
    unknown: 0,
  };
  const dated = results
    .filter((record) => record.date !== null)
    .sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0));
  for (const record of results) counts[bucket(record, now)] += 1;
  const live = results.length - counts.archived - counts.unknown;
  const fresh = dated.filter(
    (record) => !record.archived && (ageDays(record, now) ?? Infinity) <= YEAR_DAYS,
  ).length;
  const ratio = live ? fresh / live : 0;
  const healthLabel: HealthLabel = !live
    ? "No data"
    : ratio >= 0.9
      ? "Excellent"
      : ratio >= 0.7
        ? "Fair"
        : ratio >= 0.4
          ? "Poor"
          : "Critical";
  const ages = dated.map((record) => ageDays(record, now) ?? 0).sort((a, b) => a - b);
  const middle = Math.floor(ages.length / 2);
  const medianDays = !ages.length
    ? null
    : ages.length % 2
      ? (ages[middle] ?? 0)
      : Math.floor(((ages[middle - 1] ?? 0) + (ages[middle] ?? 0)) / 2);
  return {
    counts,
    totalOk: results.length,
    totalErr: errors.length,
    total: results.length + errors.length,
    stars: results.reduce((sum, record) => sum + record.stars, 0),
    oldest: dated[0] ?? null,
    newest: dated.at(-1) ?? null,
    medianDays,
    fresh,
    live,
    ratio,
    health: healthLabel,
    healthLabel,
    errorKinds: groupErrors(errors),
  };
}
