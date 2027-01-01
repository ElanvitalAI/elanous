import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { misplaceClientDirective, simWorldScenarios } from './GOAL-MAIN-BROKEN-WEB-BUILD-EFD935C8C740-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the mutation follows the first import rather than a particular adjacent import', () => {
  expect(misplaceClientDirective("'use client';\n\n// screen\nimport { x } from './other';\nexport { x };\n")).toEqual({ fixed: "'use client';\n\n// screen\nimport { x } from './other';", broken: "\n\n// screen\nimport { x } from './other';\n'use client';\nexport { x };\n" });
  expect(() => misplaceClientDirective("import x from 'x';\n'use client';\n")).toThrow();
  expect(() => misplaceClientDirective("'use client';\nexport {};\n")).toThrow();
});

test('real web build exports automations and refuses the removed repair', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'web-proof-test-'));
  const events: unknown[] = [];
  try {
    const recorder = { event(name: string, value: unknown) { events.push({ name, value }); } } as SimWorldScenarioContext['recorder'];
    const seen = new Set<string>();
    const readProduct = productReader(resolve(import.meta.dir, '../../../..'), recorder, seen);
    const ctx = { universeRoot, recorder, readProduct } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect([...seen]).toEqual(['apps/pwa/src/components/automations/EventRules.tsx']);
    expect(events.at(-1)).toEqual({ name: 'web-build-proof', value: { repaired: 'build passed; automations exported', removedRepair: 'build failed on misplaced use client in EventRules' } });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
// source: apps/pwa/scripts/static-generation.ts (two builds, each with two 300-second attempts).
}, 1_400_000);
