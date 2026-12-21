// SCENE-AUTHOR-54CEFB6AEC90374624D0878A — the focused RED→GREEN for supervisors/GUARDIAN-ACT-BODY.
import { runSimWorlds } from '../kernel.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { runGuardianActBody, simWorldScenarios } from './GUARDIAN-ACT-BODY.js';

const root = resolve(import.meta.dir, '../../../..');
function ctx(universeRoot: string): SimWorldScenarioContext {
  return { world: 'supervisors', scenarioId: 'GUARDIAN-ACT-BODY', seed: 1, engine: 'graph', universeRoot,
    recorder: { event: () => undefined }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
}

test('the per-slug shards register supervisors/GUARDIAN-ACT-BODY (pack ⊕ expect ⊕ module) without a shared index edit', () => {
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GUARDIAN-ACT-BODY.yaml'), 'utf8')).toContain('id: GUARDIAN-ACT-BODY');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GUARDIAN-ACT-BODY.json'), 'utf8')) as { entries?: Record<string, { expect?: string; cell?: string }> };
  const e = doc.entries?.['supervisors/GUARDIAN-ACT-BODY'];
  expect(e?.expect).toBe('green');
  expect(e?.cell).toBe('GUARDIAN-ACT-BODY');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GUARDIAN-ACT-BODY']);
});

test('GUARDIAN-ACT-BODY executes mapped mail and returns its receipt in one pass on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-guardian-act-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GUARDIAN-ACT-BODY', engine: 'both', seed: 1,
      stateRoot, runId: 'guardian-act', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios.map(row => row.engine).sort()).toEqual(['graph', 'legacy']);
    for (const row of result.scenarios) {
      expect(row, JSON.stringify(result.scenarios)).toMatchObject({ actual: 'pass', verdict: 'pass' });
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);

test('E1 · disabling the act doors makes the scene fail (the rejection lacks its explanation)', async () => {
  const u = mkdtempSync(join(tmpdir(), 'sim-guardian-act-body-off-'));
  try {
    const r = await runGuardianActBody(ctx(u), { disableDoors: true });
    expect(r.ok).toBe(false);
    expect(r.ok === false ? r.reason : '').toContain('No action door');
  } finally { rmSync(u, { recursive: true, force: true }); }
}, 60_000);
