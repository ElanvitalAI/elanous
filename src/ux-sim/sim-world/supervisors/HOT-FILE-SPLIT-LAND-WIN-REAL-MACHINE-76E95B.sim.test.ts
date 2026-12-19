import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HOT-FILE-SPLIT-LAND-WIN-REAL-MACHINE-76E95B.js';

for (const scenario of simWorldScenarios) {
  test(scenario.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'win-policy-'));
    try {
      const context = { universeRoot } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
