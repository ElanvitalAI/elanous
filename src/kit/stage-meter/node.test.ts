import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Facts } from '../bottleneck-doctor/index.js';
import { runStageMeterNode, stageMeterLogPath } from './node.js';

const facts = (at: number): Facts => ({ at, metrics: { lands_per_hour: 12, greens_per_hour: 7, 'target:lands_per_hour': 30 }, risk: {} as Facts['risk'], overloadedHosts: [], throughputAt: null });

test('the TC stage meter measures without the doctor follow-up and appends one row per tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-meter-'));
  try {
    const seen: unknown[] = [];
    const observe = async (_root: string, now: number, _config: unknown, io: { followUps: false }) => { seen.push(io); return facts(now); };
    const ctx = { input: { vars: { stateRoot: root } }, nodeInput: { operation: 'measure' } };
    expect(await runStageMeterNode(ctx, { observe: observe as never })).toMatchObject({ outcome: 'ok', metrics: 3 });
    await runStageMeterNode(ctx, { observe: observe as never });
    expect(seen).toEqual([{ followUps: false }, { followUps: false }]);
    const rows = readFileSync(stageMeterLogPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { metrics: Record<string, number> });
    expect(rows).toHaveLength(2);
    expect(rows[1]!.metrics.lands_per_hour).toBe(12);
    expect(JSON.parse(readFileSync(join(root, 'stage-meter', 'last-tick.json'), 'utf8'))).toMatchObject({ metrics: 3 });
    await expect(runStageMeterNode({ ...ctx, nodeInput: { operation: 'act' } }, { observe: observe as never })).rejects.toThrow('Unknown stage meter node');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the meter trigger is TC-owned, measure-only and wired to its recipe', () => {
  const repo = join(import.meta.dir, '../../..');
  const graph = parse(readFileSync(join(repo, 'graphs/triggers/stage-meter.yaml'), 'utf8')) as { loop: { owner: string }; nodes: { node_id: string; recipe: string }[] };
  expect(graph.loop.owner).toBe('TC');
  expect(graph.nodes.map(n => n.node_id)).toEqual(['measure', 'done', 'failed']);
  const recipes = parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
  expect(recipes['stage-meter-node']!.command).toContain('src/kit/stage-meter/node.ts');
});
