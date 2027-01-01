import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { collectGraphEvents } from '../../../graph-runner/graph-notify.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-C656AB8BE2E484F4DEF6848F-PROOF',
  title: 'Release graph notify settings use supported outcomes',
  async run(ctx) {
    const repo = join(import.meta.dir, '../../../..');
    const source = readFileSync(join(repo, 'graphs/release/release-loop.yaml'), 'utf8');
    const graph = parse(source) as { nodes: Array<{ id: string; notify?: boolean | string | { on?: string | string[] } }> };
    const allowed = new Set(['always', 'all', 'node', 'ok', 'fail', 'success', 'failure', 'approval']);
    for (const node of graph.nodes) {
      const setting = node.notify;
      const on = typeof setting === 'object' && setting !== null ? setting.on : setting;
      const values = on === undefined || typeof on === 'boolean' ? [] : Array.isArray(on) ? on : [on];
      if (values.some(value => !allowed.has(value))) return { ok: false, diff: `Unknown notify value at ${node.id}` };
    }
    const graphsDir = join(ctx.universeRoot, 'graphs');
    const runDir = join(ctx.universeRoot, 'graph-runs/release-loop');
    mkdirSync(graphsDir, { recursive: true });
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(graphsDir, 'release-loop.yaml'), source);
    const records = ['publish', 'verify'].flatMap(nodeId => [{ nodeId, ok: true }, { nodeId, ok: false }]);
    const graphId = 'release-loop';
    writeFileSync(join(runDir, 'proof.json'), JSON.stringify({ graphId, runId: 'proof', status: 'done', path: [], nodes: records, dryRun: false }));
    const events = collectGraphEvents({ root: ctx.universeRoot, graphsDir }).map(({ nodeId, status }) => [nodeId, status]);
    const expected = [['publish', 'ok'], ['publish', 'fail'], ['verify', 'ok'], ['verify', 'fail']];
    if (JSON.stringify(events) !== JSON.stringify(expected)) return { ok: false, diff: `Expected four release notifications; got ${JSON.stringify(events)}` };
    const check = spawnSync(process.execPath, ['test', 'scripts/release-loop/release-loop-graph-structure.test.ts', '--test-name-pattern', 'publish and verify notify on ok and fail, and no node uses an unknown notify value'], { cwd: repo, encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot } });
    if (check.status !== 0) return { ok: false, diff: `Associated check failed: ${check.stderr}` };
    ctx.recorder.event('release-notifications', { events, check: 'passed' });
    return { ok: true };
  },
}];
