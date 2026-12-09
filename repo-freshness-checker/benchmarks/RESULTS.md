# Benchmark results - scriptc normal vs scriptc `--strict`

Both builds compile the **same source** with the same scriptc 0.5.2; the only
difference is the `--strict` flag. All numbers below were **measured**, not
estimated.

```bash
# the two builds under comparison
bun x scriptc build src/cli/main.ts -o dist/rfc-scriptc-normal --strip --no-keep-llvm
bun x scriptc build src/cli/main.ts -o dist/rfc-scriptc-strict --strict --strip --no-keep-llvm

# startup / size / RSS of every build approach, incl. both of the above
bun benchmarks/compare-builds.ts   # raw rows -> benchmarks/builds.csv

# workload benchmarks (in-process, build-independent)
bun benchmarks/bench.ts            # raw rows -> benchmarks/results.csv
```

Build times in the table below were measured cold with a fresh
`SCRIPTC_CACHE_DIR` and warm with the same cache reused (the harness's
single-shot `build` rows in `builds.csv` are cache-order dependent).

## Environment

|             |                                                          |
| ----------- | -------------------------------------------------------- |
| OS / kernel | Linux 6.1.158+ x86_64 (Debian sandbox)                   |
| CPU / RAM   | 2 vCPU, 4 GiB                                            |
| Bun         | 1.4.5 (pinned)                                           |
| Node        | 26.7.0                                                   |
| scriptc     | 0.5.2                                                    |
| C toolchain | gcc 12.2 (clang shim via `SCRIPTC_LINKER`, see findings) |
| Source      | branch `arena/c1f2070f-scripts` (base `ce4fbcc`)         |

The run machine is a small 2-core sandbox. On the target laptop (i7-7500U,
2C/4T, EndeavourOS) absolute times will differ; the relative ordering holds.

## Head-to-head

| Metric                      | scriptc (normal)  | scriptc `--strict`              |
| --------------------------- | ----------------- | ------------------------------- |
| Build wall - cold cache     | 3.28 s            | 3.33 s                          |
| Build wall - warm cache     | 0.17 s            | 0.16 s                          |
| Binary size                 | 2.83 MiB          | 2.83 MiB                        |
| Binary SHA-256              | `e1fc017f...665c` | `e1fc017f...665c` **identical** |
| Cold startup (`--version`)  | 1.7 ms            | 1.4 ms                          |
| Warm startup (median / p95) | 1.8 / 2.6 ms      | 1.4 / 1.6 ms                    |
| Peak RSS (`--version`)      | 9.8 MiB           | 9.8 MiB                         |
| Build-time checks           | none              | strict contract (below)         |
| Warnings at build           | none (silent)     | 2 `SC6107`, allow-commented     |

**The two binaries are byte-identical** (same SHA-256): every startup/RSS
difference in the table is run-to-run noise on the 2-vCPU sandbox. `--strict`
changes what the _build_ accepts, not what it emits.

## What `--strict` adds

The strict contract (scriptc 0.5.2) makes the build **exit 1** on:

- `SC6001`/`SC6007` - conversions that copy a record or runtime-typed island;
- every `SC61xx` performance hint, including `SC6107` (any function that
  compiles to the dynamic tier - even cold code and module top-levels);
- `SC8001` - Node islands.

A `// scriptc-allow <code>` comment on the finding's line opts one finding out
(it stays a visible warning). For this codebase:

- normal build: compiles **silently**, no diagnostics;
- strict build: exits **0** with exactly **2 warnings** - the two genuinely
  runtime-typed boundaries, each allow-commented with a written reason:
  1. `request()` in `core/github.ts` - `fetch()` responses are native class
     instances the type system cannot see;
  2. `isEntryPoint()` in `cli/main.ts` - `import.meta` module metadata.

Shared program coverage (same for both, it describes the code, not the flag):
**586 statements, 100% statically compiled, 2 dynamic-tier statements** (the
same two boundary functions).

## What `--strict` does _not_ change

- **Output** - byte-identical binaries (see SHA-256 above).
- **Runtime behavior** - 14/14 tests pass identically; report output unchanged.
- **Speed** - the announcement's claimed gains (up to 15.6x/9.6x/6x) come from
  moving programs off the dynamic tier. `rfc` is already fully static except
  the two cold boundaries, so there is nothing left to move; measured startup,
  size and RSS show no difference.

## Workload detail (in-process, build-independent)

These run on the Bun runtime from the same source both binaries compile, so
they characterize the workload, not the build flags (`results.csv`):

| Scenario                                            | median                 | notes                                                |
| --------------------------------------------------- | ---------------------- | ---------------------------------------------------- |
| Extraction 100 / 1k / 10k URLs                      | 0.14 / 0.67 / 7.62 ms  | includes duplicates + invalid URLs                   |
| Classification 1k / 10k / 100k records              | 0.12 / 1.14 / 14.78 ms | full summary + health score                          |
| Processing 1000 repos, 1ms mock latency, 15 workers | 76.9 ms                | throughput 13.0k repos/s, max concurrency exactly 15 |
| Processing with 10% transient failures              | 1.59 ms (no latency)   | retry overhead, no duplicate outcomes                |
| Processing cancelled at 50%                         | 0.93 ms                | completed work preserved, rest counted unprocessed   |

## Other approaches (context)

Earlier runs also measured `bun run`, `bun build --compile` (JIT) and
`bun compile` (AOT) - rows remain in `builds.csv`. scriptc wins those hands
down (~12x faster cold startup than `bun run`, 37x smaller than the JIT
executable). AOT is an honest **failure**: `bun compile` does not exist in Bun
1.4.5 and must not be confused with `bun build --compile`.

## Recommendation

Build with `--strict`. For this codebase it costs nothing (identical artifact,
+0.05 s on a cold build) and turns the strict contract into a permanent build
gate: any future `any`, dynamic-tier function or Node island fails the build
until it is typed or explicitly allow-commented with a reason. The
`build:scriptc` script and CI already build this way.
