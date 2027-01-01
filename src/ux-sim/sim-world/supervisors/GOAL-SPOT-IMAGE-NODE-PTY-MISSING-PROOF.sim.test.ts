import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF.js';

test('supervisors/GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF.yaml'), 'utf8')).toContain('id: GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-spot-native-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    // Real checkouts can have both modules above the synthetic host. They must not mask a missing module inside it.
    for (const name of ['node-pty', 'bufferutil']) {
      const dir = join(universeRoot, 'node_modules', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.js'), 'module.exports = {};\n');
    }
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF', seed: 3, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
