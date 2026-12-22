// SIM-WORLD supervisors · LOOP-AGENT-SCALE-OUT (0.4.1 P0 · WORKER-UNIFY §6):
// Exercises the shipped graphs/loop-agents/judge-butler/agent.yaml `scale:` block through the shared
// `createAgentScaleOutExecutor` + `ScaleOutExecutor` + real SQLite `WorkerRegistryStore` + `UnifiedWorkerRegistry`
// (`els` tab projection) with zero per-agent TS and independent literal expectations across seeds 1..5 and both engines.
import { join, resolve } from 'node:path';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import {
  leaseWorkerIdFor,
  shardKeyFor,
  type GuardianBudgetGate,
  type LeasedCapsule,
  type ScaleHostCapacity,
  type ScaleWorkItem,
} from '../../../kit/loop-scale-out/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { createAgentScaleOutExecutor, runScaleOutDispatchTick } from '../../../loop-agent/v3/scale-out-kind.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MINUTE_MS = 60_000; // not-policy: unit conversion (1 minute in ms)
const STEP_MS = 5_000; // not-policy: simulation clock step

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeHex40(n: number): string {
  return n.toString(16).padStart(40, '0');
}

function fail(reason: string, diff: unknown): SimWorldScenarioOutcome {
  return { ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-LOOP-SCALE-OUT',
    title: 'Judging burst (60 candidates + 20 E4 + 6 security) via shared scale-out executor, WorkerRegistryStore lease/fence, els tabs, crash recovery, scale-to-0, and guardian budget refusal',
    async run(ctx) {
      const rng = mulberry32(ctx.seed * 7919 + (ctx.engine === 'graph' ? 17 : 3));
      const lint = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), {
        triggersDir: join(REPO, 'graphs', 'triggers'),
      });
      if (!lint.ok || !lint.compiled?.scale) {
        return fail('judge-butler agent.yaml scale lint failed', { ok: lint.ok, errors: lint.errors, scale: lint.compiled?.scale });
      }
      const agent = lint.compiled;
      // b149fd19ae / #43006: retry and parking policy are part of the compiled scale contract.
      const scaleLiteralExpected = { queueAgeTargetMin: 10, maxParallel: 8, perHost: 4, shardBy: 'cell+head', leaseTtlMin: 2,
        retryMax: 2, retryBackoffMin: 10, parkMin: 240, elan: { template: 'scale-capsule-task', kinds: ['judge-candidate', 'e4-run'] } };
      if (JSON.stringify(agent.scale) !== JSON.stringify(scaleLiteralExpected)) {
        return fail('judge-butler scale policy mismatch', { got: agent.scale, expected: scaleLiteralExpected });
      }

      let nowMs = Date.parse('2026-12-01T00:00:00.000Z');
      const registry = new WorkerRegistryStore(':memory:', () => new Date(nowMs));
      const elsRegistry = createUnifiedWorkerRegistry({ now: () => new Date(nowMs) });

      try {
        // Register two synthetic worker hosts in canonical WorkerRegistryStore (no hardcoded infra host literals).
        const hosts: ScaleHostCapacity[] = [
          { name: 'sim-host-a', freeSlots: 4, healthy: true },
          { name: 'sim-host-b', freeSlots: 4, healthy: true },
        ];
        for (const h of hosts) {
          registry.upsertHost({
            name: h.name,
            principal: `principal-${h.name}`,
            elsEndpoint: `http://127.0.0.1:${h.name === 'sim-host-a' ? 8791 : 8792}`,
            heartbeatTtlMs: 3_600_000,
          });
        }

        const executor = createAgentScaleOutExecutor(agent, {
          registry,
          elsRegistry,
          now: () => nowMs,
        });

        let spentUsd = 0;
        let budgetCeilingUsd = 500;
        const budgetGate: GuardianBudgetGate = {
          authorize: (req) => {
            if (spentUsd + req.item.estCostUsd > budgetCeilingUsd) {
              return { ok: false, reason: 'guardian-budget-exceeded' };
            }
            spentUsd += req.item.estCostUsd;
            return { ok: true };
          },
        };

        // Synthetic judging burst: 60 judge candidates + 20 E4 runs + 6 security reviews = 86 simultaneous items.
        const burst: ScaleWorkItem[] = [];
        const jitter = (base: number, span: number) => base + Math.floor(rng() * span);
        for (let i = 1; i <= 60; i++) {
          burst.push({
            id: `cand-${i}`,
            kind: 'judge-candidate',
            cell: `CELL-J${String(i).padStart(2, '0')}`,
            head: makeHex40(1000 + i),
            pr: 42000 + i,
            enqueuedAtMs: nowMs,
            estDurationMs: jitter(18_000, 10_000),
            estCostUsd: 0.25,
          });
        }
        for (let i = 1; i <= 20; i++) {
          burst.push({
            id: `e4-${i}`,
            kind: 'e4-run',
            cell: `CELL-E${String(i).padStart(2, '0')}`,
            head: makeHex40(2000 + i),
            pr: 42100 + i,
            enqueuedAtMs: nowMs,
            estDurationMs: jitter(30_000, 12_000),
            estCostUsd: 0.5,
          });
        }
        for (let i = 1; i <= 6; i++) {
          burst.push({
            id: `sec-${i}`,
            kind: 'security-review',
            cell: `CELL-S${String(i).padStart(2, '0')}`,
            head: makeHex40(3000 + i),
            pr: 42200 + i,
            enqueuedAtMs: nowMs,
            estDurationMs: jitter(35_000, 15_000),
            estCostUsd: 1.0,
          });
        }

        // Duplicate cell+head submission must coalesce (0 duplicate leases / 0 double-signs).
        const dupItem: ScaleWorkItem = { ...burst[0]!, id: 'cand-1-dup' };
        executor.enqueue([...burst, dupItem], nowMs);

        // External commit ledger verifying each shardKey is written at most once (0 double-signs).
        const commitCounts = new Map<string, number>();
        const finishAt = new Map<string, number>(); // capsuleId -> completion timestamp
        let killedVictim: LeasedCapsule | null = null;
        let staleZombieRejectedBeforeCommit = false;
        let staleZombieRejectedAfterCommit = false;
        let concurrentOwnerRejected = false;
        let elsTabParityBroken = false;
        let parallelCapBroken = false;
        let hostCapBroken = false;

        // Simulation loop until burst drains (bounded by 360 ticks = 30 min virtual time).
        for (let tick = 0; tick < 360; tick++) {
          const spawned = runScaleOutDispatchTick(executor, { hosts, budgetGate, nowMs });
          for (const cap of spawned) {
            finishAt.set(cap.capsuleId, nowMs + cap.item.estDurationMs);
          }

          // Verify real-time WorkerRegistryStore concurrency, host slots, and els tab parity.
          const liveReg = executor.activeRegistryWorkers();
          const liveTabs = executor.activeElsTabs();
          if (liveReg.length !== liveTabs.length) elsTabParityBroken = true;
          if (liveReg.length > 8) parallelCapBroken = true;
          const byHost = new Map<string, number>();
          for (const w of liveReg) {
            if (w.host) byHost.set(w.host, (byHost.get(w.host) ?? 0) + 1);
          }
          for (const count of byHost.values()) {
            if (count > 4) hostCapBroken = true;
          }

          // On tick 0, verify direct WorkerRegistryStore concurrent second-writer attempt fails closed.
          if (tick === 0 && spawned[0]) {
            const target = spawned[0]!;
            try {
              registry.registerWorker({
                id: leaseWorkerIdFor(agent.id, target.shardKey),
                kind: 'pane-agent',
                host: target.host,
                parent: agent.id,
                owner: 'rogue-second-writer',
              });
            } catch {
              concurrentOwnerRejected = true;
            }
          }

          // Inject exactly 1 capsule crash on tick 1 so its lease expires after lease_ttl_min (5m) and reassigns once.
          if (tick === 1 && !killedVictim) {
            const candidate = executor.activeLeases()[0];
            if (candidate) {
              killedVictim = candidate;
              executor.killCapsule(candidate.capsuleId, nowMs, 'injected-capsule-crash');
              finishAt.delete(candidate.capsuleId);
            }
          }

          // Once the killed victim has been reassigned (generation === 2), prove stale generation=1 zombie cannot commit!
          if (killedVictim && !staleZombieRejectedBeforeCommit) {
            const currentRow = registry.getWorker(killedVictim.workerId);
            if (currentRow && currentRow.generation > killedVictim.generation) {
              const staleRes = executor.commitLease(killedVictim, nowMs, (leased) => {
                commitCounts.set(leased.shardKey, (commitCounts.get(leased.shardKey) ?? 0) + 1);
              });
              staleZombieRejectedBeforeCommit = !staleRes.ok && staleRes.reason === 'stale-generation';
            }
          }

          // Complete capsules whose virtual work finished at nowMs.
          for (const cap of [...executor.activeLeases()]) {
            const doneAt = finishAt.get(cap.capsuleId);
            if (doneAt !== undefined && nowMs >= doneAt) {
              const res = executor.commitLease(cap, nowMs, (leased) => {
                commitCounts.set(leased.shardKey, (commitCounts.get(leased.shardKey) ?? 0) + 1);
              });
              if (!res.ok) return fail('active healthy capsule failed commit', { cap, res });
              finishAt.delete(cap.capsuleId);
            }
          }

          if (executor.queuedItems().length === 0 && executor.activeLeases().length === 0) break;
          nowMs += STEP_MS;
        }

        // Verify zombie commit attempt AFTER legitimate completion is also rejected (0 double-signs).
        if (killedVictim) {
          const postRes = executor.commitLease(killedVictim, nowMs, (leased) => {
            commitCounts.set(leased.shardKey, (commitCounts.get(leased.shardKey) ?? 0) + 1);
          });
          staleZombieRejectedAfterCommit = !postRes.ok && postRes.reason === 'already-committed';
        }

        const activeAfterDrain = executor.activeRegistryWorkers().length;
        const tabsAfterDrain = executor.activeElsTabs().length;
        const scaledToZeroBeforeBudget = executor.metrics.scaledToZeroCount;

        // Now exhaust guardian budget and inject 2 new items -> guardian refuses without spawning or dropping.
        budgetCeilingUsd = spentUsd;
        const budgetItems: ScaleWorkItem[] = [
          {
            id: 'budget-1',
            kind: 'judge-candidate',
            cell: 'CELL-BUDGET-01',
            head: makeHex40(9001),
            enqueuedAtMs: nowMs,
            estDurationMs: 20_000,
            estCostUsd: 1.0,
          },
          {
            id: 'budget-2',
            kind: 'e4-run',
            cell: 'CELL-BUDGET-02',
            head: makeHex40(9002),
            enqueuedAtMs: nowMs,
            estDurationMs: 30_000,
            estCostUsd: 1.0,
          },
        ];
        const overBudgetSpawned = runScaleOutDispatchTick(executor, {
          incoming: budgetItems,
          hosts,
          budgetGate,
          nowMs,
        });

        const doubleSigns = [...commitCounts.values()].filter((n) => n > 1).length;
        const droppedShards = executor.droppedShardCount();
        const maxQueueAgeMin = Math.round((executor.metrics.maxQueueAgeMs / MINUTE_MS) * 100) / 100;
        const victimShardKey = killedVictim ? shardKeyFor('cell+head', killedVictim.item) : null;
        const victimCommitCount = victimShardKey ? (commitCounts.get(victimShardKey) ?? 0) : 0;

        const actual = {
          completedTotal: executor.metrics.completedTotal,
          completedJudge: executor.metrics.completedByKind['judge-candidate'],
          completedE4: executor.metrics.completedByKind['e4-run'],
          completedSecurity: executor.metrics.completedByKind['security-review'],
          queueAgeWithinTarget: executor.metrics.maxQueueAgeMs <= 10 * MINUTE_MS,
          peakParallelWithinCap: executor.metrics.peakParallel >= 2 && executor.metrics.peakParallel <= 8 && !parallelCapBroken,
          perHostWithinCap: !hostCapBroken && Object.values(executor.metrics.peakPerHost).every((n) => n <= 4),
          elsTabParityOk: !elsTabParityBroken && executor.metrics.elsTabsOpened >= 87,
          doubleSigns,
          duplicateCoalesced: executor.metrics.duplicateCoalesced,
          concurrentOwnerRejected,
          capsuleDeaths: executor.metrics.capsuleDeaths,
          reassignedCount: executor.metrics.reassignedCount,
          victimCommitCount,
          staleZombieRejectedBeforeCommit,
          staleZombieRejectedAfterCommit,
          activeAfterDrain,
          tabsAfterDrain,
          scaledToZero: scaledToZeroBeforeBudget >= 1,
          overBudgetSpawned: overBudgetSpawned.length,
          budgetRefused: executor.metrics.budgetRefusedCount >= 1,
          droppedShards,
        };
        const expected = {
          completedTotal: 86,
          completedJudge: 60,
          completedE4: 20,
          completedSecurity: 6,
          queueAgeWithinTarget: true,
          peakParallelWithinCap: true,
          perHostWithinCap: true,
          elsTabParityOk: true,
          doubleSigns: 0,
          duplicateCoalesced: 1,
          concurrentOwnerRejected: true,
          capsuleDeaths: 1,
          reassignedCount: 1,
          victimCommitCount: 1,
          staleZombieRejectedBeforeCommit: true,
          staleZombieRejectedAfterCommit: true,
          activeAfterDrain: 0,
          tabsAfterDrain: 0,
          scaledToZero: true,
          overBudgetSpawned: 0,
          budgetRefused: true,
          droppedShards: 0,
        };

        const ok = JSON.stringify(actual) === JSON.stringify(expected);
        ctx.recorder.event('loop-scale-out:summary', {
          seed: ctx.seed,
          engine: ctx.engine,
          maxQueueAgeMin,
          peakParallel: executor.metrics.peakParallel,
          peakPerHost: executor.metrics.peakPerHost,
          actual,
          expected,
          ok,
        });
        return ok
          ? { ok: true }
          : fail('SUP-LOOP-SCALE-OUT expectation mismatch', { maxQueueAgeMin, actual, expected });
      } finally {
        elsRegistry.dispose();
        registry.close();
      }
    },
  },
];
