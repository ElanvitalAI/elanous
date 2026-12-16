import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { recoveredScene, simWorldScenarios } from './GOAL-HOST-RECOVERED-TRIGGER-PROOF.js';

test('supervisors/GOAL-HOST-RECOVERED-TRIGGER-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-HOST-RECOVERED-TRIGGER-PROOF.yaml'), 'utf8')).toContain('id: GOAL-HOST-RECOVERED-TRIGGER-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-HOST-RECOVERED-TRIGGER-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-HOST-RECOVERED-TRIGGER-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-host-recovered-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-HOST-RECOVERED-TRIGGER-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-host-recovered-dbg-'));
      try { console.error(JSON.stringify((await recoveredScene(dir)).observed, null, 1).slice(0, 4000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
