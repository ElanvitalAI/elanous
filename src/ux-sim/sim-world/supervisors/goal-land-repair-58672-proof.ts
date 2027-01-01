import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const threeOptionHitlGraph = `graph_id: hitl-dry-run-3opt-58672
version: 1
entry_node: ask
terminal_nodes: [done, failed]
nodes:
  - { node_id: ask, kind: hitl, recipe: none, max_visits: 1, hitl: { options: [{ key: split, exit: split }, { key: retry, exit: retry }, { key: abort, exit: abort, default: true }] }, input: { approval: 'Pick a path' } }
  - { node_id: split-path, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: retry-path, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: ask, on: outcome, map: { split: split-path, retry: retry-path, abort: failed } }
  - { from: split-path, to: done }
  - { from: retry-path, to: done }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58672-PROOF',
  title: 'PR #58672 dry-run 3-option HITL default and same-head landing both pass',
  async run(ctx) {
    const graphDir = join(ctx.universeRoot, 'graph-58672');
    const stateDir = join(graphDir, 'state');
    mkdirSync(stateDir, { recursive: true });
    const graphPath = join(graphDir, 'graph.yaml');
    writeFileSync(graphPath, threeOptionHitlGraph);
    writeFileSync(join(graphDir, 'recipes.yaml'), '{}\n');

    const dryRunState = await runGraph(graphPath, {
      dryRun: true,
      quiet: true,
      deps: { root: stateDir },
    });
    if (dryRunState.status !== 'failed') {
      return simWorldFailure(
        'Dry-run 3-option HITL did not preview the default abort exit to failed',
        JSON.stringify({ status: dryRunState.status, currentNode: dryRunState.currentNode }),
      );
    }

    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const landRoot = join(ctx.universeRoot, 'land-58672');
    const pr: PrInfo = {
      number: 58672,
      head,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: 'fix(graph-runner): preview default exit on 2+ option HITL dry runs',
      author: 'fixture',
      files: ['src/graph-runner/runner.ts'],
    };
    const receipt: Receipt = {
      dir: landRoot,
      rawDir: landRoot,
      head,
      host: 'fixture',
      focused: ['src/graph-runner/graph-depth-hitl-n.test.ts'],
      focusedExit: 0,
    };
    let lands = 0;
    const deps: LandDeps = {
      stateRoot: landRoot,
      now: () => new Date('2026-12-28T00:00:00Z'),
      mode: 'live',
      synthetic: true,
      slots: 1,
      listPrs: async () => [pr],
      prNow: async () => pr,
      receipt: () => receipt,
      olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }),
      security: () => [],
      land: async () => {
        lands++;
        return { rc: 0, text: 'merged' };
      },
      post: () => {},
      record: () => {},
    };
    const tick = await tickLand(deps);
    const row = readLedger(landRoot).find(r => r.pr === 58672 && r.event === 'landed');
    if (tick.decisions.find(d => d.pr === 58672)?.action !== 'land' || row?.head !== head || lands !== 1) {
      return simWorldFailure('Landing tick did not land PR #58672 on the same head');
    }

    ctx.recorder.event('land-58672', {
      head,
      dryRunStatus: dryRunState.status,
      dryRunNode: dryRunState.currentNode,
      landed: row.head,
    });
    return { ok: true };
  },
}];
