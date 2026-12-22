import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { lintOfficePlan, runOfficeJob, type OfficePorts, type OfficeRow } from '../../../desktop/office-job.js';

test.each(['PROOF', 'MISSING-REASON', 'UNIT-FAILURE', 'SECURE-DESKTOP'])(
  'desktop office scene %s persists layer evidence on both engines', async suffix => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'office-layer-'));
  try {
    const result = await runSimWorlds({ worldId: 'desktop', only: `GOAL-OFFICE-LAYER1-FIRST-POLICY-ROW-${suffix}`,
      engine: 'both', seed: 1, runId: 'office-policy', stateRoot, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) expect([row.verdict, row.diffFirstLine]).toEqual(['pass', null]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

function fixture(overrides: Partial<OfficePorts> = {}) {
  const rows: OfficeRow[] = [], calls: string[] = [];
  const ports: OfficePorts = {
    layers: () => ['api', 'dom', 'ax', 'pixel'], guard: async () => 'ready',
    execute: async (_, layer) => { calls.push(layer); return { status: 'failed', noEffects: true }; },
    receipt: row => { rows.push(row); }, ...overrides,
  };
  return { rows, calls, ports };
}
test('fallback is limited to one adjacent layer', async () => {
  const f = fixture();
  expect(await runOfficeJob([{ layer: 'api' }], f.ports)).toEqual({ status: 'failed' });
  expect(f.calls).toEqual(['api', 'dom']);
  expect(f.rows.at(-1)).toMatchObject({ layer: 'dom', reason: 'previous-layer-failed-without-effects' });
});
test('missing adjacent unit never jumps straight to screen', async () => {
  const f = fixture({ layers: () => ['api', 'pixel'] });
  expect(await runOfficeJob([{ layer: 'api' }], f.ports)).toEqual({ status: 'failed' });
  expect(f.calls).toEqual(['api']);
});
test('stop latch is checked again before fallback', async () => {
  let guards = 0;
  const f = fixture({ guard: async () => ++guards === 1 ? 'ready' : 'stopped' });
  expect(await runOfficeJob([{ layer: 'api' }], f.ports)).toEqual({ status: 'stopped' });
  expect(f.calls).toEqual(['api']);
  expect(f.rows.at(-1)).toMatchObject({ layer: 'dom', status: 'stopped' });
});
test.each(['uncertain', 'throw', 'needs-human'] as const)('%s execution never falls back', async mode => {
  let calls = 0;
  const f = fixture({ execute: async () => {
    calls++;
    if (mode === 'throw') throw Error('sensitive transport detail');
    return mode === 'uncertain' ? { status: 'failed', noEffects: false } : { status: 'needs-human' };
  } });
  expect(await runOfficeJob([{ layer: 'api' }], f.ports)).toEqual({ status: mode === 'needs-human' ? mode : 'failed' });
  expect(calls).toBe(1);
  expect(JSON.stringify(f.rows)).not.toContain('sensitive');
});
test('receipt write failure prevents dispatch', async () => {
  const f = fixture({ receipt: () => { throw Error('receipt unavailable'); } });
  await expect(runOfficeJob([{ layer: 'api' }], f.ports)).rejects.toThrow('receipt unavailable');
  expect(f.calls).toEqual([]);
});
test('lint rejects absent layers and untrusted reason text; screen with no API remains allowed', () => {
  expect(lintOfficePlan([{} as never], [['api']])[0]?.reason).toBe('missing-layer');
  expect(lintOfficePlan([{ layer: 'pixel', reason: 'sensitive' } as never], [['api', 'pixel']])[0]?.reason).toBe('invalid-reason');
  expect(lintOfficePlan([{ layer: 'pixel' }], [['pixel']])).toEqual([]);
});
