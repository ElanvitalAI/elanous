import { Command } from 'commander';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { handRuntimeNames } from '../../../graph-v2/hand-runtime-selection.js';
import { loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { writeVerbUnitReceipt } from '../../../worker/child-work-graph.js';
import type { verbBodyMatrix } from '../../../graph-runner/verb-body-matrix.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-BODY-MATRIX-KPI',
  title: 'Only verified live verb receipts count, once per run and execution path',
  async run(ctx) {
    const root = ctx.universeRoot;
    const runtime = handRuntimeNames()[0]!;
    const brain = { provider: ctx.engine, model: String(ctx.seed) };
    const graphId = 'verb-watch';
    function save(graph: string, runId: string, startedAt: string, outputs: unknown[], dryRun = false) {
      const dir = join(root, 'graph-runs', graph);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, runId + '.json'), JSON.stringify({
        graphId: graph, runId, startedAt, dryRun, status: 'done', path: [graph, 'done'], executed: outputs.length,
        nodes: outputs.map(output => ({ nodeId: graph, ok: true, executed: true, output: JSON.stringify(output) })),
      }));
    }
    const early = '2026-12-20T00:00:00Z';
    const late = '2026-12-21T00:00:00Z';
    const answer = { result: { met: true }, evidence: { brain } };
    save(graphId, 'a-new', late, [answer]);
    save(graphId, 'z-old', early, [answer]);
    save(graphId, 'preview', late, [answer], true);
    save(graphId, 'capsule', early, [{ result: true }]);
    const hand = (childRunId: string) => ({ evidence: {
      verb: 'watch', body: { kind: 'hand-tab', id: 'pane' }, runtime, childRunId,
      actualBrain: brain, reason: 'verified-child-receipt',
    } });
    save('verb-on-hand-tab', 'parent', late,
      ['a-new', 'z-old', 'a-new', 'preview', 'absent'].map(hand));
    const { dirs } = loadElanWorkdirPolicy();
    const artifactsDir = join(root, dirs.runs, 'scene', 'bodies', 'child', dirs.artifacts);
    writeVerbUnitReceipt({ stateRoot: root, artifactsDir, bodyId: 'child', graphId, graphRunId: 'capsule', verb: 'watch' });
    writeFileSync(join(artifactsDir, 'verb.verify.json'), '{');

    let stdout = '';
    const program = new Command().configureOutput({ writeOut: text => { stdout += text; } });
    registerGraphCommands(program, { root });
    await program.parseAsync(['graph', 'runs', 'verb-matrix', '--json'], { from: 'user' });
    const report: ReturnType<typeof verbBodyMatrix> = JSON.parse(stdout);
    const { cells, rejected, unreadable } = report;
    const tab = cells.find(c => c.verb === 'watch' && c.runtime === runtime);
    const child = cells.find(c => c.verb === 'watch' && c.body === 'child-harness');
    ctx.recorder.event('verb.matrix', { tab, child, rejected, unreadable });
    const ok = cells.length === 35 && new Set(cells.map(c => [c.verb, c.body, c.runtime].join('/'))).size === 35
      && cells.filter(c => !c.runs && c.lastRunId === null && !c.brains.length).length === 33
      && tab?.runs === 2 && tab.lastRunId === 'a-new' && tab.brains.length === 1
      && tab.brains[0]?.provider === brain.provider && tab.brains[0]?.model === brain.model && tab.brains[0]?.runs === 2
      && child?.runs === 1 && child.lastRunId === 'capsule' && child.brains[0]?.provider === null
      && rejected === 2 && unreadable === 1;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(report) };
  },
}];
