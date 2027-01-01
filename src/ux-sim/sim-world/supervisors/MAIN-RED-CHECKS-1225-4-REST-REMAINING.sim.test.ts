import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { focusedCheckPassed, simWorldScenarios } from './MAIN-RED-CHECKS-1225-4-REST-REMAINING.js';

test('focused check refuses missing, skipped and failed results', () => {
  expect(focusedCheckPassed(0, ' 1 pass\n 0 fail\n')).toBe(true);
  expect(focusedCheckPassed(0, '')).toBe(false);
  expect(focusedCheckPassed(1, ' 1 pass\n 0 fail\n')).toBe(false);
  expect(focusedCheckPassed(0, ' 0 pass\n 0 fail\n')).toBe(false);
  expect(focusedCheckPassed(0, ' 1 pass\n 1 skip\n 0 fail\n')).toBe(false);
  expect(focusedCheckPassed(0, ' 1 pass\n 1 fail\n')).toBe(false);
});

test('scene isolates the doctor version probe from an old host tool', async () => {
  if (process.platform === 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'old-host-tool-'));
  const marker = join(dir, 'host-tool-ran');
  const originalPath = process.env.PATH;
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\necho called > '${marker}'\necho 'gh version 2.45.0'\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${originalPath ?? ''}`;
  const events: Array<{ file?: string; exit?: number; found?: boolean[] }> = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'MAIN-RED-CHECKS-1225-4-REST-REMAINING', seed: 1, engine: 'graph', universeRoot: dir, recorder: { event: (_kind: string, data: typeof events[number]) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(4);
    expect(events[0]).toMatchObject({ file: 'src/cli/doctor-cli.test.ts', exit: 0 });
    expect(events[3]?.found).toEqual([true, true, true, true]);
    expect(existsSync(marker)).toBe(false);
  } finally {
    if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

test('remaining checks and previous help repair run in the registered scene', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const id = 'MAIN-RED-CHECKS-1225-4-REST-REMAINING';
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors', `${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const shard = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors', `${id}.json`), 'utf8'));
  expect(shard.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-red-rest-'));
  const events: unknown[] = [];
  const originalDispatch = process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
  const originalUniverse = process.env.ELANOUS_SIM_UNIVERSE;
  process.env.ELANOUS_CAPSULE_PROD_DISPATCH = '1';
  process.env.ELANOUS_SIM_UNIVERSE = '1';
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(4);
  } finally {
    if (originalDispatch === undefined) delete process.env.ELANOUS_CAPSULE_PROD_DISPATCH; else process.env.ELANOUS_CAPSULE_PROD_DISPATCH = originalDispatch;
    if (originalUniverse === undefined) delete process.env.ELANOUS_SIM_UNIVERSE; else process.env.ELANOUS_SIM_UNIVERSE = originalUniverse;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
