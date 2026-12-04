import {
  freezeRunSupervisorBindings,
  resolveSupervisorConflict,
  verifyFrozenSupervisorBindings,
} from '../../../graph-runner/arg-supervisor.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGraphSupervisorBindSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const gName = `g4-bind-sim-s${seed}`;
  const stepId = `build_s${seed}`;
  const doneId = `done_s${seed}`;

  const yaml = `graph_id: ${gName}
version: 1
entry_node: ${stepId}
terminal_nodes: [${doneId}]
supervisors:
  - ref: "loop:primary-s${seed}@1"
    role: primary
    scope: run
    authority: [repair, reroute]
    params: { seed: ${seed} }
    when: "mode == active"
nodes:
  - node_id: ${stepId}
    kind: gate
    recipe: none
    max_visits: 1
    supervisors:
      - ref: "loop:node-healer-s${seed}@1"
        role: healer
        scope: run
        authority: [repair]
        params: { target: "${stepId}" }
  - { node_id: ${doneId}, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: ${stepId}, to: ${doneId} }
`;
  const parsed = parseGraphTemplateYaml(yaml, `${gName}.yaml`);
  if (parsed.errors.length > 0 || !parsed.template) {
    return { ok: false, reason: 'yaml-parse-failed', diff: JSON.stringify(parsed.errors) };
  }

  const frozen = freezeRunSupervisorBindings({
    graph: parsed.template,
    runId: `run-${gName}`,
    conditionState: { mode: 'active' },
  });

  if (!frozen.appliedDefaults || !verifyFrozenSupervisorBindings(frozen)) {
    return { ok: false, reason: 'defaults-or-digest-failed', diff: JSON.stringify({ appliedDefaults: frozen.appliedDefaults }) };
  }

  // Rule ①: node-scoped healer beats graph primary on build step
  const r1 = resolveSupervisorConflict(frozen, { nodeId: stepId, operation: 'repair' });
  if (!r1.resolved || r1.ruleApplied !== 'rule-1-node-scope' || r1.winner?.ref !== `loop:node-healer-s${seed}@1`) {
    return { ok: false, reason: 'rule-1-failed', diff: JSON.stringify(r1) };
  }

  // Rule ②: graph primary beats default heal-loop on graph-level reroute
  const r2 = resolveSupervisorConflict(frozen, { nodeId: doneId, operation: 'reroute' });
  if (!r2.resolved || r2.ruleApplied !== 'rule-2-role-precedence' || r2.winner?.ref !== `loop:primary-s${seed}@1`) {
    return { ok: false, reason: 'rule-2-failed', diff: JSON.stringify(r2) };
  }

  // Default silence-watch handles hitl
  const hitl = resolveSupervisorConflict(frozen, { nodeId: doneId, operation: 'hitl' });
  if (!hitl.resolved || hitl.winner?.ref !== 'loop:silence-watch@1') {
    return { ok: false, reason: 'default-hitl-failed', diff: JSON.stringify(hitl) };
  }

  // Rule ④: tampered digest fails closed
  const r4 = resolveSupervisorConflict({ ...frozen, digest: 'f'.repeat(64) }, { nodeId: doneId, operation: 'reroute' });
  if (r4.resolved || r4.ruleApplied !== 'rule-4-frozen-immutability') {
    return { ok: false, reason: 'rule-4-failed', diff: JSON.stringify(r4) };
  }

  ctx.recorder.event('sup:graph-supervisor-bind', {
    seed,
    digestPrefix: frozen.digest.slice(0, 12),
    r1Winner: r1.winner.ref,
    r2Winner: r2.winner.ref,
  });

  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-SUPERVISOR-BIND',
    title: 'GRAPH-SUPERVISOR-BIND: G4 params/when, node binding, defaults, conflict rules 1-4, run-start freeze',
    run: runGraphSupervisorBindSim,
  },
];
