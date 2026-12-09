/**
 * Four-approach build comparison: Bun runtime, Bun JIT executable, Bun AOT
 * (`bun compile`), and scriptc. Measures build wall time, binary size,
 * cold/warm startup, and peak RSS. Run: bun benchmarks/compare-builds.ts
 */
import { stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = process.cwd();
const RUNS = 7;

interface Target {
  name: string;
  cmd: string[];
}

const measureSpawn = (cmd: string[], env?: Record<string, string>): number => {
  const start = performance.now();
  const result = spawnSync(cmd[0] ?? "", cmd.slice(1), {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  if (result.status !== 0)
    throw new Error(`${cmd.join(" ")} failed: ${String(result.stderr ?? "")}`);
  return performance.now() - start;
};

/** wall + peak RSS (KiB) via python's rusage, one child at a time. */
const measureRusage = (
  cmd: string[],
  env?: Record<string, string>,
): { wall: number; maxrssKb: number } => {
  const script =
    "import resource,subprocess,sys,time;t=time.monotonic();r=subprocess.run(sys.argv[1:]);s=resource.getrusage(resource.RUSAGE_CHILDREN);print(f'RESULT {time.monotonic()-t:.4f} {s.ru_maxrss}');sys.exit(r.returncode)";
  const result = spawnSync("python3", ["-c", script, ...cmd], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  const out = String(result.stdout ?? "");
  const match = /RESULT ([\d.]+) (\d+)/.exec(out);
  if (!match) throw new Error(`rusage failed for ${cmd.join(" ")}: ${out}`);
  return { wall: Number(match[1]) * 1000, maxrssKb: Number(match[2]) };
};

const summarize = (samples: number[]): string => {
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const p95 =
    sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ??
    0;
  return `median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`;
};

// --- Build each approach ----------------------------------------------------
console.log("Building all approaches ...");
const rows: string[] = ["target,metric,value,unit"];
const record = (target: string, metric: string, value: string): void => {
  rows.push(`${target},${metric},${value}`);
};

const builds: Record<string, string> = {};
const timedBuild = (name: string, cmd: string[]): void => {
  const start = performance.now();
  const result = spawnSync(cmd[0] ?? "", cmd.slice(1), {
    cwd: ROOT,
    env: process.env,
    encoding: "utf8",
  });
  const elapsed = performance.now() - start;
  builds[name] =
    result.status === 0
      ? `${elapsed.toFixed(0)} ms`
      : `FAILED (${elapsed.toFixed(0)} ms)`;
  console.log(`  ${name.padEnd(14)} ${builds[name]}`);
  record(name, "build", builds[name] ?? "FAILED");
};
timedBuild("bun-jit", [
  "bun",
  "build",
  "--compile",
  "./src/cli/main.ts",
  "--outfile",
  "dist/rfc-bun-jit",
]);
timedBuild("bun-aot", [
  "bun",
  "compile",
  "./src/cli/main.ts",
  "--outfile",
  "dist/rfc-bun-aot",
]);
timedBuild("scriptc", [
  "bun",
  "x",
  "scriptc",
  "build",
  "src/cli/main.ts",
  "-o",
  "dist/rfc-scriptc-normal",
  "--strip",
  "--no-keep-llvm",
]);
timedBuild("scriptc-strict", [
  "bun",
  "x",
  "scriptc",
  "build",
  "src/cli/main.ts",
  "-o",
  "dist/rfc-scriptc-strict",
  "--strict",
  "--strip",
  "--no-keep-llvm",
]);

const targets: Target[] = [
  { name: "bun run", cmd: ["bun", "src/cli/main.ts"] },
  { name: "bun-jit", cmd: [join(ROOT, "dist/rfc-bun-jit")] },
  { name: "bun-aot", cmd: [join(ROOT, "dist/rfc-bun-aot")] },
  { name: "scriptc", cmd: [join(ROOT, "dist/rfc-scriptc-normal")] },
  { name: "scriptc-strict", cmd: [join(ROOT, "dist/rfc-scriptc-strict")] },
];

// --- Startup, size, RSS -----------------------------------------------------
console.log("\nStartup (--version), 2 warmups + 7 measured:");
const startup: Record<string, string> = {};
for (const target of targets) {
  try {
    measureSpawn([...target.cmd, "--version"]); // cold-ish first run
    const cold = measureSpawn([...target.cmd, "--version"]);
    measureSpawn([...target.cmd, "--version"]);
    const samples: number[] = [];
    for (let i = 0; i < RUNS; i += 1)
      samples.push(measureSpawn([...target.cmd, "--version"]));
    startup[target.name] = summarize(samples);
    console.log(
      `  ${target.name.padEnd(10)} cold ${cold.toFixed(1)} ms | warm ${startup[target.name]}`,
    );
    record(target.name, "cold-start", `${cold.toFixed(1)} ms`);
    record(target.name, "warm-start", startup[target.name] ?? "FAILED");
  } catch (error) {
    startup[target.name] = "FAILED";
    console.log(
      `  ${target.name.padEnd(10)} FAILED (${(error as Error).message.slice(0, 60)})`,
    );
    record(target.name, "cold-start", "FAILED");
  }
}

console.log("\nBinary size and peak RSS (--version):");
const sizeOf = async (target: Target): Promise<string> => {
  if (target.name === "bun run") return "N/A";
  const path = target.cmd[0] ?? "";
  try {
    return ((await stat(path)).size / 1024 / 1024).toFixed(2);
  } catch {
    return "FAILED";
  }
};
for (const target of targets) {
  const size = await sizeOf(target);
  if (size === "FAILED") {
    console.log(`  ${target.name.padEnd(10)} no binary`);
    record(target.name, "size-mib", "FAILED");
    continue;
  }
  const { maxrssKb } = measureRusage([...target.cmd, "--version"]);
  console.log(
    `  ${target.name.padEnd(10)} size ${size} MiB | peak RSS ${(maxrssKb / 1024).toFixed(1)} MiB`,
  );
  record(target.name, "size-mib", size);
  record(target.name, "startup-rss-mib", (maxrssKb / 1024).toFixed(1));
}

await writeFile("benchmarks/builds.csv", `${rows.join("\n")}\n`);
console.log("\nWrote benchmarks/builds.csv");
