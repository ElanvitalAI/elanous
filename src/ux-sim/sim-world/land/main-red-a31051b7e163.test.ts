import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './main-red-a31051b7e163.js';
import type { SimWorldScenarioContext } from '../types.js';

test('main RED scene exercises both reported and recovered heads', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-red-recovery-'));
  const checks: unknown[] = [];
  try {
    const ctx = { world: 'land', scenarioId: 'MAIN-RED-A31051B7E163', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (name: string, data: unknown) => { if (name === 'main.check') checks.push(data); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(checks).toEqual([
      { head: 'a31051b7e1630873f11cd3a06dccf74d1556992b', verdict: 'red' },
      { head: '8ddce0bcdeeaafd4253446695e4390172494dfd2', verdict: 'green' },
    ]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
