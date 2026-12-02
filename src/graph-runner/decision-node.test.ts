import { describe, expect, test } from 'bun:test';
import { hasNodeKind } from '../graph-kinds/registry.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import {
  computeDecisionInputHash,
  evaluateDecisionNode,
  loadGraphDecisionNodePolicy,
  parseGraphDecisionNodePolicy,
} from './decision-node.js';
import { routeDecisionNode } from './runner-routing.js';

describe('GRAPH-DECISION-NODE', () => {
  test('registers decision as first-class harness core kind and loads declarative policy', () => {
    expect(hasNodeKind('harness', 'decision')).toBe(true);
    const policy = loadGraphDecisionNodePolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.hitlOutcome).toBe('hitl');
    expect(policy.failedOutcome).toBe('failed');
    expect(() => parseGraphDecisionNodePolicy(null)).toThrow();
    expect(() => parseGraphDecisionNodePolicy({})).toThrow();
  });

  test('rule decision evaluates declared conditions in order, records rationale + deterministic inputHash, and routes outcome edge', async () => {
    const yaml = `graph_id: ta-decide-model-rule
version: 1
entry_node: decide_model
terminal_nodes: [fast_lane, deep_lane, fallback_lane, failed]
nodes:
  - node_id: decide_model
    kind: decision
    recipe: none
    max_visits: 1
    decision:
      mode: rule
      choices: [fast, deep, fallback]
      rules:
        - { when: "diff_lines <= 50", choice: fast, rationale: "small diff fits fast model" }
        - { when: "risk_tier == high", choice: deep, rationale: "high risk requires deep model" }
      default_choice: fallback
  - { node_id: fast_lane, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: deep_lane, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: fallback_lane, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: observe, recipe: none, max_visits: 1 }
edges:
  - { from: decide_model, on: outcome, map: { fast: fast_lane, deep: deep_lane, fallback: fallback_lane, failed: failed } }
`;
    const parsed = parseGraphTemplateYaml(yaml, 'ta-decide-model-rule.yaml');
    expect(parsed.errors).toEqual([]);
    const node = parsed.template!.nodes.find((n) => n.nodeId === 'decide_model')!;
    expect(node.decision?.mode).toBe('rule');

    const inputA = { risk_tier: 'high', diff_lines: 240 };
    const inputASameKeysReordered = { diff_lines: 240, risk_tier: 'high' };
    expect(computeDecisionInputHash(inputA)).toBe(computeDecisionInputHash(inputASameKeysReordered));

    const evalDeep = await evaluateDecisionNode({ spec: node.decision!, input: inputA });
    expect(evalDeep.ok).toBe(true);
    expect(evalDeep.choice).toBe('deep');
    expect(evalDeep.outcome).toBe('deep');
    expect(evalDeep.rationale).toContain('high risk');
    expect(evalDeep.matchedRule).toBe('risk_tier == high');
    expect(evalDeep.routedToHitl).toBe(false);
    expect(evalDeep.inputHash).toBe(computeDecisionInputHash(inputA));

    const routedDeep = routeDecisionNode(parsed.template!.edges, 'decide_model', evalDeep);
    expect(routedDeep.nextNodeId).toBe('deep_lane');

    const evalFast = await evaluateDecisionNode({ spec: node.decision!, input: { diff_lines: 20, risk_tier: 'low' } });
    expect(routeDecisionNode(parsed.template!.edges, 'decide_model', evalFast).nextNodeId).toBe('fast_lane');

    const evalFallback = await evaluateDecisionNode({ spec: node.decision!, input: { diff_lines: 120, risk_tier: 'medium' } });
    expect(routeDecisionNode(parsed.template!.edges, 'decide_model', evalFallback).nextNodeId).toBe('fallback_lane');
  });

  test('LLM decision validates fixed choices, retries out-of-bounds answers, fails closed when retries exhaust', async () => {
    const yaml = `graph_id: ta-decide-model-llm
version: 1
entry_node: decide_model
terminal_nodes: [sonnet, opus, hitl_gate, failed]
nodes:
  - node_id: decide_model
    kind: decision
    recipe: none
    max_visits: 1
    decision:
      mode: llm
      model: decide.model
      choices: [sonnet, opus]
      min_confidence: 0.75
      hitl_outcome: hitl
      max_retries: 1
  - { node_id: sonnet, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: opus, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: hitl_gate, kind: hitl, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: observe, recipe: none, max_visits: 1 }
edges:
  - { from: decide_model, on: outcome, map: { sonnet: sonnet, opus: opus, hitl: hitl_gate, failed: failed } }
`;
    const parsed = parseGraphTemplateYaml(yaml, 'ta-decide-model-llm.yaml');
    expect(parsed.errors).toEqual([]);
    const spec = parsed.template!.nodes.find((n) => n.nodeId === 'decide_model')!.decision!;

    // 1st attempt returns out-of-bounds choice; 2nd attempt returns valid choice with high confidence
    let calls = 0;
    const recovered = await evaluateDecisionNode({
      spec,
      input: { task: 'refactor-router', scope: 'router' },
      invokeLlm: ({ attempt }) => {
        calls += 1;
        if (attempt === 1) {
          return JSON.stringify({ choice: 'gpt-999-unknown', rationale: 'invented', confidence: 0.99 });
        }
        return JSON.stringify({ choice: 'opus', rationale: 'complex cross-file refactor', confidence: 0.88 });
      },
    });
    expect(calls).toBe(2);
    expect(recovered.ok).toBe(true);
    expect(recovered.choice).toBe('opus');
    expect(recovered.routedToHitl).toBe(false);
    expect(recovered.audit.model).toBe('decide.model');
    expect(routeDecisionNode(parsed.template!.edges, 'decide_model', recovered).nextNodeId).toBe('opus');

    // Out-of-bounds on every attempt fails closed to failed edge
    const failed = await evaluateDecisionNode({
      spec,
      input: { task: 'bad-output' },
      invokeLlm: () => JSON.stringify({ choice: 'not-in-list', rationale: 'hallucinated', confidence: 0.95 }),
    });
    expect(failed.ok).toBe(false);
    expect(failed.failureReason).toBe('choice-out-of-bounds');
    expect(failed.outcome).toBe('failed');
    expect(routeDecisionNode(parsed.template!.edges, 'decide_model', failed).nextNodeId).toBe('failed');
  });

  test('low confidence LLM decision routes to declared hitl outcome while recording rationale and inputHash', async () => {
    const edges = [
      { from: 'decide_model', on: 'outcome' as const, map: { approve: 'ship', reject: 'stop', hitl: 'human_review', failed: 'failed' } },
    ];
    const policy = loadGraphDecisionNodePolicy();
    const evalLow = await evaluateDecisionNode({
      spec: {
        mode: 'llm',
        model: 'decide.model',
        choices: ['approve', 'reject'],
        minConfidence: policy.defaultMinConfidence,
        hitlOutcome: policy.hitlOutcome,
      },
      input: { pr: 41700, risk: 'ambiguous' },
      invokeLlm: () => ({
        choice: 'approve',
        rationale: 'signals conflict between latency and throughput',
        confidence: 0.42,
      }),
    });

    expect(evalLow.ok).toBe(true);
    expect(evalLow.choice).toBe('approve');
    expect(evalLow.routedToHitl).toBe(true);
    expect(evalLow.outcome).toBe('hitl');
    expect(evalLow.rationale).toContain('signals conflict');
    expect(evalLow.inputHash.length).toBe(64);
    expect(routeDecisionNode(edges, 'decide_model', evalLow).nextNodeId).toBe('human_review');
  });
});
