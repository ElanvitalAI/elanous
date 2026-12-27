import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readTriggerDecl, detectorOwnerRefusal } from '../../../loops/trigger-registry.js';
import { lintSupervisor } from '../../../loop-agent/v3/supervisor.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const repo = resolve(import.meta.dir, '../../../..');
test('daily canary uses real lifecycle events and pinned expectations', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'elan-canary-proof-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: join(repo, 'src/ux-sim/worlds'),
      only: 'GOAL-M5-ELAN-CANARY-MISSION-PROOF', seed: 1, engine: 'both',
      expectFile: join(repo, 'src/ux-sim/worlds/expect/supervisors/elan-canary-mission.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`), JSON.stringify(out.rows)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);

test('rebuilt canary row proof exercises the shipped entry and boundaries', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'canary-rebuild-proof-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: join(repo, 'src/ux-sim/worlds'),
      only: 'REBUILD-PR-57982-PROOF', seed: 1, engine: 'both',
      expectFile: join(repo, 'src/ux-sim/worlds/expect/supervisors/REBUILD-PR-57982-PROOF.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`), JSON.stringify(out.rows)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);

test('daily trigger invokes the live canary command', () => {
  const decl = readTriggerDecl('graphs/triggers/elan-canary-mission.yaml', repo);
  expect(decl.cutoverAfter).toBe(0);
  expect(detectorOwnerRefusal(decl, join(repo, 'graphs/loop-agents'))).toBeNull();
  expect(lintSupervisor('tc-super-agent', join(repo, 'graphs/loop-agents'), { parity: true }).errors).toEqual([]);
  const graph = readGraphFile(join(repo, 'graphs/triggers/elan-canary-mission.yaml'));
  const recipes = parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8'));
  expect(graph.loop.trigger.cron).toBe('20 7 * * *');
  expect(graph.nodes[0].recipe).toBe('cmd:elan-canary-mission');
  expect(recipes['elan-canary-mission'].command).toContain('scripts/elan-canary-mission.ts');
  expect(graph.edges[0].map).toEqual({ ok: 'done', fail: 'failed', error: 'failed' });
});
