import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphTemplateSpec } from '../../self-implement/graph-yaml.js';
import type { GraphGrowth } from '../graph-grow.js';
import {
  graphRecipePinMismatch,
  hasActionableGateTriageEvidence,
  subscriptionAppendNodeOrder,
  verifyReleaseRecipeSnapshot,
  withGrowth,
} from './resume.js';

describe('RUNNER-SPLIT-RESUME (src/graph-runner/runner/resume.ts)', () => {
  test('graphRecipePinMismatch and verifyReleaseRecipeSnapshot detect edition drift', () => {
    const graphText = 'graph_id: demo\n';
    const recipesText = 'noop:\n  command: true\n';
    const pin = {
      graphSha: createHash('sha256').update(graphText).digest('hex'),
      recipesSha: createHash('sha256').update(recipesText).digest('hex'),
    };
    expect(graphRecipePinMismatch(graphText, recipesText, pin)).toBeUndefined();
    expect(graphRecipePinMismatch(`${graphText}# changed\n`, recipesText, pin)?.reason).toContain('graph edition differs');

    const root = mkdtempSync(join(tmpdir(), 'runner-split-resume-'));
    try {
      mkdirSync(join(root, 'graphs', 'release'), { recursive: true });
      writeFileSync(join(root, 'graphs', 'release', 'release-loop.yaml'), graphText);
      writeFileSync(join(root, 'graphs', 'release', 'recipes.yaml'), recipesText);
      expect(() => verifyReleaseRecipeSnapshot(root, pin)).not.toThrow();
      expect(() => verifyReleaseRecipeSnapshot(root, { ...pin, graphSha: '0'.repeat(64) })).toThrow(/differs/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('hasActionableGateTriageEvidence validates classification, commit sha, and introduced list', () => {
    const sha = 'a'.repeat(40);
    expect(hasActionableGateTriageEvidence({ classification: 'regression', commit: sha, introduced: ['test-1'] })).toBe(true);
    expect(hasActionableGateTriageEvidence({ classification: 'unmeasured', commit: sha, introduced: [] })).toBe(true);
    expect(hasActionableGateTriageEvidence({ classification: 'regression', commit: sha, introduced: [] })).toBe(false);
    expect(hasActionableGateTriageEvidence({ classification: 'unknown', commit: sha, introduced: ['x'] })).toBe(false);
  });

  test('withGrowth and subscriptionAppendNodeOrder validate run-local graph mutations', () => {
    const baseGraph = {
      graphId: 'demo',
      entryNode: 'check',
      terminalNodes: ['done'],
      nodes: [{ nodeId: 'check', kind: 'agent', recipe: 'cmd:check' }],
      edges: [{ from: 'check', on: 'outcome', map: { ok: 'done' } }],
    } as unknown as GraphTemplateSpec;

    const growth = {
      node: { nodeId: 'heal', kind: 'agent', recipe: 'cmd:heal' },
      edges: [{ from: 'check', on: 'outcome', map: { fail: 'heal' } }],
      undo: {
        removeNode: 'heal',
        removeOutcome: { from: 'check', outcome: 'fail' },
        removeEdge: { from: 'heal', to: 'check' },
      },
    } as unknown as GraphGrowth;

    const grown = withGrowth(baseGraph, [growth]);
    expect(grown.nodes.map((n) => n.nodeId)).toEqual(['check', 'heal']);
    expect(grown.edges[0]?.map?.fail).toBe('heal');

    const visitCap = 1; // 출처: unit test fixture for linear append
    const order = subscriptionAppendNodeOrder({
      reason: 'repair step',
      entryNodeId: 'step-a',
      returnTo: 'check',
      nodes: [
        { nodeId: 'step-a', kind: 'agent', recipe: 'cmd:a', maxVisits: visitCap },
        { nodeId: 'step-b', kind: 'agent', recipe: 'cmd:b', maxVisits: visitCap },
      ],
      edges: [
        { from: 'step-a', to: 'step-b' },
        { from: 'step-b', to: 'check' },
      ],
    });
    expect(order).toEqual(['step-a', 'step-b']);
  });

  test('subscriptionAppendNodeOrder accepts done and failed outcomes with the declared targets', () => {
    const visitCap = 1; // Bounded to a single visit in this fixture.
    const proposal = {
      reason: 'repair step',
      entryNodeId: 'repair',
      returnTo: 'check',
      failureTo: 'failed',
      nodes: [{ nodeId: 'repair', kind: 'agent', recipe: 'cmd:repair', maxVisits: visitCap }],
      edges: [{ from: 'repair', on: 'outcome', map: { done: 'check', failed: 'failed' } }],
    } satisfies Parameters<typeof subscriptionAppendNodeOrder>[0];

    expect(subscriptionAppendNodeOrder(proposal)).toEqual(['repair']);
    expect(() => subscriptionAppendNodeOrder({ ...proposal, failureTo: 'other' }))
      .toThrow('invalid saved subscriber graph append');
  });
});
