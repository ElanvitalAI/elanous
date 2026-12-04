import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GraphChildRunAwaiter,
  registerChildRunTerminalHook,
  type ChildRunTerminalSnapshot,
  type ParentChildWaitRecord,
} from './await-child.js';
import { runGraph } from './runner.js';

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function writeSimpleChildGraph(root: string, graphId: string): string {
  const dir = join(root, 'plugin', 'graphs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  const filePath = join(dir, `${graphId}.yaml`);
  writeFileSync(
    filePath,
    [
      'apiVersion: elanous.dev/graph/v2',
      `graph: { id: ${graphId}, version: 1.0.0, layer: flow, purpose: child-await-test }`,
      'entry: step',
      'nodes:',
      '  - { id: step, type: classify }',
      '  - { id: done, type: gate }',
      '  - { id: failed, type: observe }',
      'edges:',
      '  - { from: step, on: outcome, map: { ok: done, fail: failed } }',
      'terminal: [done, failed]',
      '',
    ].join('\n'),
  );
  return filePath;
}

describe('graph-await-child-run', () => {
  test('persists parent wait record, resumes same parentRunId once on child terminal, and stays idempotent', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-await-child-'));
    tempRoots.push(root);

    const awaiter = new GraphChildRunAwaiter(root);
    const wait = awaiter.registerWait({
      parentGraphId: 'make-code@2',
      parentRunId: 'parent-run-001',
      parentNodeId: 'launch-child',
      childGraphId: 'implement-unit',
      childRunId: 'child-run-001',
    });

    expect(wait.status).toBe('waiting');
    expect(awaiter.listPendingWaitsForParent('parent-run-001')).toHaveLength(1);

    const completionPromise = awaiter.waitForCompletion('child-run-001', wait.waitId);

    // Simulate process restart by using a fresh GraphChildRunAwaiter reading the same root
    const resumedCalls: Array<{ wait: ParentChildWaitRecord; child: ChildRunTerminalSnapshot }> = [];
    const firstNotify = await awaiter.notifyChildTerminal(
      {
        graphId: 'implement-unit',
        runId: 'child-run-001',
        status: 'done',
        output: { prNumber: 9001 },
      },
      async (rec, child) => {
        resumedCalls.push({ wait: rec, child });
      },
    );

    expect(firstNotify.matchedWaits).toBe(1);
    expect(firstNotify.resumedWaitIds).toEqual([wait.waitId]);
    expect(firstNotify.failedWaitIds).toEqual([]);
    expect(resumedCalls).toHaveLength(1);
    expect(resumedCalls[0].wait.parentRunId).toBe('parent-run-001');
    expect(resumedCalls[0].child.status).toBe('done');

    const resolved = await completionPromise;
    expect(resolved.status).toBe('resumed');
    expect(resolved.childTerminal?.runId).toBe('child-run-001');
    expect(awaiter.listPendingWaitsForParent('parent-run-001')).toEqual([]);

    // Re-notifying the same child terminal event is a safe idempotent no-op
    const secondNotify = await awaiter.notifyChildTerminal(
      { graphId: 'implement-unit', runId: 'child-run-001', status: 'done' },
      async (rec, child) => {
        resumedCalls.push({ wait: rec, child });
      },
    );
    expect(secondNotify.matchedWaits).toBe(0);
    expect(resumedCalls).toHaveLength(1);
  });

  test('runGraph invokes the terminal completion hook so waiting parent resumes automatically', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-await-hook-'));
    tempRoots.push(root);
    const graphPath = writeSimpleChildGraph(root, 'child-work');

    const awaiter = new GraphChildRunAwaiter(root);
    const wait = awaiter.registerWait({
      parentGraphId: 'make-code@2',
      parentRunId: 'parent-run-live',
      parentNodeId: 'await-subrun',
      childGraphId: 'child-work',
      childRunId: 'child-run-live',
    });

    const resumedParentIds: string[] = [];
    const unregister = registerChildRunTerminalHook(async (child) => {
      await awaiter.notifyChildTerminal(child, async (record) => {
        resumedParentIds.push(record.parentRunId);
      });
    });

    try {
      const childState = await runGraph(graphPath, {
        runId: 'child-run-live',
        input: { arguments: 'run child', classify: { input: '$ARGUMENTS', classes: ['ok'] } },
        deps: { root, callLLM: async () => 'ok' },
      });
      expect(childState.status).toBe('done');
    } finally {
      unregister();
    }

    expect(resumedParentIds).toEqual(['parent-run-live']);
    const persisted = awaiter.listWaitsForChild('child-run-live');
    expect(persisted).toHaveLength(1);
    expect(persisted[0].waitId).toBe(wait.waitId);
    expect(persisted[0].status).toBe('resumed');
    expect(persisted[0].childTerminal?.status).toBe('done');
  });
});
