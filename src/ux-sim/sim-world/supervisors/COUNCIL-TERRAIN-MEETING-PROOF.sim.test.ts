import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COUNCIL-TERRAIN-MEETING-PROOF.js';

test('supervisors/COUNCIL-TERRAIN-MEETING-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/COUNCIL-TERRAIN-MEETING-PROOF.yaml'), 'utf8')).toContain('id: COUNCIL-TERRAIN-MEETING-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/COUNCIL-TERRAIN-MEETING-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/COUNCIL-TERRAIN-MEETING-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['COUNCIL-TERRAIN-MEETING-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-terrain-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'COUNCIL-TERRAIN-MEETING-PROOF', seed: 3, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    const replay = events.filter(e => e.kind === 'council-replay').map(e => e.data);
    expect(replay).toHaveLength(6);
    for (const seed of [1, 2, 3]) {
      expect(replay).toContainEqual(expect.objectContaining({
        seed, id: 'original',
        agenda: expect.arrayContaining([expect.objectContaining({ kind: 'first-short', stage: 'pregate', owner: 'GATE-DESK' })]),
        utterances: expect.arrayContaining([expect.objectContaining({ item: 'short:pregate', speaker: 'COS', act: 'decide' })]),
        decisions: expect.arrayContaining([expect.objectContaining({ item: 'short:pregate', kind: 'prescribe', supplier: 'GUARDIAN' })]),
      }));
      expect(replay).toContainEqual(expect.objectContaining({ seed, id: 'pr',
        decisions: expect.arrayContaining([expect.objectContaining({ item: 'short:pr', kind: 'note', owner: null })]),
      }));
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
