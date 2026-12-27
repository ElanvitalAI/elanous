import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { relocatedBundlePolicy, simWorldScenarios } from './win-policy-path-baked.js';

const node = Bun.which('node');

test.skipIf(!node)('WIN-POLICY-PATH-BAKED scene: relocated bundle policy · failed check row with «Fix»', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const recorder = { event(name: string, data: unknown) { events.push({ name, data }); } } as SimWorldScenarioContext['recorder'];
  expect(await simWorldScenarios[0]!.run({
    world: 'desktop', scenarioId: 'WIN-POLICY-PATH-BAKED', engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('Unexpected device access'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
  })).toEqual({ ok: true });
  expect(events).toEqual([{ name: 'desktop.win-policy-path', data: { bundle: ['deleted', 'planted', 'garbage'], plainNodeReadsFile: true, bakedFolder: true, failedChecks: 2, detects: 3 } }]);
});

test.skipIf(!node)('before the fix (0.4.17 getPolicy) the relocated bundle reads the baked path: ENOENT, or a planted policy', async () => {
  const before = join(resolve(import.meta.dir), 'win-policy-path-baked.before.fixture.cjs');
  const run = await relocatedBundlePolicy(node!, before);
  expect(run.deleted.status).not.toBe(0);
  expect(run.deleted.stderr).toContain('ENOENT');
  expect(run.planted.stdout).toContain('Planted'); // the old form read whatever sat at the baked path
});
