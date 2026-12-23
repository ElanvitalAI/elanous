import { Command } from 'commander';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { handRuntimeNames } from '../../../graph-v2/hand-runtime-selection.js';
import { loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { writeVerbUnitReceipt } from '../../../worker/child-work-graph.js';
import type { verbBodyMatrix } from '../../../graph-runner/verb-body-matrix.js';
import type { SimWorldScenario } from '../types.js';

export function verbBodyMatrixScenario(
  id = 'VERB-BODY-MATRIX-KPI',
  commandPath = ['graph', 'runs', 'verb-matrix'],
): SimWorldScenario { return {
  id,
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
    save(graphId, 'capsule', early, [{ result: true, evidence: {} }]);
    const hand = (childRunId: string) => ({ evidence: {
      verb: 'watch', body: { kind: 'hand-tab', id: 'pane' }, runtime, childRunId,
      actualBrain: brain, reason: 'verified-child-receipt',
    } });
    save('verb-on-hand-tab', 'parent', late,
      ['a-new', 'z-old', 'a-new', 'preview', 'absent'].map(hand));
    const { dirs } = loadElanWorkdirPolicy();
    const artifactsDir = join(root, dirs.runs, 'scene', 'bodies', 'child', dirs.artifacts);
    if (!writeVerbUnitReceipt({ stateRoot: root, artifactsDir, bodyId: 'child', graphId, graphRunId: 'capsule', verb: 'watch' })) {
      throw new Error('valid child watch receipt was not written');
    }
    writeFileSync(join(artifactsDir, 'verb.verify.json'), '{');

    let stdout = '';
    const program = new Command().exitOverride().configureOutput({ writeOut: text => { stdout += text; } });
    registerGraphCommands(program, { root });
    await program.parseAsync([...commandPath, '--json'], { from: 'user' });
    const report: ReturnType<typeof verbBodyMatrix> = JSON.parse(stdout);
    const { cells, rejected, unreadable } = report;
    const tab = cells.find(c => c.verb === 'watch' && c.runtime === runtime);
    const child = cells.find(c => c.verb === 'watch' && c.body === 'child-harness');
    ctx.recorder.event('verb.matrix', { tab, child, rejected, unreadable });
    const verbsCount = shippedVerbCatalog().catalog?.verbs.length ?? 0;
    const expectedCells = verbsCount * (handRuntimeNames().length + 2);
    const ok = cells.length === expectedCells && new Set(cells.map(c => [c.verb, c.body, c.runtime].join('/'))).size === expectedCells
      && cells.filter(c => !c.runs && c.lastRunId === null && !c.brains.length).length === expectedCells - 2
      && cells.filter(c => c.body === 'subagent').length === verbsCount
      && tab?.runs === 2 && tab.lastRunId === 'a-new' && tab.brains.length === 1
      && tab.brains[0]?.provider === brain.provider && tab.brains[0]?.model === brain.model && tab.brains[0]?.runs === 2
      && child?.runs === 1 && child.lastRunId === 'capsule' && child.brains[0]?.provider === null
      && rejected === 2 && unreadable === 1;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(report) };
  },
}; }

export const simWorldScenarios: readonly SimWorldScenario[] = [verbBodyMatrixScenario()];
