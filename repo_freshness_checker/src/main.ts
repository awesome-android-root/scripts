import { matchesShortcut, runApp } from "tui";
import { CliError, runCli } from "./cli.ts";
import { appTheme } from "./theme.ts";
import { TuiModel, type Tab } from "./tui-model.ts";
import { renderTui } from "./tui-view.ts";

const SCREENS: ReadonlyArray<readonly [string, Tab]> = [
  ["alt+1", "dashboard"],
  ["alt+2", "auth"],
  ["alt+3", "files"],
  ["alt+4", "output"],
  ["alt+5", "results"],
  ["alt+6", "logs"],
  ["alt+7", "settings"],
];
const FILTERS = [
  "All",
  "Active",
  "Aging",
  "Old",
  "Stale",
  "Archived",
  "Unknown",
  "Unreachable",
] as const;

export async function runTui(): Promise<number> {
  const model = await TuiModel.create();
  let app: ReturnType<typeof runApp> | null = null;
  app = runApp({
    theme: appTheme,
    mouse: true,
    view: (frame) => renderTui(frame, model),
    onSignal: async () => {
      await model.shutdown();
      app?.stop();
    },
    keys: (key, frame) => {
      if (model.confirmation) return false;
      if (matchesShortcut(key, "ctrl+q") || (matchesShortcut(key, "ctrl+c") && !model.running)) {
        void model.shutdown().then(() => app?.stop());
        return true;
      }
      if (matchesShortcut(key, "ctrl+c")) {
        model.cancel();
        return true;
      }
      for (const [shortcut, tab] of SCREENS)
        if (matchesShortcut(key, shortcut)) {
          model.setTab(tab);
          return true;
        }
      if (matchesShortcut(key, "ctrl+r")) {
        void model.start();
        return true;
      }
      if (matchesShortcut(key, "ctrl+x")) {
        model.cancel();
        return true;
      }
      if (matchesShortcut(key, "ctrl+o")) {
        model.setTab("files");
        return true;
      }
      if (matchesShortcut(key, "ctrl+s")) {
        void model.saveCurrentToken();
        return true;
      }
      if (matchesShortcut(key, "ctrl+f") || (key.alone && key.text === "/")) {
        const logs = model.tab === "logs" && !matchesShortcut(key, "ctrl+f");
        model.setTab(logs ? "logs" : "results");
        app?.settle();
        app?.focus(logs ? "log-search" : "search");
        return true;
      }
      if (model.tab === "results") {
        if (matchesShortcut(key, "ctrl+y")) {
          if (model.selectedUrl) frame.copy(model.selectedUrl);
          return true;
        }
        if (key.alone && key.text.toLowerCase() === "f") {
          model.setFilter(FILTERS[(FILTERS.indexOf(model.filter) + 1) % FILTERS.length] ?? "All");
          return true;
        }
        if (key.alone && key.text.toLowerCase() === "o") {
          model.openSelected();
          return true;
        }
      }
      if (matchesShortcut(key, "escape")) {
        if (model.tab !== "dashboard") model.setTab("dashboard");
        else app?.focus("navigation");
        return true;
      }
      return false;
    },
  });
  model.redraw = app.redraw;
  model.changed();
  return app.done();
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  try {
    process.exitCode =
      !argv.length || argv.includes("--tui") || argv.includes("--gui")
        ? await runTui()
        : await runCli(argv);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = error instanceof CliError ? 2 : 1;
  }
}

if (import.meta.main) await main();
