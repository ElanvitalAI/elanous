# Reaction bench

Run a trusted scenario module with the bench report command:

```sh
bun scripts/bench-report.ts --reaction-run ./scenario.mjs --rounds 3 --out ./receipts.json
bun scripts/bench-report.ts --reaction ./receipts.json
```

The module exports a nonempty `arms` array of `{ provider, os, speedTier }` and an async `measure(arm, round)` function. Each invocation represents one scenario run and returns `{ stages: [{ stage, latencyMs }], misjudgments, completed }`. Latencies must be finite and nonnegative, misjudgments a nonnegative integer, and completed a boolean. A thrown error or invalid measurement is retained as a null measurement. The command runs sequentially and reserves a new output file (it will not overwrite an existing file), writes one receipt per run, then reads that file to print the comparison. A process interruption can leave an empty or incomplete output file; it must not be treated as a completed benchmark.

The completion share uses measured runs only; the adjacent column counts unmeasured runs. A group without measurements has no share. Reports reject malformed receipts, identifying their position and provider. These numbers are informational, not gates. Scenario modules execute arbitrary code; use only trusted modules. This interface does not itself operate a computer; the supplied scenario runner determines what happens.
