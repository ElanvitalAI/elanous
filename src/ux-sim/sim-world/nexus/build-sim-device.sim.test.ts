import { sceneTests } from '../green-grid/green-command-test.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { createFakeNexusBoardServer } from '../../fake-nexus-board-server.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './build-sim-device.js';
import { simWorldScenarios as appFolderScenarios } from './APP-FOLDER-IS-A-GIT-FOLDER-WITH-THE-HOOK.js';

sceneTests(simWorldScenarios.filter((scene) => scene.id !== 'NEXUS-BOARD-BUILD-SIM-DEVICE'));
test('BUILD-SIM-DEVICE uses the isolated Nexus board', async () => {
  const scene = simWorldScenarios.find((item) => item.id === 'NEXUS-BOARD-BUILD-SIM-DEVICE')!;
  const server = createFakeNexusBoardServer();
  const events: unknown[] = [];
  const ctx = { device: (id: string) => { expect(id).toBe('nexus-board'); return server; }, recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext;
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([['nexus-board', { ownedCards: 1, denied: 401 }]]);
});
test('BUILD-SIM-DEVICE runs from its registered pack with its green expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-device-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'nexus-device', worldId: 'nexus', only: 'NEXUS-BOARD-BUILD-SIM-DEVICE', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: join(import.meta.dir, '../../worlds/expect/nexus/build-sim-device.json') });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: 내부 문서 `SIMKIT`
}, 120_000);
sceneTests(appFolderScenarios, [1]);
