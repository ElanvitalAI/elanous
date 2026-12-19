import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readGraphRun } from '../../../graph-runner/runner.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GRAPH-APPROVE-NO-RESUME-PROOF',
  title: 'Approve resumes the original graph after its launcher exits and tick reads the overlay catalog',
  async run(ctx) {
    const stateRoot = mkdtempSync(join(ctx.universeRoot, 'approval-'));
    const file = join(stateRoot, 'custom.yaml');
    writeFileSync(join(stateRoot, 'recipes.yaml'), 'gate:\n  approval: "Continue?"\n');
    writeFileSync(file, `graph_id: approval-proof
version: 1
entry_node: gate
terminal_nodes: [done, failed]
nodes:
  - { node_id: gate, kind: judge, recipe: 'approval:gate', max_visits: 1, notify: false }
  - { node_id: done, kind: gate, max_visits: 1 }
  - { node_id: failed, kind: gate, max_visits: 1 }
edges:
  - from: gate
    on: outcome
    map: { ok: done, fail: failed }
`);
    const cli = (cmd: string, ...args: string[]) => simCli(['--test', stateRoot, 'graph', cmd, ...args], {
      stateRoot, allowPaths: [['graph', cmd]], mode: 'spawn',
    });
    const start = await cli('run', file, '--json');
    if (start.exitCode) return { ok: false, diff: start.stderr };
    const { graphId, runId, status } = JSON.parse(start.stdout);
    const approve = await cli('approve', graphId, runId);
    const saved = readGraphRun(graphId, runId, stateRoot);
    const duplicate = await cli('approve', graphId, runId);
    const tick = await cli('tick', file, '--json');
    const facts = { status, approved: approve.stdout, after: saved.status, duplicate: duplicate.stderr,
      tick: tick.stdout, error: approve.stderr + tick.stderr };
    ctx.recorder.event('graph.approval.resume', facts);
    return status === 'awaiting-approval' && approve.exitCode === 0 && saved.status === 'done'
      && duplicate.exitCode === 1 && duplicate.stderr.includes('not awaiting')
      && tick.exitCode === 0 && JSON.parse(tick.stdout).action === 'idle'
      ? { ok: true } : { ok: false, diff: JSON.stringify(facts) };
  },
}];
