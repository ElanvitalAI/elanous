import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './JUDGE-BUTLER-ACT-BODY.js';

test('supervisors/JUDGE-BUTLER-ACT-BODY sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/JUDGE-BUTLER-ACT-BODY.yaml'), 'utf8')).toContain('id: JUDGE-BUTLER-ACT-BODY');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/JUDGE-BUTLER-ACT-BODY.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/JUDGE-BUTLER-ACT-BODY']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['JUDGE-BUTLER-ACT-BODY']);
  // r1 should: the scene leaves the repo work tree as it found it
  const { spawnSync } = await import('node:child_process');
  const tree = () => spawnSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).stdout;
  const before = tree();
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-judge-butler-act-body-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'JUDGE-BUTLER-ACT-BODY', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  expect(tree()).toBe(before);
}, 60_000);
