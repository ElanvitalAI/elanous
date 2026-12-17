import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, staleGreenScene } from './PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU.js';

test('supervisors/PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU passes through the real `eln job` CLI and matches its shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU.yaml'), 'utf8')).toContain('id: PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-pregate-stale-green-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('the scene observes: token re-asks run over an earlier GREEN · the tokenless answer is the asker\'s done job, collected once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-pregate-stale-green-obs-'));
  try {
    const { fails, observed } = await staleGreenScene(dir);
    expect(fails).toEqual([]);
    expect(observed['S1 infra_retry: not answered · requeued · queued']).toEqual([false, true, 'queued']);
    expect(observed['S2 regate: not answered · requeued · queued']).toEqual([false, true, 'queued']);
    expect((observed['S3 tokenless: answered · done · rc 0 · by COS · the receipt'] as unknown[]).slice(0, 4)).toEqual([true, 'done', 0, 'COS']);
    expect(observed['S3 collect --by land-graph-rehome: its cancelled run once']).toEqual([['land-graph-rehome', 'cancelled', null]]);
    expect(observed['S3 a second collect: none for either']).toEqual([0, 0]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);
