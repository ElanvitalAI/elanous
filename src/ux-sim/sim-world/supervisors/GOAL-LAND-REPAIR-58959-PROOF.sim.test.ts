import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SAVED-ANSWER-AND-ITS-CHECK-TEXT-AGREE.js';

test('supervisors/GOAL-LAND-REPAIR-58959-PROOF keeps both parent behaviours green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/SAVED-ANSWER-AND-ITS-CHECK-TEXT-AGREE.yaml'), 'utf8')).toContain('id: SAVED-ANSWER-AND-ITS-CHECK-TEXT-AGREE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/SAVED-ANSWER-AND-ITS-CHECK-TEXT-AGREE.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/SAVED-ANSWER-AND-ITS-CHECK-TEXT-AGREE']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['SAVED-ANSWER-AND-ITS-CHECK-TEXT-AGREE']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-58959-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'SAVED-ANSWER-AND-ITS-CHECK-TEXT-AGREE', seed: 58959,
      engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx), JSON.stringify(events)).toEqual({ ok: true });
    expect(events.map((event) => event.kind)).toEqual(['check-text-reopened']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
