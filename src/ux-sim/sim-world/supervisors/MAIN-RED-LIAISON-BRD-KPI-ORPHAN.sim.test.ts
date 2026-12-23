import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MAIN-RED-LIAISON-BRD-KPI-ORPHAN.js';

const root = resolve(import.meta.dir, '../../../..');

for (const engine of ['legacy', 'graph'] as const) {
  test(`supervisors/MAIN-RED-LIAISON-BRD-KPI-ORPHAN passes on the ${engine} engine and is registered green`, async () => {
    expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/MAIN-RED-LIAISON-BRD-KPI-ORPHAN.yaml'), 'utf8'))
      .toContain('module: src/ux-sim/sim-world/supervisors/MAIN-RED-LIAISON-BRD-KPI-ORPHAN.ts');
    const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/MAIN-RED-LIAISON-BRD-KPI-ORPHAN.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
    expect(doc.entries?.['supervisors/MAIN-RED-LIAISON-BRD-KPI-ORPHAN']?.expect).toBe('green');
    expect(simWorldScenarios.map(s => s.id)).toEqual(['MAIN-RED-LIAISON-BRD-KPI-ORPHAN']);
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-brd-kpi-orphan-'));
    const events: { kind: string; data: unknown }[] = [];
    try {
      const ctx = { world: 'supervisors', scenarioId: 'MAIN-RED-LIAISON-BRD-KPI-ORPHAN', seed: 1, engine, universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx), JSON.stringify(events)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 60_000);
}
