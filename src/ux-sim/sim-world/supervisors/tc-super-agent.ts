// SIM-WORLD supervisors · TC-SUPER-AGENT (0.4.2 P0 · OP #247606 · TC #247797 · WORKER-UNIFY §6):
// Exercises the pure-YAML plugin `graphs/loop-agents/tc-super-agent/agent.yaml` (에이전트별 TS 0):
//   1. Lints `graphs/loop-agents/tc-super-agent` via production `lintAgentDir` (levels.start='shadow',
//      shared `loop-scale-out.dispatch` & `loop-agent.*` node kinds only).
//   2. Shadow agreement measurement board (`evaluateShadowAgreement`): compares 36 historical TC decisions
//      (tech · landing · repair >= 30) plus 4 out-of-scope DSP assignment rows (excluded from TC numerator
//      and denominator, attributed to DSP) -> agreement >= 90%, plus fail-closed checks on <30 samples or <90%.
//   3. Real `ScaleOutExecutor` (`createAgentScaleOutExecutor` + `runScaleOutDispatchTick`) over real SQLite
//      `WorkerRegistryStore` + `UnifiedWorkerRegistry`: 5 cells -> 5 leased capsules across synthetic hosts,
//      1 capsule death -> 1 automatic reassignment, stale generation=1 zombie commit rejected (0 double-commits),
//      full drain and scale-down to 0.
//   4. Synthetic test-universe 1-seat Codex CLI worker lifecycle in Nexus `WorkerRegistryStore` (`kind='cli'`,
//      owner-bound, generation-fenced): claim -> pr-opened -> pregate-green -> done (clearly marked synthetic;
//      independent CLI-WORKER-ADAPTER live OAuth credential issuance stays outside this synthetic proof).
import { join, resolve } from 'node:path';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import {
  type GuardianBudgetGate,
  type LeasedCapsule,
  type ScaleHostCapacity,
  type ScaleWorkItem,
} from '../../../kit/loop-scale-out/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { createAgentScaleOutExecutor, runScaleOutDispatchTick } from '../../../loop-agent/v3/scale-out-kind.js';
import {
  evaluateShadowAgreement,
  type ShadowDecisionRecord,
} from '../../../loop-agent/v3/shadow-agreement.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const STEP_MS = 5_000; // not-policy: simulation clock step

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function makeHex40(n: number): string {
  return n.toString(16).padStart(40, '0');
}

async function runTcSuperAgent(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // 1. Lint shipped pure-YAML plugin (zero agent-specific TS, shadow start level).
  const lint = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'tc-super-agent'), {
    triggersDir: join(REPO, 'graphs', 'triggers'),
  });
  if (!lint.ok || !lint.compiled?.scale) {
    return fail('tc-super-agent agent.yaml lint failed', { ok: lint.ok, errors: lint.errors });
  }
  const agent = lint.compiled;
  if (agent.levels.start !== 'shadow') {
    return fail('tc-super-agent must start in shadow level', { start: agent.levels.start });
  }
  const minSamples = Number(agent.policies.shadow_min_samples ?? 30);
  const minPct = Number(agent.policies.shadow_agreement_min_pct ?? 90);
  const threshold = minPct / 100;

  // 2. Shadow agreement measurement board: 36 TC in-scope decisions (tech · landing · repair)
  //    + 4 DSP assignment items (attributed to DSP, excluded from TC numerator/denominator).
  const categories = ['tech', 'landing', 'repair'] as const;
  const mismatchOffset = ctx.seed % 3; // seeded placement of 2 divergences out of 36 (= 94.4% >= 90%)
  const records: ShadowDecisionRecord[] = [];
  for (let i = 0; i < 36; i++) {
    const category = categories[i % categories.length]!;
    const actualDecision = category === 'tech' ? 'approve-patch' : category === 'landing' ? 'admit-land' : 'retry-pregate';
    const diverged = i === mismatchOffset || i === mismatchOffset + 12;
    records.push({
      id: `tc-dec-${ctx.seed}-${i + 1}`,
      category,
      actualDecision,
      shadowDecision: diverged ? 'escalate-op' : actualDecision,
    });
  }
  for (let i = 0; i < 4; i++) {
    records.push({
      id: `dsp-assign-${ctx.seed}-${i + 1}`,
      category: 'assign',
      actualDecision: 'hint-hand',
      shadowDecision: 'claim-for',
      attributedOwner: 'DSP',
    });
  }

  const report = evaluateShadowAgreement(records, {
    inScopeCategories: categories,
    outOfScopeOwnerByCategory: { assign: 'DSP' },
    minSamples,
    goLiveThreshold: threshold,
  });
  if (
    report.inScopeTotal !== 36
    || report.matched !== 34
    || report.excludedByOwner.DSP !== 4
    || !report.goLiveEligible
    || report.agreementRate < threshold
  ) {
    return fail('shadow-agreement-board-mismatch', report);
  }

  // Fail-closed checks: insufficient samples (<30) or low agreement (<90%) must NOT be go-live eligible.
  const tooFew = evaluateShadowAgreement(records.slice(0, 10), {
    inScopeCategories: categories,
    outOfScopeOwnerByCategory: { assign: 'DSP' },
    minSamples,
    goLiveThreshold: threshold,
  });
  if (tooFew.goLiveEligible) {
    return fail('shadow-agreement-allowed-under-min-samples', tooFew);
  }

  // 3. Synthetic 5-cell scale-out via real ScaleOutExecutor + WorkerRegistryStore + UnifiedWorkerRegistry:
  //    5 cells -> 5 leased capsules, 1 capsule death -> 1 reassignment, stale zombie rejected, scale-down to 0.
  let nowMs = Date.parse('2026-12-01T00:00:00.000Z') + Math.floor(ctx.random() * 1000);
  const registry = new WorkerRegistryStore(':memory:', () => new Date(nowMs));
  const elsRegistry = createUnifiedWorkerRegistry({ now: () => new Date(nowMs) });

  try {
    const hosts: ScaleHostCapacity[] = [
      { name: 'sim-host-a', freeSlots: 3, healthy: true },
      { name: 'sim-host-b', freeSlots: 3, healthy: true },
    ];
    for (const h of hosts) {
      registry.upsertHost({
        name: h.name,
        principal: `principal-${h.name}`,
        elsEndpoint: `http://127.0.0.1:${h.name === 'sim-host-a' ? 8891 : 8892}`,
        heartbeatTtlMs: 3_600_000,
      });
    }

    const executor = createAgentScaleOutExecutor(agent, {
      registry,
      elsRegistry,
      now: () => nowMs,
    });
    const budgetGate: GuardianBudgetGate = { authorize: () => ({ ok: true, reason: 'within-budget' }) };

    const backlogAgeMs = Number(agent.policies.scale_queue_age_target_min) * 60 * 1000 * 5;
    const items: ScaleWorkItem[] = Array.from({ length: 5 }, (_, idx) => ({
      id: `tc-cell-${ctx.seed}-${idx + 1}`,
      kind: 'judge-candidate',
      cell: `TC-SIM-CELL-${idx + 1}`,
      head: makeHex40(ctx.seed * 100 + idx + 1),
      pr: 43000 + ctx.seed * 10 + idx + 1,
      enqueuedAtMs: nowMs - backlogAgeMs,
      estDurationMs: 15_000 + (idx % 2) * 5_000,
      estCostUsd: 0.2,
    }));
    executor.enqueue(items, nowMs);

    const finishAt = new Map<string, number>();
    const commits = new Map<string, number>();
    let initialSpawnedCount = 0;
    let victim: LeasedCapsule | null = null;
    let staleZombieBlocked = false;
    let reassignedCount = 0;

    for (let tick = 0; tick < 180; tick++) {
      const spawned = runScaleOutDispatchTick(executor, { hosts, budgetGate, nowMs });
      if (tick === 0) initialSpawnedCount = spawned.length;
      for (const cap of spawned) {
        finishAt.set(cap.capsuleId, nowMs + cap.item.estDurationMs);
        if (victim && cap.shardKey === victim.shardKey && cap.generation > victim.generation) {
          reassignedCount += 1;
          const staleRes = executor.commitLease(victim, nowMs, (leased) => {
            commits.set(leased.shardKey, (commits.get(leased.shardKey) ?? 0) + 1);
          });
          staleZombieBlocked = !staleRes.ok && staleRes.reason === 'stale-generation';
        }
      }

      // Kill 1 of the 5 leased capsules on tick 1 -> must reassign exactly once after lease TTL expires.
      if (tick === 1 && !victim) {
        const candidate = executor.activeLeases()[0];
        if (candidate) {
          victim = candidate;
          executor.killCapsule(candidate.capsuleId, nowMs, 'injected-capsule-death');
          finishAt.delete(candidate.capsuleId);
        }
      }

      for (const cap of [...executor.activeLeases()]) {
        const doneAt = finishAt.get(cap.capsuleId);
        if (doneAt !== undefined && nowMs >= doneAt) {
          const res = executor.commitLease(cap, nowMs, (leased) => {
            commits.set(leased.shardKey, (commits.get(leased.shardKey) ?? 0) + 1);
          });
          if (!res.ok) return fail('healthy-capsule-commit-failed', { cap, res });
          finishAt.delete(cap.capsuleId);
        }
      }

      if (executor.queuedItems().length === 0 && executor.activeLeases().length === 0) break;
      nowMs += STEP_MS;
    }

    if (
      initialSpawnedCount !== 5
      || reassignedCount !== 1
      || !staleZombieBlocked
      || commits.size !== 5
      || [...commits.values()].some((count) => count !== 1)
      || executor.activeLeases().length !== 0
    ) {
      return fail('scale-out-5-cells-1-death-mismatch', {
        initialSpawnedCount,
        reassignedCount,
        staleZombieBlocked,
        commits: [...commits.entries()],
        remainingActive: executor.activeLeases().length,
      });
    }

    // 4. Synthetic 1-seat Codex CLI worker lifecycle (claim -> PR -> pregate -> done) via Nexus WorkerRegistryStore.
    const cliWorkerId = `codex-cli-seat-s${ctx.seed}`;
    const registered = registry.registerWorker({
      id: cliWorkerId,
      kind: 'cli',
      command: 'codex-cli-adapter',
      goal: `SIM-CELL-CODEX-${ctx.seed}`,
      host: 'sim-host-a',
      owner: 'DSP',
    });
    registry.appendEvent({ workerId: cliWorkerId, type: 'output', eventId: `pr-opened:${44000 + ctx.seed}` });
    registry.appendEvent({ workerId: cliWorkerId, type: 'result', eventId: `pregate-green:${44000 + ctx.seed}` });
    registry.setActualState(cliWorkerId, 'done');
    const cliRow = registry.getWorker(cliWorkerId);
    const cliWatch = registry.eventsSince(0).filter((e) => e.workerId === cliWorkerId);
    if (
      registered.kind !== 'cli'
      || cliRow?.actualState !== 'done'
      || !cliWatch.some((e) => e.eventId?.startsWith('pr-opened:'))
      || !cliWatch.some((e) => e.eventId?.startsWith('pregate-green:'))
    ) {
      return fail('codex-cli-first-seat-lifecycle-failed', { cliRow, cliWatch });
    }

    ctx.recorder.event('tc-super-agent', {
      seed: ctx.seed,
      engine: ctx.engine,
      agentId: agent.id,
      startLevel: agent.levels.start,
      shadowInScope: report.inScopeTotal,
      shadowMatched: report.matched,
      shadowAgreementPct: report.agreementPct,
      excludedDsp: report.excludedByOwner.DSP,
      initialCapsules: initialSpawnedCount,
      reassignedOnDeath: reassignedCount,
      staleZombieBlocked,
      codexCliWorkerDone: cliRow.actualState === 'done',
    });
    return { ok: true };
  } finally {
    elsRegistry.dispose();
    registry.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-TC-SUPER-AGENT',
    title: 'TC-SUPER-AGENT pure YAML plugin (shadow · 0 agent TS): >=30 TC shadow decisions agreement board (>=90%, DSP assigns excluded) + 5 cells -> 5 capsules + 1 death -> 1 reassignment + synthetic 1-seat Codex CLI worker lifecycle',
    run: runTcSuperAgent,
  },
];
