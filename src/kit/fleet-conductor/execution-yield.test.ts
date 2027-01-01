import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseFleetConductorPolicyText } from "./index.js";
import { fleetConductorPolicyPath, loadFleetConductorPolicy } from "./graph-nodes.js";
import { dispatchPath, executionYield, preferredExecution, type ExecutionBatch } from "./execution-yield.js";

const policy = loadFleetConductorPolicy().yield;
test("exploration zero stops capsule preference; positive exploration keeps established preferences and measurements", () => {
  expect(preferredExecution(undefined, undefined, policy).path).toBe("mission");
  expect(preferredExecution(undefined, "capsule", policy).path).toBe("mission");
  const totals = (rate: number) => ({ goals: 1, outputs: rate, rate });
  expect(preferredExecution({ mission: totals(0), capsule: totals(1) }, undefined, policy).path).toBe("mission");
  expect(preferredExecution({ mission: totals(1), capsule: totals(0) }, undefined, policy).path).toBe("mission");
  const active = { ...policy, explorationShare: 0.05 };
  expect(preferredExecution(undefined, "capsule", active).path).toBe("capsule");
  expect(preferredExecution({ mission: totals(0), capsule: totals(1) }, undefined, active).path).toBe("capsule");
  expect(preferredExecution({ mission: totals(1), capsule: totals(0) }, undefined, active).path).toBe("mission");
  expect(Array.from({ length: 40 }, (_, i) => dispatchPath("mission", i, policy.explorationShare)).every(p => p === "mission")).toBe(true);
});

test("exploration accepts zero but rejects negative and upper boundary", () => {
  const text = readFileSync(fleetConductorPolicyPath(), "utf8");
  const read = (value: string) => parseFleetConductorPolicyText(text.replace("exploration_share: 0\n", `exploration_share: ${value}\n`), doc => doc);
  expect(read("0").yield.explorationShare).toBe(0);
  expect(() => read("-0.01")).toThrow();
  expect(() => read("0.5")).toThrow();
  expect(() => read("unknown")).toThrow();
  for (const value of ["0", "-1", "unknown"]) {
    const invalid = text.replace(/pr_window_min: [^\n]*/, `pr_window_min: ${value}`);
    expect(() => parseFleetConductorPolicyText(invalid, doc => doc)).toThrow();
  }
});

test("PR yield excludes evidence-only and malformed artifacts, and deduplicates repeated PRs", () => {
  const at = "2026-12-13T12:00:00Z";
  const batch: ExecutionBatch = { at, finishedAt: at, executionPath: "capsule", hostClass: "local",
    goalKinds: { A: "implement", B: "implement", C: "implement", D: "implement", E: "implement" },
    produced: { A: "pr:12", B: "pr:12", C: "pr:unknown", D: "pr:0" },
    outcomes: [{ goal: "E", class: "closed-with-evidence", reason: "test evidence", wallMin: null, peakRssMb: null, body: "child-harness" }] };
  expect(executionYield([batch], at, "pr").local.implement?.capsule).toEqual({ goals: 3, outputs: 1, rate: 1 / 3 });
  expect(executionYield([batch], at).local.implement?.capsule).toEqual({ goals: 5, outputs: 4, rate: 0.8 });
  expect(executionYield([{ ...batch, goalKinds: { C: "implement" } }], at, "pr").local.implement).toBeUndefined();
  expect(executionYield([{ ...batch, produced: "unknown" } as unknown as ExecutionBatch], at, "pr").local.implement).toBeUndefined();
  expect(executionYield([batch], "2026-12-14T00:00:00Z", "pr").local.implement).toBeUndefined();
  expect(executionYield([batch], at, "pr", "2026-12-13T11:59:59Z").local.implement).toBeUndefined();
  expect(executionYield([{ ...batch, finishedAt: "unknown" }], at, "pr").local.implement).toBeUndefined();
  expect(executionYield([batch], "unknown", "pr").local.implement).toBeUndefined();
});

test("officially cancelled goals are excluded from execution yield", () => {
  const at = "2026-12-23T12:00:00Z";
  const batch: ExecutionBatch = { at, finishedAt: at, executionPath: "mission", hostClass: "local",
    goalKinds: { CANCELLED: "implement" },
    outcomes: [{ goal: "CANCELLED", class: "cancelled", reason: "official cancellation", wallMin: null, peakRssMb: null, body: "child-harness" }] };
  expect(executionYield([batch], at).local.implement).toBeUndefined();
});

test("capsule preflight refusals are excluded from execution yield", () => {
  const at = "2026-12-23T12:00:00Z";
  const batch: ExecutionBatch = { at, finishedAt: at, executionPath: "capsule", hostClass: "local",
    goalKinds: { REFUSED: "implement", OK: "implement" },
    produced: { OK: "pr:42" },
    outcomes: [{ goal: "REFUSED", class: "preflight", reason: "preflight refused", wallMin: null, peakRssMb: null, body: "child-harness" }] };
  expect(executionYield([batch], at, "pr").local.implement?.capsule).toEqual({ goals: 1, outputs: 1, rate: 1 });
  expect(executionYield([batch], at).local.implement?.capsule).toEqual({ goals: 1, outputs: 1, rate: 1 });
});
