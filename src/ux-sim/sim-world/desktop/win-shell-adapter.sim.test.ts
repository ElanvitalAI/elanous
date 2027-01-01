import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-shell-adapter.js';

const expectedEvents: Record<string, string[]> = {
  'WIN-SHELL-ADAPTER': ['shell.adapter.policy', 'shell.adapter.selection'],
  'WIN-SHELL-ADAPTER-EDGES': ['shell.adapter.edges'],
};

for (const scenario of simWorldScenarios) {
  test(`desktop/${scenario.id} exercises the real adapter`, async () => {
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    const result = await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); },
      readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder,
    });
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(expectedEvents[scenario.id]);
  });
}

test('desktop/WIN-SHELL-ADAPTER works when shells are unavailable', () => {
  const emptyPath = mkdtempSync(resolve(tmpdir(), 'shell-path-'));
  try {
    const result = spawnSync(process.execPath, [
      'test', import.meta.path, '-t', 'desktop/WIN-SHELL-ADAPTER exercises the real adapter',
    ], { env: { ...process.env, PATH: emptyPath }, encoding: 'utf8', timeout: 30_000 });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('1 pass');
  } finally {
    rmSync(emptyPath, { recursive: true, force: true });
  }
}, 60_000);
