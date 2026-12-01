// SHOWROOM-AS-TEMPLATE (0.4.9 P2) — verifies showroom template plugin manifest,
// core-kinds-only lowering (branches -> join -> cap:llm-judge, 0 new kinds),
// consensus equivalence across all 4 aggregators, and 0 execution paths through nodes/showroom.ts.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  SHOWROOM_TEMPLATE_ALLOWED_NODE_KINDS,
  aggregateShowroomVotes,
  executeShowroomTemplate,
  loadShowroomTemplateManifest,
  lowerShowroomToTemplateGraph,
  type ShowroomNodeOutput,
} from './showroom-template.js';
import type { NodeExecContext, ShowroomNode, WorkflowDeps } from './types.js';

const REPO = resolve(import.meta.dir, '../..');

function makeCtx(): NodeExecContext {
  return {
    arguments: 'check release readiness',
    artifactsDir: '/tmp',
    outputs: {},
  } as NodeExecContext;
}

function makeDeps(answers: Record<string, string>): WorkflowDeps {
  return {
    callLLM: async (input: { prompt: string; model?: string }) => answers[input.model ?? ''] ?? 'default',
  } as unknown as WorkflowDeps;
}

function sampleShowroomNode(over: Partial<ShowroomNode['showroom']> = {}): ShowroomNode {
  return {
    id: 'consensus-step',
    showroom: {
      lanes: [
        { role: 'plan', model: 'model-a', prompt: 'plan: $arguments' },
        { role: 'build', model: 'model-b', prompt: 'build: $arguments' },
        { role: 'review', model: 'model-c', prompt: 'review: $arguments' },
      ],
      aggregator: 'majority',
      ...over,
    },
  } as ShowroomNode;
}

describe('SHOWROOM-AS-TEMPLATE — template plugin lowering & zero-new-kind contract', () => {
  test('plugins/showroom-template/template.yaml declares branches -> join -> cap:llm-judge with 0 new kinds', () => {
    const manifest = loadShowroomTemplateManifest();
    expect(manifest.id).toBe('showroom-consensus');
    for (const node of manifest.nodes) {
      expect((SHOWROOM_TEMPLATE_ALLOWED_NODE_KINDS as readonly string[]).includes(node.kind)).toBe(true);
    }
    const fanoutEdge = manifest.edges.find((e) => e.from === manifest.entry);
    expect(fanoutEdge?.branches?.ok).toEqual(['lane-plan', 'lane-build', 'lane-review']);
    expect(fanoutEdge?.join).toBe('showroom-join');
    const judgeNode = manifest.nodes.find((n) => n.nodeId === 'showroom-judge');
    expect(judgeNode?.recipe).toBe('cap:llm-judge');
  });

  test('lowerShowroomToTemplateGraph lowers parallel showroom to branches -> join -> cap:llm-judge using only core kinds', () => {
    const lowered = lowerShowroomToTemplateGraph(sampleShowroomNode({ mode: 'parallel' }));
    expect(lowered.mode).toBe('parallel');
    expect(lowered.judgeRecipe).toBe('cap:llm-judge');
    expect(lowered.laneNodeIds).toEqual([
      'consensus-step__lane_0_plan',
      'consensus-step__lane_1_build',
      'consensus-step__lane_2_review',
    ]);
    for (const n of lowered.graph.nodes) {
      expect((SHOWROOM_TEMPLATE_ALLOWED_NODE_KINDS as readonly string[]).includes(n.kind)).toBe(true);
    }
    const branchEdge = lowered.graph.edges.find((e) => e.from === lowered.graph.entryNode);
    expect(branchEdge?.branches?.ok).toEqual(lowered.laneNodeIds);
    expect(branchEdge?.join).toBe(lowered.joinNodeId);
    const judgeNode = lowered.graph.nodes.find((n) => n.nodeId === lowered.judgeNodeId);
    expect(judgeNode?.recipe).toBe('cap:llm-judge');
  });

  test('lowerShowroomToTemplateGraph lowers sequential showroom into chained lane edges -> join -> cap:llm-judge', () => {
    const lowered = lowerShowroomToTemplateGraph(sampleShowroomNode({ mode: 'sequential' }));
    expect(lowered.mode).toBe('sequential');
    expect(lowered.graph.entryNode).toBe('consensus-step__lane_0_plan');
    const chainEdge = lowered.graph.edges.find((e) => e.from === 'consensus-step__lane_0_plan');
    expect(chainEdge?.map?.ok).toBe('consensus-step__lane_1_build');
  });

  test('template execution produces identical consensus results across all 4 showroom aggregators', async () => {
    const deps = makeDeps({ 'model-a': 'approve', 'model-b': 'approve', 'model-c': 'reject' });

    const majorityRes = await executeShowroomTemplate(sampleShowroomNode({ aggregator: 'majority' }), makeCtx(), deps);
    expect(majorityRes.ok).toBe(true);
    const majorityOut = majorityRes.output as ShowroomNodeOutput;
    expect(majorityOut.consensus).toBe('majority');
    expect(majorityOut.result).toBe('approve');
    expect(majorityOut.notes).toBe('vote 2/3');

    const firstRes = await executeShowroomTemplate(sampleShowroomNode({ aggregator: 'first-finalize' }), makeCtx(), deps);
    expect((firstRes.output as ShowroomNodeOutput).consensus).toBe('first');
    expect((firstRes.output as ShowroomNodeOutput).result).toBe('approve');

    const escRes = await executeShowroomTemplate(sampleShowroomNode({ aggregator: 'unanimous-or-escalate' }), makeCtx(), deps);
    expect((escRes.output as ShowroomNodeOutput).consensus).toBe('escalate');
    expect((escRes.output as ShowroomNodeOutput).result).toBe('');

    const reasonRes = await executeShowroomTemplate(sampleShowroomNode({ aggregator: 'vote_with_reasoning' }), makeCtx(), deps);
    const reasonOut = reasonRes.output as ShowroomNodeOutput;
    expect(reasonOut.consensus).toBe('majority');
    expect(reasonOut.result).toContain('Reasoning:');
    expect(reasonOut.result).toContain('plan/model-a: approve');
    expect(reasonOut.result).toContain('review/model-c: reject');
  });

  test('optional cap:llm-judge hook can adjudicate a split vote cleanly', async () => {
    const splitDeps = makeDeps({ 'model-a': 'option-1', 'model-b': 'option-2', 'model-c': 'option-3' });
    const res = await executeShowroomTemplate(
      sampleShowroomNode({ aggregator: 'majority' }),
      makeCtx(),
      splitDeps,
      {
        llmJudge: async ({ voteProposal }) => ({
          result: voteProposal.consensus === 'split' ? 'option-2' : voteProposal.result,
          consensus: 'majority',
          notes: 'cap:llm-judge-tiebreak',
        }),
      },
    );
    expect(res.ok).toBe(true);
    const out = res.output as ShowroomNodeOutput;
    expect(out.result).toBe('option-2');
    expect(out.notes).toBe('cap:llm-judge-tiebreak');
  });

  test('zero execution path through nodes/showroom.ts in workflow-runtime/node-step.ts', () => {
    const nodeStepSrc = readFileSync(join(REPO, 'src/workflow-runtime/node-step.ts'), 'utf8');
    expect(nodeStepSrc).not.toContain('./nodes/showroom');
    expect(nodeStepSrc).toContain("from './showroom-template.js'");
    expect(nodeStepSrc).toContain('executeShowroomTemplate(node, ctx, deps)');

    const shimSrc = readFileSync(join(REPO, 'src/workflow-runtime/nodes/showroom.ts'), 'utf8');
    expect(shimSrc).not.toContain('deps.callLLM');
    expect(shimSrc).toContain("from '../showroom-template.js'");
    expect(aggregateShowroomVotes('majority', []).notes).toBe('no-lanes');
  });
});
