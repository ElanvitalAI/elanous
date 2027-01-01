import { deepStrictEqual, strictEqual } from 'node:assert';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { isRememberUnit, rememberUnit } from '../../../graph-runner/graph-cli-owner.js';
import { listGraphRuns, readGraphRun } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-RUNNER-DELETED-ORIGIN-APPROVAL',
  title: 'Deleted-origin snapshot approval preserves remember checks',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'deleted-origin-approval');
    const graphDir = join(ctx.universeRoot, 'graphs');
    mkdirSync(graphDir, { recursive: true });
    writeFileSync(join(graphDir, 'recipes.yaml'), '{}\n');
    const originFile = join(graphDir, 'deleted-origin-hitl.yaml');
    writeFileSync(originFile, [
      'graph_id: deleted-origin-hitl',
      'version: 1',
      'entry_node: gate',
      'terminal_nodes: [done, failed]',
      'nodes:',
      '  - node_id: gate',
      '    kind: hitl',
      '    recipe: none',
      '    max_visits: 1',
      '    hitl:',
      '      options:',
      '        - { key: approve, exit: ok }',
      '        - { key: reject, exit: reject, default: true }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - { from: gate, on: outcome, map: { ok: done, reject: failed } }',
      '',
    ].join('\n'));

    const previousExit = process.exitCode ?? 0;
    async function invoke(owner: string, ...args: string[]) {
      const program = new Command();
      registerGraphCommands(program, {
        root,
        processStartMs: () => null,
        ownerDeps: {
          readSession: () => ({ nexusUrl: 'https://example.invalid', sessionToken: 'synthetic' }),
          resolveOwner: async () => ({ id: owner }),
        },
      });
      process.exitCode = 0;
      await program.parseAsync(['graph', ...args], { from: 'user' });
      return process.exitCode ?? 0;
    }

    try {
      const startExit = await invoke('operator', 'run', originFile);
      strictEqual(startExit, 0);
      const runs = listGraphRuns(root).runs.filter(run => run.graphPath === originFile);
      strictEqual(runs.length, 1);
      const paused = runs[0]!;
      strictEqual(paused.status, 'awaiting-approval');

      // Delete the original graph file before approval; add memoryItemId to exercise the exact guard path.
      rmSync(originFile, { force: true });
      strictEqual(existsSync(originFile), false);
      strictEqual(isRememberUnit(originFile), false);
      strictEqual(isRememberUnit(rememberUnit), true);

      const savedWithItem = readGraphRun('deleted-origin-hitl', paused.runId, root);
      savedWithItem.pending = { ...savedWithItem.pending!, memoryItemId: 'non-remember-item-1' };
      writeFileSync(savedWithItem.statePath, JSON.stringify(savedWithItem, null, 2));

      const approveExit = await invoke('operator', 'approve', 'deleted-origin-hitl', paused.runId, '--by', 'operator');
      strictEqual(approveExit, 0);
      const finished = readGraphRun('deleted-origin-hitl', paused.runId, root);
      strictEqual(finished.status, 'done');
      strictEqual(finished.pending, undefined);
      const gateOutput = JSON.parse(String(finished.nodes[0]?.output ?? '{}')) as { outcome?: string; decidedBy?: string };
      strictEqual(gateOutput.outcome, 'ok');
      strictEqual(gateOutput.decidedBy, 'operator');
      deepStrictEqual(finished.path, ['gate', 'done']);

      // Retain remember-unit and owner checks.
      const beforeRemember = new Set(listGraphRuns(root).runs.map(run => run.runId));
      const lessonExit = await invoke('owner-a', 'lesson', 'deleted.origin.key', '--text', 'Retain owner checks.');
      strictEqual(lessonExit, 0);
      const rememberRun = listGraphRuns(root).runs.find(run => !beforeRemember.has(run.runId))!;
      strictEqual(rememberRun.status, 'awaiting-approval');

      const wrongOwnerExit = await invoke('owner-b', 'approve', 'verb-remember', rememberRun.runId, '--by', 'owner-a');
      strictEqual(wrongOwnerExit, 1);
      strictEqual(readGraphRun('verb-remember', rememberRun.runId, root).pending?.decision, undefined);

      const rightOwnerExit = await invoke('owner-a', 'approve', 'verb-remember', rememberRun.runId);
      strictEqual(rightOwnerExit, 0);
      const approvedRemember = readGraphRun('verb-remember', rememberRun.runId, root);
      strictEqual(approvedRemember.pending, undefined);
      const approveNode = approvedRemember.nodes.find(node => node.nodeId === rememberRun.pending?.nodeId);
      const rememberGateOutput = JSON.parse(String(approveNode?.output ?? '{}')) as { decidedBy?: string };
      strictEqual(rememberGateOutput.decidedBy, 'owner-a');
      strictEqual(approvedRemember.status, 'done');

      ctx.recorder.event('deleted_origin.approved', { runId: paused.runId, rememberRunId: rememberRun.runId });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally {
      process.exitCode = previousExit;
    }
  },
}];
