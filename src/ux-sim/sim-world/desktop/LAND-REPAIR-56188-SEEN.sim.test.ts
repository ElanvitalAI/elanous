import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './LAND-REPAIR-56188-SEEN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('LAND-REPAIR-56188-SEEN passes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-56188-'));
  const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
  expect(await simWorldScenarios[0]!.run({ world: 'desktop', scenarioId: 'LAND-REPAIR-56188-SEEN', engine: 'legacy', seed: 1, universeRoot: root, random: () => 0, device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder })).toEqual({ ok: true });
});
