// SIM-WORLD supervisors · GOAL-SMALLFIX-1219-45700-PROOF:
// Proves that pipeline-check preserves unknown mission/capsule totals when the conductor ledger is missing or
// has missing/corrupt batches (e.g. {"goals":{}}), rather than falling back to 0 missions on reachable hosts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { judge, loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { collectFacts, type ProbePorts, type ProbeRoots } from '../../../kit/pipeline-check/probes.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runCase(root: string, ledgerBody: string | null) {
  const policy = loadPipelineCheckPolicy(undefined, doc => doc);
  const roots: ProbeRoots = { stateRoot: root, seatState: root, elanousHome: root, gitDir: root, home: root };
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  if (ledgerBody !== null) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), ledgerBody);
  }
  const ports: ProbePorts = {
    now: () => new Date('2026-12-19T12:00:00Z'),
    hosts: () => [{ host: 'host-a', down: false, loadPerCpu: 0, local: false }],
    prevBranches: () => [],
    exec: async argv => (argv[0] === 'ssh' ? '1\n2\n' : ''),
  };
  const facts = await collectFacts(policy, roots, ports);
  const verdict = judge(facts, policy);
  const check = verdict.stages.find(s => s.stage === 'implement')?.checks.find(c => c.measure === 'capsules');
  return { facts, verdict, check };
}

export async function runLedgerProof(ctx: SimWorldScenarioContext, extraCases: readonly [string, string][] = []): Promise<SimWorldScenarioOutcome> {
  const baseRoot = join(ctx.universeRoot, `${ctx.scenarioId}-${ctx.engine}-s${ctx.seed}`);

  // S1: valid ledger with placed missions + host capsules + routed feature goal counts both merged behaviours (5 missions + 2 capsules = 7 >= 6 -> severity 0).
  const batches: Record<string, unknown> = {};
  for (let i = 0; i < 5; i++) {
    batches[`m${i}`] = { state: 'placed', host: 'host-a', executionPath: 'mission', missionId: `m${i}`, at: '2026-12-19T11:59:00Z' };
  }
  const valid = await runCase(join(baseRoot, 'valid'), JSON.stringify({ goals: { f1: { status: 'routed', kind: 'implement' } }, batches }));
  if (valid.facts.measures.capsules !== 7 || valid.facts.hosts[0]?.capsules !== 7 || valid.check?.severity !== 0 || valid.facts.measures.conductor_feature_queue !== 1) {
    return fail('S1-valid-mission-count-mismatch', { capsules: valid.facts.measures.capsules, host: valid.facts.hosts[0], check: valid.check, featureQueue: valid.facts.measures.conductor_feature_queue });
  }

  // S2: missing ledger, missing batches ({"goals":{}}), array batches, corrupt batch row, and broken JSON all preserve unknown capsules and bottleneck.
  for (const [label, body] of [
    ['missing-file', null],
    ['missing-batches', JSON.stringify({ goals: {} })],
    ['array-batches', JSON.stringify({ goals: {}, batches: [] })],
    ['corrupt-batch-row', JSON.stringify({ goals: {}, batches: { b1: null } })],
    ['broken-json', '{broken'],
    ...extraCases,
  ] as const) {
    const res = await runCase(join(baseRoot, label), body);
    if (
      !res.facts.unreadable.conductor ||
      res.facts.measures.capsules !== null ||
      res.facts.measures.conductor_feature_queue !== null ||
      res.facts.hosts[0]?.capsules !== null ||
      res.check?.value !== null ||
      res.check?.severity !== null ||
      res.verdict.bottleneck !== 'unknown'
    ) {
      return fail(`S2-${label}-did-not-preserve-unknown`, {
        unreadable: res.facts.unreadable.conductor,
        capsules: res.facts.measures.capsules,
        host: res.facts.hosts[0],
        check: res.check,
        bottleneck: res.verdict.bottleneck,
      });
    }
  }

  // S3: valid ledger with empty batches object still counts reachable host capsules.
  const emptyBatches = await runCase(join(baseRoot, 'empty-batches'), JSON.stringify({ goals: {}, batches: {} }));
  if (emptyBatches.facts.measures.capsules !== 2 || emptyBatches.facts.hosts[0]?.capsules !== 2) {
    return fail('S3-empty-batches-lost-host-capsules', { capsules: emptyBatches.facts.measures.capsules, host: emptyBatches.facts.hosts[0] });
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SMALLFIX-1219-45700-PROOF',
  title: 'pipeline-check preserves unknown capsule/mission totals when conductor ledger batches are missing or corrupt',
  run: runLedgerProof,
}];
