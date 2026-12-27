import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { assertInsideSandbox, withSandboxedWatchHarness } from './watch-standalone-record-device-evidence.js';

const id = 'WATCH-RECORD-DEVICE-EVIDENCE';
const ref = `supervisors/${id}`;

test('WATCH-RECORD-DEVICE-EVIDENCE is registered in supervisors world pack and expect file', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/watch-record-device-evidence.ts');
  expect(read('src/ux-sim/worlds/expect/supervisors/watch-record-device-evidence.json').entries[ref]?.expect).toBe('green');
});

test('assertInsideSandbox rejects path traversal outside universeRoot', () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-sandbox-edge-'));
  try {
    expect(() => assertInsideSandbox(root, '../outside.m4a')).toThrow('Sandbox escape refused');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('withSandboxedWatchHarness continues releasing remaining resources when one release throws', async () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-cleanup-edge-'));
  try {
    let laterReleased = false;
    let caught = '';
    try {
      await withSandboxedWatchHarness(
        {
          universeRoot: root,
          adapter: {
            async acquire(sandboxDir) {
              return {
                ok: true,
                session: {
                  sandboxDir,
                  resources: [],
                  async captureEvidence() {
                    return {};
                  },
                  async release() {
                    laterReleased = true;
                  },
                },
              };
            },
          },
        },
        async ({ registerResource }) => {
          registerResource({
            name: 'failing-resource',
            release: () => {
              throw new Error('cleanup boom');
            },
          });
          throw new Error('check boom');
        },
      );
    } catch (err) {
      caught = err instanceof Error ? err.message : String(err);
    }
    expect(caught).toBe('check boom');
    expect(laterReleased).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('WATCH-RECORD-DEVICE-EVIDENCE passes on both engines across 5 seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'watch-record-device-evidence-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: id,
        expectBaseFile: null,
        runId: `${id}-seed-${seed}`,
        stateRoot,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        isolate: 'inline',
      });
      expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
        [id, 'legacy', 'green', 'pass', 'pass'],
        [id, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(summary.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
