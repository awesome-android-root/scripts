import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApp } from "tui";
import { appTheme } from "../src/theme.ts";
import { TuiModel } from "../src/tui-model.ts";
import { renderTui } from "../src/tui-view.ts";
import type { RepoRecord } from "../src/types.ts";

const config = {
  lastInput: [],
  lastOutput: "freshness_report.md",
  lastWorkers: 15,
  lastFormat: "both" as const,
};
const paths = {
  directory: "/tmp/rfc-view",
  token: "/tmp/rfc-view/token",
  gui: "/tmp/rfc-view/gui.json",
};
const model = async (token = ""): Promise<TuiModel> =>
  TuiModel.create({
    paths,
    loadConfig: async () => config,
    loadToken: async () => token,
    saveConfig: async () => {},
  });

test("renders every required size without overflowing", async () => {
  const state = await model();
  for (const [columns, rows] of [
    [80, 24],
    [100, 30],
    [120, 35],
    [150, 40],
    [50, 12],
    [20, 8],
  ] as const) {
    const app = createTestApp({
      columns,
      rows,
      theme: appTheme,
      view: (frame) => renderTui(frame, state),
    });
    const screen = app.screen();
    assert.equal(screen.length, rows);
    assert.ok(screen.every((line) => [...line].length <= columns));
    assert.ok(screen.join("\n").includes("Repo"));
  }
});

test("masks tokens by default and supports explicit reveal", async () => {
  const state = await model("ghp_secret");
  let app = createTestApp({
    columns: 80,
    rows: 24,
    theme: appTheme,
    view: (frame) => renderTui(frame, state),
  });
  assert.ok(!app.screen().join("\n").includes("ghp_secret"));
  assert.ok(app.screen().join("\n").includes("**********"));
  state.toggleToken();
  app = createTestApp({
    columns: 80,
    rows: 24,
    theme: appTheme,
    view: (frame) => renderTui(frame, state),
  });
  assert.ok(app.screen().join("\n").includes("ghp_secret"));
});

test("results headers sort and confirmation dialogs trap focus", async () => {
  const state = await model();
  const record: RepoRecord = {
    name: "o/active",
    url: "https://github.com/o/active",
    date: new Date("2024-06-01T00:00:00Z"),
    archived: false,
    stars: 10,
  };
  state.records = [record];
  state.results = [record];
  state.tab = "results";
  const app = createTestApp({
    columns: 100,
    rows: 30,
    theme: appTheme,
    view: (frame) => renderTui(frame, state),
  });
  assert.equal(app.focus("sort-date"), true);
  app.press("enter");
  assert.equal(state.sortColumn, "date");
  assert.equal(state.sortDesc, true);
  state.requestConfirmation("reset-config");
  const modal = createTestApp({
    columns: 100,
    rows: 30,
    theme: appTheme,
    view: (frame) => renderTui(frame, state),
  });
  assert.equal(modal.focus("navigation"), false);
  assert.equal(modal.focus("cancel-action"), true);
  modal.press("enter");
  assert.equal(state.confirmation, null);
});
