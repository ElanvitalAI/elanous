import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-PAGE-CONTEXT-CHIP-NEXT-PROOF.js';

test('registered chip-next proof exercises native menu, real DOM extraction and local chip replacement', async () => {
  const scene = simWorldScenarios[0];
  const pack = loadSimWorldPack('supervisors', join(import.meta.dir, '../../worlds'));
  expect(pack.scenarios.find(row => row.id === scene.id)?.module).toBe(`src/ux-sim/sim-world/supervisors/${scene.id}.ts`);
  const universeRoot = mkdtempSync(join(tmpdir(), 'chip-next-'));
  const checks: string[] = [];
  const recorder = { event(_: string, data: { pass: boolean; name: string }) {
    if (data.pass) checks.push(data.name);
  } };
  try {
    expect(await scene.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(checks).toContain('one table chip with only selected cell text');
    expect(checks).toContain('reload during extraction refused');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
