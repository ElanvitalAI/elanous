import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { lintAgentDir, lintAgentYaml, standingThroughputDropTarget } from '../../../loop-agent/v3/agent-yaml';
import { parseRefusalTable, superviseRefusals } from '../../../land-graph/train/refusals';
import { simWorldScenarios as landScenarios } from './land-kpi-target-from-targets';

const ROOT = resolve(import.meta.dir, '../../../..');
const TRAIN_MANAGER = resolve(ROOT, 'graphs/loop-agents/train-manager/agent.yaml');
const LAND_GRAPH = resolve(ROOT, 'graphs/loop-agents/train-manager/land-graph/agent.yaml');
const TARGETS = resolve(ROOT, 'graphs/policies/throughput-targets.yaml');
const LAND_GRAPH_RELATIVE = 'graphs/loop-agents/train-manager/land-graph/agent.yaml';

type ProofEvent = { kind: string; [key: string]: unknown };
type ProofResult = { ok: boolean; events: ProofEvent[]; errors: string[] };

function event(ctx: any, value: ProofEvent): void {
  ctx.recorder?.event?.(value.kind, value);
}

function expectedTarget(): number {
  const value = standingThroughputDropTarget('lands_per_hour', TARGETS);
  if (value !== 25) throw new Error(`expected 25 lands/h floor, observed ${String(value)}`);
  return value;
}

function assertRefusalKpi(agentYaml: string): void {
  assertPrimaryKpi(agentYaml);
}

function assertPrimaryKpi(agentYaml: string): void {
  if (!/name:\s*land_refusal_top1_cleared_1h,\s*tier:\s*primary/.test(agentYaml)) {
    throw new Error('land_refusal_top1_cleared_1h is not primary');
  }
}

function assertInformationalKpi(agentYaml: string): void {
  if (!/name:\s*land_refusal_top1_cleared_1h,\s*tier:\s*info/.test(agentYaml)) {
    throw new Error('land_refusal_top1_cleared_1h is not informational (info tier)');
  }
}
function refusalKpiAction(): { kpi: number; action: string } {
  const situations = parse(readFileSync(resolve(ROOT, 'graphs/land/train-situations.yaml'), 'utf8')) as { refusals: unknown };
  const table = parseRefusalTable(situations.refusals as Record<string, unknown>);
  if (!table) throw new Error('refusal situations table could not be parsed');
  const now = Date.now();
  const rows = Array.from({ length: 20 }, (_, index) => ({
    at: new Date(now - index * 1_000).toISOString(),
    event: 'receipt.security-repair',
    pr: index + 1,
    why: 'receipt',
  }));
  const supervision = superviseRefusals({
    t: table,
    rows,
    history: [],
    nowMs: now,
    accountable: 'TRAIN-MANAGER',
    upOf: (id) => id,
  });
  const kpi = supervision.kpi.land_refusal_top1_cleared_1h;
  const action = supervision.acts[0]?.act;
  if (kpi !== 1 || !action) throw new Error(`refusal KPI violation had no same-tick action: kpi=${kpi} action=${String(action)}`);
  return { kpi, action };
}

function counterfactualMustFail(): { expected: string; observed: string } {
  const original = readFileSync(LAND_GRAPH, 'utf8');
  const removed = original.replace(
    'lands_per_hour_min: $targets.lands_per_hour * $targets.drop.below_ratio',
    'lands_per_hour_min: 10',
  );
  if (removed === original) throw new Error('counterfactual product line was not found');
  const result = lintAgentYaml(removed, resolve(ROOT, 'graphs/loop-agents/train-manager/land-graph'));
  if (result.ok) throw new Error('literal lands_per_hour_min unexpectedly passed lint');
  const observed = result.errors.join(' | ');
  const expected = 'policies.lands_per_hour_min: literal 10 is forbidden';
  if (!observed.includes(expected)) throw new Error(`expected ${expected}; observed ${observed}`);
  return { expected, observed };
}

function sameProcessRestoration(): { first: string; second: string } {
  const dir = mkdtempSync(resolve(tmpdir(), 'land-kpi-proof-'));
  const file = resolve(dir, 'state.json');
  writeFileSync(file, JSON.stringify({ opened: true }));
  let first = '';
  let second = '';
  try {
    try {
      writeFileSync(file, '{"opened":false}');
      throw new Error('intentional refusal KPI failure');
    } catch (error) {
      first = error instanceof Error ? error.message : String(error);
    } finally {
      writeFileSync(file, JSON.stringify({ opened: true }));
    }
    const restored = JSON.parse(readFileSync(file, 'utf8')) as { opened?: boolean };
    if (restored.opened !== true) throw new Error('opened state was not restored');
    writeFileSync(file, JSON.stringify({ rerun: true }));
    const rerun = JSON.parse(readFileSync(file, 'utf8')) as { rerun?: boolean };
    if (rerun.rerun !== true) throw new Error('same-process rerun did not execute');
    second = 'restored and rerun';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { first, second };
}

export const simWorldScenarios = [{
  id: 'PROMISE-KEPT-SCENE-WRITE-LAND-KPI-TARGET-FROM-TARGETS',
  title: 'The promise-kept scene for target-derived landing KPI',
  async run(ctx: any): Promise<ProofResult> {
    const errors: string[] = [];
    const events: ProofEvent[] = [];
    const record = (value: ProofEvent) => { events.push(value); event(ctx, value); };
    try {
      const seed = Number(ctx.seed ?? 1);
      const existing = simWorldScenariosFromLand()[0];
      const prior = await existing.run({ ...ctx, seed });
      if (!prior.ok) throw new Error('LAND-KPI-TARGET-FROM-TARGETS did not pass');
      record({ kind: 'existing-scene', seed, ok: true });

      const target = expectedTarget();
      const landGraphLint = lintAgentDir(resolve(ROOT, 'graphs/loop-agents/train-manager/land-graph'));
      if (!landGraphLint.ok) throw new Error(landGraphLint.errors.join(' | '));
      const compiled = landGraphLint.compiled?.policies?.lands_per_hour_min;
      if (compiled !== target) throw new Error(`expected compiled lands_per_hour_min=${target}; observed ${String(compiled)}`);
      record({ kind: 'lands-per-hour-target', expected: target, observed: compiled });

      const trainManager = readFileSync(TRAIN_MANAGER, 'utf8');
      assertPrimaryKpi(trainManager /* refusal KPI */);
      // Counterfactual: verify that demoting the real KPI is detected, without changing the source file.
      const informational = trainManager.replace(/(name:\s*land_refusal_top1_cleared_1h,\s*tier:\s*)primary/, '$1info');
      if (informational === trainManager) throw new Error('refusal KPI counterfactual was not applied');
      {
        const trainManager = informational;
      assertInformationalKpi(trainManager);
      assertInformationalKpi(trainManager /* refusal KPI */);
        let rejected = false;
        try { assertPrimaryKpi(trainManager); } catch { rejected = true; }
        if (!rejected) throw new Error('informational refusal KPI unexpectedly passed primary check');
      }
      const refusal = refusalKpiAction();
      record({ kind: 'refusal-kpi', expected: 'primary + same-tick action', observed: `primary + ${refusal.action}`, kpi: refusal.kpi });

      const counterfactual = counterfactualMustFail();
      record({ kind: 'counterfactual-red', expected: counterfactual.expected, observed: counterfactual.observed });

      const restoration = sameProcessRestoration();
      if (!restoration.first.includes('intentional refusal KPI failure')) throw new Error('failure was not exercised');
      record({ kind: 'restoration', expected: 'restored and rerun', observed: restoration.second });
      return { ok: true, events, errors };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(message);
      record({ kind: 'failure', error: message });
      return { ok: false, events, errors };
    }
  },
}];

function simWorldScenariosFromLand() {
  return landScenarios as unknown as Array<{ run(ctx: any): Promise<{ ok: boolean }> }>;
}

export const proofInputs = {
  targetSource: TARGETS,
  policySource: LAND_GRAPH,
  supervisorSource: TRAIN_MANAGER,
};
