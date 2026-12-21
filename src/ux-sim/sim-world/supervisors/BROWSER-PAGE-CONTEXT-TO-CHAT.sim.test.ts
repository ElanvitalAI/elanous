import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './BROWSER-PAGE-CONTEXT-TO-CHAT.js';

test('registered supervisor exercises page dispatch and refusals', async () => {
  const id = 'BROWSER-PAGE-CONTEXT-TO-CHAT';
  const pack = loadSimWorldPack('supervisors', join(import.meta.dir, '../../worlds'));
  expect(pack.scenarios.find(row => row.id === id)?.module).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  const universeRoot = mkdtempSync(join(tmpdir(), 'page-send-'));
  const passed: string[] = [];
  const recorder = { event(_: string, data: { pass: boolean; name: string }) {
    if (data.pass) passed.push(data.name);
  } };
  try {
    const scene = simWorldScenarios.find(s => s.id === id)!;
    expect(await scene.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(passed).toEqual(['explicit action', 'one accepted page', 'password', 'same URL reload during password check',
      'masked before dispatch', 'selection and chip limits', 'no chat', 'agent tab']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
