import { describe, expect, test } from 'bun:test';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import {
  freezeRunSupervisorBindings,
  loadSupervisorBindPolicy,
  parseSupervisorBindPolicy,
  resolveSupervisorConflict,
  verifyFrozenSupervisorBindings,
} from './arg-supervisor.js';

describe('GRAPH-SUPERVISOR-BIND (G4)', () => {
  test('loads declarative YAML default supervisors (heal-loop + run-doctor + silence-watch)', () => {
    const policy = loadSupervisorBindPolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.rolePrecedence).toEqual(['primary', 'healer', 'observer']);
    expect(policy.defaultSupervisors.map((s) => s.ref)).toEqual([
      'loop:heal-loop@1',
      'loop:run-doctor@1',
      'loop:silence-watch@1',
    ]);
    expect(() => parseSupervisorBindPolicy(null)).toThrow();
    expect(() => parseSupervisorBindPolicy({})).toThrow();
  });

  test('parses params and when on graph and node supervisors blocks and rejects malformed values', () => {
    const validYaml = `graph_id: g4-supervisor-bind
version: 1
entry_node: build
terminal_nodes: [done, failed]
supervisors:
  - ref: "loop:release-lead@1"
    role: primary
    scope: run
    authority: [reroute, repair, hitl]
    params: { mode: fast, channel: ops }
    when: "env == prod"
nodes:
  - node_id: build
    kind: gate
    recipe: none
    max_visits: 1
    supervisors:
      - ref: "loop:build-healer@1"
        role: healer
        scope: run
        authority: [repair]
        params: { strategy: incremental }
        when: "env == prod"
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: observe, recipe: none, max_visits: 1 }
edges:
  - { from: build, on: outcome, map: { ok: done, fail: failed } }
`;
    const parsed = parseGraphTemplateYaml(validYaml, 'g4-supervisor-bind.yaml');
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.supervisors?.[0]?.params).toEqual({ mode: 'fast', channel: 'ops' });
    expect(parsed.template?.supervisors?.[0]?.when).toBe('env == prod');
    const buildNode = parsed.template?.nodes.find((n) => n.nodeId === 'build');
    expect(buildNode?.supervisors?.[0]?.ref).toBe('loop:build-healer@1');
    expect(buildNode?.supervisors?.[0]?.params).toEqual({ strategy: 'incremental' });

    // Reject invalid when condition and non-map params
    const badWhen = validYaml.replace('when: "env == prod"', 'when: "invalid syntax ???"');
    expect(parseGraphTemplateYaml(badWhen).errors.some((e) => e.path.endsWith('/when'))).toBe(true);
    const badParams = validYaml.replace('params: { mode: fast, channel: ops }', 'params: [1, 2]');
    expect(parseGraphTemplateYaml(badParams).errors.some((e) => e.path.endsWith('/params'))).toBe(true);
  });

  test('injects defaults (heal-loop + run-doctor + silence-watch) when graph omits supervisors', () => {
    const bareYaml = `graph_id: g4-defaults-only
version: 1
entry_node: step1
terminal_nodes: [done]
nodes:
  - { node_id: step1, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: step1, to: done }
`;
    const parsed = parseGraphTemplateYaml(bareYaml);
    expect(parsed.errors).toEqual([]);

    const frozen = freezeRunSupervisorBindings({ graph: parsed.template!, runId: 'run-defaults-1' });
    expect(frozen.appliedDefaults).toBe(true);
    expect(frozen.graphBindings.map((b) => b.ref)).toEqual([
      'loop:heal-loop@1',
      'loop:run-doctor@1',
      'loop:silence-watch@1',
    ]);
    expect(verifyFrozenSupervisorBindings(frozen)).toBe(true);

    // Rule ②: healer (heal-loop) beats observer (run-doctor) for repair
    const repairWinner = resolveSupervisorConflict(frozen, { operation: 'repair' });
    expect(repairWinner.resolved).toBe(true);
    expect(repairWinner.winner?.ref).toBe('loop:heal-loop@1');
    expect(repairWinner.ruleApplied).toBe('rule-2-role-precedence');

    // silence-watch handles hitl
    const hitlWinner = resolveSupervisorConflict(frozen, { operation: 'hitl' });
    expect(hitlWinner.resolved).toBe(true);
    expect(hitlWinner.winner?.ref).toBe('loop:silence-watch@1');
  });

  test('enforces conflict rules ①-④ and freezes bindings immutably at run start', () => {
    const yaml = `graph_id: g4-conflict-rules
version: 1
entry_node: compile
terminal_nodes: [done]
supervisors:
  - ref: "loop:primary-ops@1"
    role: primary
    scope: run
    authority: [repair, reroute]
    when: "env == prod"
  - ref: "loop:healer-a@1"
    role: healer
    scope: run
    authority: [reroute]
  - ref: "loop:healer-b@1"
    role: healer
    scope: run
    authority: [reroute]
nodes:
  - node_id: compile
    kind: gate
    recipe: none
    max_visits: 1
    supervisors:
      - ref: "loop:node-compile-healer@1"
        role: healer
        scope: run
        authority: [repair]
        params: { isolate: true }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: compile, to: done }
`;
    const parsed = parseGraphTemplateYaml(yaml);
    expect(parsed.errors).toEqual([]);

    // Freeze with env=prod -> primary-ops is active
    const prodFrozen = freezeRunSupervisorBindings({
      graph: parsed.template!,
      runId: 'run-prod-1',
      conditionState: { env: 'prod' },
    });

    // Rule ①: node-level supervisor beats graph-level primary on `compile` node
    const nodeScoped = resolveSupervisorConflict(prodFrozen, { nodeId: 'compile', operation: 'repair' });
    expect(nodeScoped.resolved).toBe(true);
    expect(nodeScoped.ruleApplied).toBe('rule-1-node-scope');
    expect(nodeScoped.winner?.ref).toBe('loop:node-compile-healer@1');
    expect(nodeScoped.winner?.params).toEqual({ isolate: true });

    // Rule ②: graph-level primary beats healers on `done` node (which has no node-level binding)
    const graphPrimary = resolveSupervisorConflict(prodFrozen, { nodeId: 'done', operation: 'reroute' });
    expect(graphPrimary.resolved).toBe(true);
    expect(graphPrimary.ruleApplied).toBe('rule-2-role-precedence');
    expect(graphPrimary.winner?.ref).toBe('loop:primary-ops@1');

    // Rule ③: when primary is inactive (env=staging), tie between healer-a and healer-b breaks by declared order
    const stagingFrozen = freezeRunSupervisorBindings({
      graph: parsed.template!,
      runId: 'run-staging-1',
      conditionState: { env: 'staging' },
    });
    const orderTie = resolveSupervisorConflict(stagingFrozen, { nodeId: 'done', operation: 'reroute' });
    expect(orderTie.resolved).toBe(true);
    expect(orderTie.ruleApplied).toBe('rule-3-declared-order');
    expect(orderTie.winner?.ref).toBe('loop:healer-a@1');

    // Rule ④: frozen bindings are immutable and tamper-evident via digest
    expect(Object.isFrozen(prodFrozen)).toBe(true);
    expect(Object.isFrozen(prodFrozen.graphBindings)).toBe(true);
    const tampered = { ...prodFrozen, digest: '0'.repeat(64) };
    const tamperedRes = resolveSupervisorConflict(tampered, { nodeId: 'done', operation: 'reroute' });
    expect(tamperedRes.resolved).toBe(false);
    expect(tamperedRes.ruleApplied).toBe('rule-4-frozen-immutability');
  });
});
