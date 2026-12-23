import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { trainPolicyReader } from '../../../land-graph/train/live.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SYSTEM-LANDS-NAMED-KINDS.js';

test('supervisors/SYSTEM-LANDS-NAMED-KINDS passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/SYSTEM-LANDS-NAMED-KINDS.yaml'), 'utf8')).toContain('id: SYSTEM-LANDS-NAMED-KINDS');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/SYSTEM-LANDS-NAMED-KINDS.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/SYSTEM-LANDS-NAMED-KINDS']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-named-kinds-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'SYSTEM-LANDS-NAMED-KINDS', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('the ledger value reaches the policy the landing door reads, and an unknown kind is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'named-kinds-value-'));
  const set = (value: string) => setOpsValue({ key: 'land-train.yaml#system_lands.named', value, by: 'OP', why: 'sim' } as never, { stateRoot: root } as never);
  try {
    expect(trainPolicyReader(root)().systemLands?.named).toEqual(['none']);
    expect(await set('docs, anything')).toMatchObject({ ok: false });
    expect(await set('docs, tests')).toMatchObject({ ok: true });
    expect(trainPolicyReader(root)().systemLands?.named).toEqual(['docs', 'tests']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
