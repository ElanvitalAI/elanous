import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GATE-PARSERS-READ-JUNIT.js';

test('supervisors/GATE-PARSERS-READ-JUNIT sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GATE-PARSERS-READ-JUNIT.yaml'), 'utf8')).toContain('id: GATE-PARSERS-READ-JUNIT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GATE-PARSERS-READ-JUNIT.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GATE-PARSERS-READ-JUNIT']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GATE-PARSERS-READ-JUNIT']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-gate-parsers-junit-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GATE-PARSERS-READ-JUNIT', seed: 3, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const first = await simWorldScenarios[0]!.run(ctx);
    const second = await simWorldScenarios[0]!.run(ctx);
    expect(first, JSON.stringify(events)).toEqual({ ok: true });
    expect(second, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
