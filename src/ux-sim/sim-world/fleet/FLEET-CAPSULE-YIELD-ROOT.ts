import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadFleetConductorPolicy, nodeAutopsy, nodeExecution, nodeHarvest, nodePlace, nodeReport, nodeRoute, readLedger, type ConductorPorts, type GoalRow, type Ledger } from "../../../kit/fleet-conductor/graph-nodes.js";
import type { SimWorldScenario } from "../types.js";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: "FLEET-CAPSULE-YIELD-ROOT", title: "Unmeasured work starts through a mission door",
  async run(ctx) {
    const dir = join(ctx.universeRoot, "state", "fleet-conductor");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const now = new Date("2026-12-13T12:00:00Z");
    const id = "SYNTHETIC-IMPLEMENT";
    const goal: GoalRow = { id, title: id, version: "test", kind: "implement", world: "fleet", priority: "P0", done: "Open a PR", route: "goal", why: "", status: "verified", attempts: 0, at: now.toISOString(), triedHosts: [] };
    const second = `${id}-SECOND`;
    const ledger: Ledger = { goals: { [id]: goal, [second]: { ...goal, id: second, title: second } }, batches: {}, pregates: {} };
    writeFileSync(join(dir, "ledger.json"), JSON.stringify(ledger));
    const policy = loadFleetConductorPolicy(undefined, ctx.universeRoot);
    const ports = { hosts: () => ["simulated-worker-a", "simulated-worker-b"], preemptible: () => false,
      missionAvailable: () => ({ door: "native", why: "synthetic" }),
      accountPin: () => ({ account: null, why: "synthetic" }),
      launch: () => ({ ok: true, detail: "synthetic" }),
      launchMission: () => ({ ok: true, id: "synthetic-mission" }),
    } as unknown as ConductorPorts;
    const d = { dir, now, policy, ports, runId: ctx.scenarioId };
    nodeExecution(d); nodePlace(d); nodePlace(d);
    const rows = Object.values(readLedger(d).batches);
    ctx.recorder.event("cold-start-placement", { paths: rows.map(b => b.executionPath), goals: rows.flatMap(b => b.goals) });
    const failedDir = join(ctx.universeRoot, "state", "failed-capsules");
    mkdirSync(failedDir, { recursive: true });
    const old = "HISTORICAL", fresh = "FRESH";
    const failedLedger: Ledger = { goals: {
      [fresh]: { ...goal, id: fresh, batch: "batch", status: "placed" },
      [old]: { ...goal, id: old, batch: "old-batch", status: "carded", cls: "unclassified", summary: "error TS2345" },
    }, batches: {
      batch: { id: "batch", host: "simulated-worker-a", goals: [fresh], at: now.toISOString(), state: "placed", account: null, executionPath: "capsule" },
      "old-batch": { id: "old-batch", host: "simulated-worker-b", goals: [old], at: now.toISOString(), state: "harvested", account: null, executionPath: "capsule" },
    }, pregates: {} };
    writeFileSync(join(failedDir, "ledger.json"), JSON.stringify(failedLedger));
    const failedPorts = { ...ports, readBatch: () => JSON.stringify({ envelopes: [{ id: fresh, state: "failed", summary: "error TS2345" }] }), mail: () => true };
    const failed = { ...d, dir: failedDir, ports: failedPorts };
    nodeHarvest(failed); nodeAutopsy(failed); nodeRoute(failed); nodeRoute(failed);
    const result = readLedger(failed).goals;
    const classified = result[fresh]?.cls === "verify/tsc-red" && result[fresh]?.status === "card" && result[old]?.cls === "verify/tsc-red" && result[old]?.status === "carded";
    ctx.recorder.event("capsule-failure-classification", { fresh: result[fresh], old: result[old] });
    const rateDir = join(ctx.universeRoot, "state", "yield-comparison");
    mkdirSync(rateDir, { recursive: true });
    const at = new Date(now.getTime() - policy.yield.prWindowMin * 60_000 / 2).toISOString();
    const evidence = (id: string) => ({ goal: id, class: "closed-with-evidence" as const, reason: "test evidence", wallMin: null, peakRssMb: null, body: "child-harness" as const });
    const history: Ledger = { goals: { [id]: goal }, pregates: {}, batches: {
      mission: { id: "mission", host: "simulated-worker-a", goals: ["M1", "M2"], at, finishedAt: at, state: "harvested", account: null, executionPath: "mission", hostClass: "local", goalKinds: { M1: "implement", M2: "implement" }, outcomes: [evidence("M1"), evidence("M2")] },
      capsule: { id: "capsule", host: "simulated-worker-b", goals: ["C1", "C2"], at, finishedAt: at, state: "harvested", account: null, executionPath: "capsule", hostClass: "local", goalKinds: { C1: "implement", C2: "implement" }, produced: { C1: "pr:73" } },
    } };
    writeFileSync(join(rateDir, "ledger.json"), JSON.stringify(history));
    nodeExecution({ ...d, dir: rateDir });
    const plan = JSON.parse(readFileSync(join(rateDir, "execution.json"), "utf8")) as { paths: { local: Record<string, string> } };
    ctx.recorder.event("pr-yield-selection", { selected: plan.paths.local.implement });
    const doorDir = join(ctx.universeRoot, "door", "fleet-conductor");
    rmSync(doorDir, { recursive: true, force: true }); mkdirSync(doorDir, { recursive: true });
    const doorGoals: Ledger = { goals: { [id]: { ...goal, goal: "Make the same change" }, [second]: { ...goal, id: second, goal: "Make the same change" } }, batches: {
      legacy: { id: "legacy", host: "older-worker", goals: ["LEGACY"], at, finishedAt: at, state: "harvested", account: null, executionPath: "capsule", hostClass: "local", goalKinds: { LEGACY: "implement" }, produced: { LEGACY: "pr:73" } },
    }, pregates: {} };
    writeFileSync(join(doorDir, "ledger.json"), JSON.stringify(doorGoals));
    const head = "a".repeat(40);
    const hostPorts = { ...ports,
      readBatch: (_host: string, batch: string) => { const row = readLedger({ dir: doorDir }).batches[batch]!; return JSON.stringify({ envelopes: [{ id: row.goals[0], state: "done", summary: `CHILD_RESULT ${row.goals[0]} pr=71 head=${head}` }] }); },
      readMission: (_host: string, batch: string) => { const row = readLedger({ dir: doorDir }).batches[batch]!; return { status: "done", summary: `CHILD_RESULT ${row.goals[0]} pr=72 head=${head}` }; },
      prView: () => ({ state: "OPEN", head, isDraft: true }),
    } as unknown as ConductorPorts;
    // 85d82af435 dispatches the preferred path first; 1/2 explores once in these two synthetic placements (not the unrelated flip margin).
    const door = { ...d, dir: doorDir, ports: hostPorts, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0.5 } } };
    nodeExecution(door); nodePlace(door); nodeHarvest(door); nodeHarvest(door); nodeReport(door);
    const doorRows = Object.values(readLedger(door).batches);
    const report = JSON.parse(readFileSync(join(ctx.universeRoot, "door", policy.yield.home, policy.yield.file), "utf8")) as { native_capability_pr_by_execution?: { local?: { implement?: { capsule?: { outputs: number; goals: number }, mission?: { outputs: number } } } } };
    const compared = report.native_capability_pr_by_execution?.local?.implement;
    const recorded = doorRows.filter(b => b.id !== "legacy");
    const doorProof = recorded.length === 2 && recorded.every(b => b.missionCapability === "native") && compared?.capsule?.outputs === 1 && compared.mission?.outputs === 1 && compared.capsule.goals === 1;
    ctx.recorder.event("native-door-yield", { doorRows, compared });
    return doorProof && classified && plan.paths.local.implement === "capsule" && rows.length === 2 && rows.every(row => row.executionPath === "mission") && rows.flatMap(row => row.goals).sort().join() === [id, second].sort().join()
      ? { ok: true } : { ok: false, reason: "Placement, PR yield, door evidence, or capsule failure classification did not converge", diff: JSON.stringify({ rows, selected: plan.paths.local.implement, fresh: result[fresh], old: result[old], doorRows, compared }) };
  },
}];
