import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { simWorldScenarios } from './REPAIR-CHECK-ASKED-ONCE.js';
test('fleet/REPAIR-CHECK-ASKED-ONCE', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-facts-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('fleet/REPAIR-CHECK-ASKED-ONCE registers the repair facts cache reach', () => {
  const row = readOpsRegistry('graphs/policies/ops-values.yaml').keys.find(key => key.pattern === 'fleet-conductor.yaml#repair.facts_kept_max');
  expect(row?.pattern).toBe('fleet-conductor.yaml#repair.facts_kept_max');
  expect(row?.file).toBe('fleet-conductor.yaml');
  expect(row?.path).toEqual(['repair', 'facts_kept_max']);
  expect(row?.reach).toBe('headquarters');
});
