// GRAPH-NODE-CORRECTIONS (0.4.12 P1):
// Verifies:
//   1. `corrections.jsonl` written between nodes is drained at the next node boundary,
//      persisted on `state.corrections`, injected into `ELANOUS_GRAPH_CONTEXT` & `ELANOUS_GRAPH_CORRECTION`,
//      and applied exactly once per correction ID.
//   2. Node-targeted corrections (`nodeId`) wait for that target node's boundary.
//   3. `--resume` with `resumeCorrection` appends durably to `corrections.jsonl` with `source: "resume"`
//      and delivers the correction text to both cmd/bash nodes and prompt/LLM nodes.
//   4. `resumeCorrection` without `resumeRunId` fails closed.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendGraphCorrection,
  graphRunCorrectionsPath,
  readGraphCorrections,
  runGraph,
} from './runner.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function makeTempGraph(yaml: string, recipesYaml: string): { dir: string; root: string; graphPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'graph-node-corrections-'));
  tempDirs.push(dir);
  const root = join(dir, 'state');
  mkdirSync(root, { recursive: true });
  const graphPath = join(dir, 'flow.yaml');
  writeFileSync(graphPath, yaml, 'utf8');
  writeFileSync(join(dir, 'recipes.yaml'), recipesYaml, 'utf8');
  return { dir, root, graphPath };
}

describe('GRAPH-NODE-CORRECTIONS (0.4.12 P1): corrections.jsonl at node boundaries & resume correction', () => {
  test('drains corrections.jsonl written mid-run at the next node boundary, respects nodeId targeting, and delivers to context/env', async () => {
    const { root, graphPath } = makeTempGraph([
      'graph_id: corr-boundary',
      'version: 1',
      'entry_node: step-a',
      'terminal_nodes: [done, failed]',
      'nodes:',
      '  - { node_id: step-a, kind: agent, recipe: "cmd:cmd-a", max_visits: 1 }',
      '  - { node_id: step-b, kind: agent, recipe: "cmd:cmd-b", max_visits: 1 }',
      '  - { node_id: step-c, kind: agent, recipe: "cmd:cmd-c", max_visits: 1 }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - { from: step-a, on: outcome, map: { ok: step-b, fail: failed } }',
      '  - { from: step-b, on: outcome, map: { ok: step-c, fail: failed } }',
      '  - { from: step-c, on: outcome, map: { ok: done, fail: failed } }',
      '',
    ].join('\n'), [
      'cmd-a:',
      '  command: "echo step-a"',
      'cmd-b:',
      '  command: "echo step-b"',
      'cmd-c:',
      '  command: "echo step-c"',
      '',
    ].join('\n'));

    const runId = 'run-corr-mid';
    const expectedStatePath = join(root, 'graph-runs', 'corr-boundary', `${runId}.json`);
    const correctionsFile = graphRunCorrectionsPath(expectedStatePath);

    let boundaryCount = 0;
    const observedContexts: Array<{ node: string; latestCorrection: string | null; envCorrection: string | undefined; count: number }> = [];

    const state = await runGraph(graphPath, {
      runId,
      quiet: true,
      deps: {
        root,
        beforeNode: () => {
          boundaryCount += 1;
          // Between step-a and step-b, an external operator writes two lines to corrections.jsonl:
          // one global correction (applies at step-b) and one targeted specifically at step-c.
          if (boundaryCount === 2) {
            appendGraphCorrection(correctionsFile, {
              id: 'corr-global-1',
              text: 'use strict verification',
              author: 'operator',
            });
            appendGraphCorrection(correctionsFile, {
              id: 'corr-target-c',
              text: 'include release digest',
              nodeId: 'step-c',
            });
          }
        },
        runBash: async (cmd, opts) => {
          const ctxPath = opts?.env?.ELANOUS_GRAPH_CONTEXT;
          const ctxJson = ctxPath ? JSON.parse(readFileSync(ctxPath, 'utf8')) as {
            nodeId: string;
            latestCorrection?: string;
            corrections?: unknown[];
          } : { nodeId: 'unknown' };
          observedContexts.push({
            node: ctxJson.nodeId,
            latestCorrection: ctxJson.latestCorrection ?? null,
            envCorrection: opts?.env?.ELANOUS_GRAPH_CORRECTION,
            count: ctxJson.corrections?.length ?? 0,
          });
          return { exitCode: 0, stdout: `${cmd}\n`, stderr: '' };
        },
      },
    });

    expect(state.status).toBe('done');
    expect(state.corrections?.map((c) => ({ id: c.id, text: c.text, appliedAtNodeId: c.appliedAtNodeId, source: c.source }))).toEqual([
      { id: 'corr-global-1', text: 'use strict verification', appliedAtNodeId: 'step-b', source: 'file' },
      { id: 'corr-target-c', text: 'include release digest', appliedAtNodeId: 'step-c', source: 'file' },
    ]);

    expect(observedContexts).toEqual([
      { node: 'step-a', latestCorrection: null, envCorrection: undefined, count: 0 },
      { node: 'step-b', latestCorrection: 'use strict verification', envCorrection: 'use strict verification', count: 1 },
      { node: 'step-c', latestCorrection: 'include release digest', envCorrection: 'include release digest', count: 2 },
    ]);
  });

  test('resume with resumeCorrection records source="resume" in corrections.jsonl and injects into resumed prompt node', async () => {
    const { root, graphPath } = makeTempGraph([
      'graph_id: corr-resume',
      'version: 1',
      'entry_node: step-a',
      'terminal_nodes: [done, failed]',
      'nodes:',
      '  - { node_id: step-a, kind: agent, recipe: "cmd:cmd-a", max_visits: 1 }',
      '  - { node_id: step-b, kind: prompt, recipe: "prompt:llm-b", max_visits: 1 }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - { from: step-a, on: outcome, map: { ok: step-b, fail: failed } }',
      '  - { from: step-b, on: outcome, map: { ok: done, fail: failed } }',
      '',
    ].join('\n'), [
      'cmd-a:',
      '  command: "echo step-a"',
      'llm-b:',
      '  prompt: "Summarize the verification result."',
      '',
    ].join('\n'));

    // 1. Fail closed when resumeCorrection is passed without resumeRunId
    await expect(
      runGraph(graphPath, { resumeCorrection: 'fix it', quiet: true, deps: { root } }),
    ).rejects.toThrow('--correction requires --resume');

    // 2. First run fails at step-b so the run stops at failed and can be resumed with a correction
    const runId = 'run-corr-resume';
    const first = await runGraph(graphPath, {
      runId,
      quiet: true,
      deps: {
        root,
        runBash: async () => ({ exitCode: 0, stdout: 'ok\n', stderr: '' }),
        callLLM: async () => { throw new Error('transient model failure'); },
      },
    });
    expect(first.status).toBe('failed');

    // 3. Resume from step-b with correction text -> persisted in corrections.jsonl & injected into prompt
    const seenPrompts: string[] = [];
    const resumed = await runGraph(graphPath, {
      resumeRunId: runId,
      fromNodeId: 'step-b',
      resumeCorrection: 'focus on security invariants only',
      quiet: true,
      deps: {
        root,
        runBash: async () => ({ exitCode: 0, stdout: 'ok\n', stderr: '' }),
        callLLM: async (prompt) => {
          seenPrompts.push(prompt);
          return 'verified-with-correction';
        },
      },
    });

    expect(resumed.status).toBe('done');
    expect(resumed.corrections).toHaveLength(1);
    expect(resumed.corrections![0]).toMatchObject({
      text: 'focus on security invariants only',
      source: 'resume',
      appliedAtNodeId: 'step-b',
    });

    const persisted = readGraphCorrections(graphRunCorrectionsPath(resumed.statePath));
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      text: 'focus on security invariants only',
      source: 'resume',
      nodeId: 'step-b',
    });

    expect(seenPrompts).toHaveLength(1);
    expect(seenPrompts[0]).toContain('[Operator Corrections]');
    expect(seenPrompts[0]).toContain('focus on security invariants only');
  });
});
