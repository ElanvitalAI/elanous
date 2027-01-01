import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios } from './fu-edge-win-native-vault-export.js';
import { runRepairScenes } from '../../../self-implement/seams.js';
import { runSimWorlds } from '../kernel.js';

const id = 'fu-edge-win-native-vault-export';
const worlds = join(import.meta.dir, '../../worlds');

test('the desktop pack and expectation identify the executable scope scene', () => {
  const pack = parse(readFileSync(join(worlds, 'packs/desktop/fu-edge-win-native-vault-export.yaml'), 'utf8'));
  const table = JSON.parse(readFileSync(join(worlds, 'expect/desktop/fu-edge-win-native-vault-export.json'), 'utf8'));
  expect(pack.scenarios).toEqual([{ id, module: 'src/ux-sim/sim-world/desktop/fu-edge-win-native-vault-export.ts' }]);
  expect(table.entries[`desktop/${id}`]).toEqual({
    expect: 'green',
    greenSince: 'FU-EDGE-WIN-NATIVE-VAULT-EXPORT',
    reason: 'The shipped CLI creates one organization scope request and refuses an invalid name.',
  });
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
});

test('repair gate discovers all three registered files', async () => {
  const calls: string[][] = [];
  const result = await runRepairScenes(process.cwd(), [
    'src/ux-sim/sim-world/desktop/fu-edge-win-native-vault-export.ts',
    'src/ux-sim/worlds/expect/desktop/fu-edge-win-native-vault-export.json',
    'src/ux-sim/worlds/packs/desktop/fu-edge-win-native-vault-export.yaml',
  ], 60_000, Date.now(), async (_command, args) => {
    calls.push(args);
    return { code: 0, stdout: '(pass) selected', stderr: '', timedOut: false };
  }, 'test-base'); // source: #66752
  expect(result.passed).toBe(true);
  expect(calls).toEqual([['bin/elanous.mjs', '--test', 'sim', 'world', 'run', 'desktop', '--only', 'fu-edge-win-native-vault-export', '--seed', '1']]);
});

test('the real world runner selects the registered scene and expectation', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'vault-export-world-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: id, stateRoot, runId: 'vault-export', engine: 'legacy',
      seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000); // source: #66752

test('the real CLI deduplicates requests and refuses an invalid name', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vault-export-scene-'));
  const events: unknown[] = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
    } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events).toEqual([{ kind: 'scope.request.checked', data: { requests: 3, cards: 1 } }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000); // source: #66752
