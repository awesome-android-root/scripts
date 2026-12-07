import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ageDays,
  bucket,
  bucketForDays,
  displayStatus,
  statusLabel,
} from "../src/classification.ts";
import type { RepoRecord } from "../src/types.ts";

const now = new Date("2024-06-01T12:00:00Z");
const record = (days: number | null, archived = false, stars = 0): RepoRecord => ({
  name: "o/r",
  url: "https://github.com/o/r",
  date: days === null ? null : new Date(now.getTime() - days * 86_400_000),
  archived,
  stars,
});

test("age buckets preserve Python boundaries", () => {
  assert.equal(bucketForDays(365), "active");
  assert.equal(bucketForDays(366), "aging");
  assert.equal(bucketForDays(1095), "aging");
  assert.equal(bucketForDays(1096), "old");
  assert.equal(bucketForDays(1825), "old");
  assert.equal(bucketForDays(1826), "stale");
  assert.equal(bucket(record(null), now), "unknown");
  assert.equal(bucket(record(1, true), now), "archived");
  assert.equal(ageDays(record(-2), now), 0);
  assert.equal(statusLabel(null, false), "Unknown");
  assert.equal(statusLabel(1, true), "Archived");
  assert.equal(displayStatus({ name: "o/r", url: "x", error: "Timeout" }, now), "Unreachable");
});
