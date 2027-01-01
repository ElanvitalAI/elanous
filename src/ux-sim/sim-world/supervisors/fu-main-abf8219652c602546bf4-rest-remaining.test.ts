import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runProof, simWorldScenarios } from './fu-main-abf8219652c602546bf4-rest-remaining.js';

test('scene runs the real reversible computer path after a successful checker', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'read-product-proof-'));
  try {
    const base = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: 'FU-MAIN-ABF8219652C602546BF4-REST-REMAINING', engine: 'legacy', seed: 1 });
    const events: string[] = [];
    const recorder: SimWorldScenarioContext['recorder'] = { ...base, event(name, data) { events.push(name); base.event(name, data); } };
    const ctx: SimWorldScenarioContext = { world: 'supervisors', scenarioId: simWorldScenarios[0]!.id, engine: 'legacy', seed: 1, universeRoot, random: () => 0, device: () => { throw new Error('no device'); }, readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder };
    expect(await runProof(ctx, () => {})).toEqual({ ok: true });
    expect(events).toContain('rtcu.reversible.ok-and-fail');
    expect(events).toContain('rtcu.reversible.apply-gate');
    expect(events).toContain('rtcu.reversible.vm-down-or-void');
    expect(events).toContain('rtcu.reversible.stop-rules');
    expect(events).toContain('read-product.type-contract');
    const failed = await runProof(ctx, () => { throw new Error('compiler failed'); });
    expect(failed.ok).toBe(false);
    expect(JSON.stringify(failed)).toContain('compiler failed');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
