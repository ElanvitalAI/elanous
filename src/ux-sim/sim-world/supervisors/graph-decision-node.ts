import { evaluateDecisionNode, loadGraphDecisionNodePolicy } from '../../../graph-runner/decision-node.js';
import { routeDecisionNode } from '../../../graph-runner/runner-routing.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGraphDecisionNodeSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadGraphDecisionNodePolicy();
  const gName = `decision-sim-s${seed}`;
  const decideId = `decide_s${seed}`;

  // Sim 1: Rule decision + YAML parse + outcome edge routing
  const ruleYaml = `graph_id: ${gName}
version: 1
entry_node: ${decideId}
terminal_nodes: [fast, deep, hitl_node, failed]
nodes:
  - node_id: ${decideId}
    kind: decision
    recipe: none
    max_visits: 1
    decision:
      mode: rule
      choices: [fast, deep]
      rules:
        - { when: "score >= 50", choice: deep, rationale: "seed-${seed} deep threshold" }
      default_choice: fast
  - { node_id: fast, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: deep, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: hitl_node, kind: hitl, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: observe, recipe: none, max_visits: 1 }
edges:
  - { from: ${decideId}, on: outcome, map: { fast: fast, deep: deep, hitl: hitl_node, failed: failed } }
`;
  const parsed = parseGraphTemplateYaml(ruleYaml, `${gName}.yaml`);
  if (parsed.errors.length > 0 || !parsed.template) {
    return { ok: false, reason: 'yaml-parse-failed', diff: JSON.stringify(parsed.errors) };
  }
  const ruleNode = parsed.template.nodes.find((n) => n.nodeId === decideId)!;
  const ruleEval = await evaluateDecisionNode({
    spec: ruleNode.decision!,
    input: { score: 50 + seed, seed },
    policy,
  });
  const ruleRoute = routeDecisionNode(parsed.template.edges, decideId, ruleEval);
  if (!ruleEval.ok || ruleRoute.nextNodeId !== 'deep') {
    return { ok: false, reason: 'rule-sim-failed', diff: JSON.stringify({ ruleEval, ruleRoute }) };
  }

  // Sim 2: LLM decision (invalid choice retry -> valid choice)
  const llmEval = await evaluateDecisionNode({
    spec: {
      mode: 'llm',
      model: 'decide.model',
      choices: ['fast', 'deep'],
      minConfidence: policy.defaultMinConfidence,
      hitlOutcome: policy.hitlOutcome,
      maxRetries: 1,
    },
    input: { seed, mode: 'llm' },
    policy,
    invokeLlm: ({ attempt }) =>
      attempt === 1
        ? JSON.stringify({ choice: 'invalid-choice', rationale: 'bad', confidence: 0.9 })
        : JSON.stringify({ choice: 'fast', rationale: `seed-${seed} llm selected fast`, confidence: 0.91 }),
  });
  const llmRoute = routeDecisionNode(parsed.template.edges, decideId, llmEval);
  if (!llmEval.ok || llmEval.attempts !== 2 || llmRoute.nextNodeId !== 'fast') {
    return { ok: false, reason: 'llm-sim-failed', diff: JSON.stringify({ llmEval, llmRoute }) };
  }

  // Sim 3: Low confidence -> HITL outcome edge
  const hitlEval = await evaluateDecisionNode({
    spec: {
      mode: 'llm',
      model: 'decide.model',
      choices: ['fast', 'deep'],
      minConfidence: policy.defaultMinConfidence,
      hitlOutcome: policy.hitlOutcome,
    },
    input: { seed, mode: 'ambiguous' },
    policy,
    invokeLlm: () => ({
      choice: 'deep',
      rationale: `seed-${seed} uncertain`,
      confidence: 0.35,
    }),
  });
  const hitlRoute = routeDecisionNode(parsed.template.edges, decideId, hitlEval);
  if (!hitlEval.ok || !hitlEval.routedToHitl || hitlRoute.nextNodeId !== 'hitl_node') {
    return { ok: false, reason: 'hitl-sim-failed', diff: JSON.stringify({ hitlEval, hitlRoute }) };
  }

  ctx.recorder.event('sup:graph-decision-node', {
    seed,
    ruleNext: ruleRoute.nextNodeId,
    llmNext: llmRoute.nextNodeId,
    hitlNext: hitlRoute.nextNodeId,
    ruleHash: ruleEval.inputHash.slice(0, 12),
  });

  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-DECISION-NODE',
    title: 'GRAPH-DECISION-NODE: rule decision, LLM decision with retry, and low-confidence HITL routing',
    run: runGraphDecisionNodeSim,
  },
];
