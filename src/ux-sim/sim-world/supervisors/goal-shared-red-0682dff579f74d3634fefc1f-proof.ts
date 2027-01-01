import { deepStrictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectGraphEvents } from '../../../graph-runner/graph-notify.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-0682DFF579F74D3634FEFC1F-PROOF',
  title: 'Publish success produces one graph event',
  async run(ctx) {
    const root = ctx.universeRoot;
    const graphsDir = join(root, 'graphs');
    const runDir = join(root, 'graph-runs', 'release-loop');
    mkdirSync(graphsDir, { recursive: true });
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(graphsDir, 'release-loop.yaml'), readFileSync(join(import.meta.dir, '../../../../graphs/release/release-loop.yaml')));
    const unrelated = join(root, 'unrelated-pr.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    const statePath = join(runDir, 'run-publish-ok.json');
    const graphId = 'release-loop';
    const nodeId = 'publish';
    writeFileSync(statePath, JSON.stringify({ graphId, runId: 'run-publish-ok', status: 'done', path: [nodeId], nodes: [{ nodeId, ok: true, exit: 0, executed: true }], executed: 1, dryRun: false, statePath }));
    const events = collectGraphEvents({ root, graphsDir });
    try {
      deepStrictEqual(events.map(({ graphId, runId, nodeId, kind, status, visit }) => [graphId, runId, nodeId, kind, status, visit]), [
        ['release-loop', 'run-publish-ok', 'publish', 'node', 'ok', 1],
      ]);
      deepStrictEqual(readFileSync(unrelated, 'utf8'), 'unrelated pull request change\n');
      ctx.recorder.event('publish.notification', { events });
      return { ok: true };
    } catch (error) { return { ok: false, diff: `publish notification: ${String(error)}` }; }
  },
}];
