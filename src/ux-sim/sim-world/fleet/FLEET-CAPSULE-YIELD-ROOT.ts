import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createMissionOutStore, runMissionOutWorker } from "../../../agent-mission/mission-out.js";
import { loadFleetConductorPolicy, nodeAutopsy, nodeExecution, nodeHarvest, nodePlace, nodeReport, nodeRoute, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow, type Ledger } from "../../../kit/fleet-conductor/graph-nodes.js";
import { WorkerRegistryStore } from "../../../nexus/worker-registry/store.js";
import { driveSiPipeline } from "../../../self-implement/stages/si-engine.js";
import { createWorkerFleet } from "../../../worker/fleet.js";
import { loadFleetBatchPolicy, runFleetBatch, type BatchResult } from "../../../worker/fleet-batch.js";
import { createChildHarnessFleetDriver, type ChildHarnessHost } from "../../../worker/fleet-child-harness.js";
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from "../../../worker/workdir-contract.js";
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
    const placedGoal: GoalRow = { ...goal, goal: "Make the same change" };
    const second = `${id}-SECOND`;
    const ledger: Ledger = { goals: { [id]: placedGoal, [second]: { ...placedGoal, id: second, title: second } }, batches: {}, pregates: {} };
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
    const old = "HISTORICAL", fresh = "FRESH", unknown = "UNKNOWN";
    const failedLedger: Ledger = { goals: {
      [fresh]: { ...goal, id: fresh, batch: "batch", status: "placed" },
      [old]: { ...goal, id: old, batch: "old-batch", status: "carded", cls: "unclassified", summary: "error TS2345" },
      [unknown]: { ...goal, id: unknown, batch: "unknown-batch", status: "placed" },
    }, batches: {
      batch: { id: "batch", host: "simulated-worker-a", goals: [fresh], at: now.toISOString(), state: "placed", account: null, executionPath: "capsule" },
      "old-batch": { id: "old-batch", host: "simulated-worker-b", goals: [old], at: now.toISOString(), state: "harvested", account: null, executionPath: "capsule" },
      "unknown-batch": { id: "unknown-batch", host: "simulated-worker-a", goals: [unknown], at: now.toISOString(), state: "placed", account: null, executionPath: "capsule" },
    }, pregates: {} };
    writeFileSync(join(failedDir, "ledger.json"), JSON.stringify(failedLedger));
    const failedPorts = { ...ports, readBatch: (_host: string, batch: string) => JSON.stringify({ envelopes: batch === "unknown-batch" ? [{ id: unknown, state: "failed", summary: "unrecognized failure output" }] : [{ id: fresh, state: "failed", summary: "error TS2345" }] }), mail: () => true };
    const failed = { ...d, dir: failedDir, ports: failedPorts };
    nodeHarvest(failed); nodeAutopsy(failed); nodeRoute(failed); nodeRoute(failed);
    const result = readLedger(failed).goals;
    const classified = result[fresh]?.cls === "verify/tsc-red" && result[fresh]?.status === "card" && result[old]?.cls === "verify/tsc-red" && result[old]?.status === "carded";
    const noUnclassifiedCard = result[unknown]?.cls === "unclassified" && result[unknown]?.status !== "card" && result[unknown]?.status !== "carded";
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
    nodeExecution({ ...d, dir: rateDir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } } });
    const stoppedPlan = JSON.parse(readFileSync(join(rateDir, "execution.json"), "utf8")) as { paths: { local: Record<string, string> } };
    rmSync(join(rateDir, "execution.json"), { force: true });
    nodeExecution({ ...d, dir: rateDir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0.5 } } });
    const plan = JSON.parse(readFileSync(join(rateDir, "execution.json"), "utf8")) as { paths: { local: Record<string, string> } };
    ctx.recorder.event("pr-yield-selection", { stopped: stoppedPlan.paths.local.implement, selected: plan.paths.local.implement });
    const doorDir = join(ctx.universeRoot, "door", "fleet-conductor");
    rmSync(doorDir, { recursive: true, force: true }); mkdirSync(doorDir, { recursive: true });
    const doorGoals: Ledger = { goals: { [id]: { ...goal, goal: "Make the same change" }, [second]: { ...goal, id: second, goal: "Make the same change" } }, batches: {
      legacy: { id: "legacy", host: "older-worker", goals: ["LEGACY"], at, finishedAt: at, state: "harvested", account: null, executionPath: "capsule", hostClass: "local", goalKinds: { LEGACY: "implement" }, produced: { LEGACY: "pr:73" } },
    }, pregates: {} };
    writeFileSync(join(doorDir, "ledger.json"), JSON.stringify(doorGoals));
    const head = "a".repeat(40);
    const launchedCapsules = new Map<string, readonly BatchGoalRow[]>();
    const launchedMissions = new Map<string, string>();
    const capsuleResults = new Map<string, BatchResult>();
    const missionResults = new Map<string, { status: "done" | "failed"; summary: string }>();
    const hostPorts = { ...ports,
      launch: (_host: string, batch: string, goals: readonly BatchGoalRow[]) => { launchedCapsules.set(batch, goals); return { ok: true, detail: "synthetic" }; },
      launchMission: (_host: string, batch: string, goalPrompt: string) => { launchedMissions.set(batch, goalPrompt); return { ok: true, id: `mission-${batch}` }; },
      readBatch: (_host: string, batch: string) => { const res = capsuleResults.get(batch); return res ? JSON.stringify(res) : null; },
      readMission: (_host: string, batch: string) => missionResults.get(batch) ?? { status: "running" as const, id: `mission-${batch}` },
      prView: () => ({ state: "OPEN", head, isDraft: true }),
    } as unknown as ConductorPorts;
    // 85d82af435 dispatches the preferred path first; 1/2 explores once in these two synthetic placements (not the unrelated flip margin).
    const door = { ...d, dir: doorDir, ports: hostPorts, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0.5 } } };
    nodeExecution(door); nodePlace(door);
    for (const [batch, goals] of launchedCapsules) {
      const capRoot = join(ctx.universeRoot, "door", "capsule-host", batch);
      const repo = join(capRoot, "repo");
      mkdirSync(repo, { recursive: true });
      const store = new WorkerRegistryStore(":memory:");
      const fakeHost: ChildHarnessHost = {
        git: (_cwd, args) => {
          if (args[0] === "worktree" && args[1] === "add") mkdirSync(args[4]!, { recursive: true });
          if (args[0] === "worktree" && args[1] === "remove") rmSync(args.at(-1)!, { recursive: true, force: true });
          return args[0] === "rev-parse" ? `${head}\n` : "";
        },
        prExists: () => true,
        prHead: () => ({ branch: "sim-branch", head, state: "OPEN", crossRepository: false }),
        start(_argv, _cwd, env) {
          const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
          child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
          void driveSiPipeline({
            runId: `cap-${batch}`, graphStateRoot: env.ELANOUS_STATE_DIR!, hasMainSync: () => false,
            reworkStep: async () => "implement", implementStep: async () => "gate",
            gateStep: async () => "review", reviewStep: async () => "land",
            enterLandPhase: () => ({
              mainSyncStep: async () => "open-pr", regateStep: async () => "open-pr",
              openPrStep: async () => "pr-opened", mergeStep: async () => "merged",
              getLandResult: () => ({ stage: "pr-opened", outcome: "completed", node: "open-pr", ok: true, prUrl: "https://github.com/o/r/pull/71", prNumber: 71 }),
            }),
            getIterationResult: () => undefined,
          }).then(res => {
            child.stdout.emit("data", Buffer.from(JSON.stringify({ ...res, runId: `cap-${batch}` }) + "\n"));
            child.emit("close", 0);
          }, err => { child.stderr.emit("data", Buffer.from(String(err))); child.emit("close", 1); });
          return child as unknown as ChildProcess;
        },
        rssBytes: () => null,
      };
      try {
        const fleet = createWorkerFleet({ store, drivers: [createChildHarnessFleetDriver(fakeHost)] });
        // The inline runner may itself use the operating instance; the simulated child must use its own universe.
        const facts = currentElanWorkdirFacts({ run: batch, repo, universe: "sim" });
        const workdir = resolveElanWorkdirContract({ ...facts, stateRoot: ctx.universeRoot, configDir: ctx.universeRoot, stateDirSource: "sim-world" }, loadElanWorkdirPolicy());
        capsuleResults.set(batch, await runFleetBatch({
          goals: goals.map(g => ({ id: g.id, goal: g.goal, engine: "graph" as const })),
          kind: "child-harness", params: { repo, workdir }, owner: "sim", fleet,
          host: { hostname: "simulated-worker-b", totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
          policy: loadFleetBatchPolicy(), sleep: () => new Promise(r => setTimeout(r, 2)),
        }));
      } finally { store.close(); }
    }
    for (const [batch, goalPrompt] of launchedMissions) {
      const mRoot = join(ctx.universeRoot, "door", "mission-host", batch);
      const mRepo = join(mRoot, "repo");
      mkdirSync(mRepo, { recursive: true });
      const mStore = createMissionOutStore(mRoot);
      const rec = mStore.create({
        agent: "codex", cwd: mRepo, prompt: goalPrompt,
        outputPath: join(mRoot, "internal.md"), targetOutputPath: join(mRoot, "result.md"),
      });
      await runMissionOutWorker(mRoot, rec.missionId, async (_rec, prompt) => {
        const match = /CHILD_RESULT (\S+) pr=/.exec(prompt);
        const reply = match ? `CHILD_RESULT ${match[1]} pr=72 head=${head}` : "no goal";
        writeFileSync(rec.outputPath, reply, { mode: 0o600 });
        return { code: 0 };
      });
      const doneRec = mStore.read(rec.missionId);
      missionResults.set(batch, {
        status: doneRec?.status === "completed" ? "done" : "failed",
        summary: doneRec?.result ?? readFileSync(rec.targetOutputPath, "utf8"),
      });
    }
    nodeHarvest(door); nodeHarvest(door); nodeReport(door);
    const doorRows = Object.values(readLedger(door).batches);
    const report = JSON.parse(readFileSync(join(ctx.universeRoot, "door", policy.yield.home, policy.yield.file), "utf8")) as { native_capability_pr_by_execution?: { local?: { implement?: { capsule?: { outputs: number; goals: number }, mission?: { outputs: number } } } } };
    const compared = report.native_capability_pr_by_execution?.local?.implement;
    const recorded = doorRows.filter(b => b.id !== "legacy");
    const doorProof = recorded.length === 2 && recorded.every(b => b.missionCapability === "native") && compared?.capsule?.outputs === 1 && compared.mission?.outputs === 1 && compared.capsule.goals === 1;
    ctx.recorder.event("native-door-yield", { doorRows, compared });
    return doorProof && classified && noUnclassifiedCard && stoppedPlan.paths.local.implement === "mission" && plan.paths.local.implement === "capsule" && rows.length === 2 && rows.every(row => row.executionPath === "mission") && rows.flatMap(row => row.goals).sort().join() === [id, second].sort().join()
      ? { ok: true } : { ok: false, reason: "Placement, PR yield, door evidence, or capsule failure classification did not converge", diff: JSON.stringify({ rows, stopped: stoppedPlan.paths.local.implement, selected: plan.paths.local.implement, fresh: result[fresh], old: result[old], unknown: result[unknown], doorRows, compared }) };
  },
}];
