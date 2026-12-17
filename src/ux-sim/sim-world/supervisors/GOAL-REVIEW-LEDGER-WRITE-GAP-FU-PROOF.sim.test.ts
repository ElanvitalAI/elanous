import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-REVIEW-LEDGER-WRITE-GAP-FU-PROOF.js';

test('supervisors/GOAL-REVIEW-LEDGER-WRITE-GAP-FU-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-REVIEW-LEDGER-WRITE-GAP-FU-PROOF.yaml'), 'utf8')).toContain('id: GOAL-REVIEW-LEDGER-WRITE-GAP-FU-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-REVIEW-LEDGER-WRITE-GAP-FU-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-REVIEW-LEDGER-WRITE-GAP-FU-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-REVIEW-LEDGER-WRITE-GAP-FU-PROOF']);
  const tmp = tmpdir();
  const universeRoot = mkdtempSync(join(isInsideOpsRoot(tmp) ? '/tmp' : tmp, 'sim-review-ledger-gap-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-REVIEW-LEDGER-WRITE-GAP-FU-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
