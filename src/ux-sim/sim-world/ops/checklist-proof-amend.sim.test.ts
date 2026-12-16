import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { proofAmendScene, simWorldScenarios } from './checklist-proof-amend.js';

test('ops/CHECKLIST-PROOF-AMEND passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/ops/checklist-proof-amend.yaml'), 'utf8')).toContain('id: CHECKLIST-PROOF-AMEND');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/ops/checklist-proof-amend.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['ops/CHECKLIST-PROOF-AMEND']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-proof-amend-'));
  try {
    const ctx = {
      world: 'ops', scenarioId: 'CHECKLIST-PROOF-AMEND', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-proof-amend-dbg-'));
      try { console.error(JSON.stringify(proofAmendScene(join(dir, 'config'), join(dir, 'repo')).observed, null, 1).slice(0, 4000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
