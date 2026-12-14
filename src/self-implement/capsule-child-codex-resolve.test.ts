import type { SpawnSyncOptions } from 'node:child_process';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultSeams } from './seams.js';

test('the fleet implement child receives the derived capsule root in either transport', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'fleet-implement-scope-'));
  const configDir = join(cwd, '.elanous-test');
  mkdirSync(configDir);
  const saved = Object.fromEntries(['ELANOUS_HARNESS_ENTRANCE', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY',
    'CODEX_HOME', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH', 'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM'].map(key => [key, process.env[key]]));
  process.env.ELANOUS_HARNESS_ENTRANCE = 'fleet-child-harness';
  process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
  process.env.ELANOUS_LLM_MODE = 'real';
  process.env.ELANOUS_TEST_FAKE_LLM = '1';
  process.env.CODEX_HOME = join(cwd, 'parent-codex');
  process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = join(cwd, 'parent-mirror', 'auth.json');
  try {
    const scopes: unknown[] = [];
    const seams = defaultSeams({
      configDir, stateDir: configDir, ptyAvailable: () => true,
      runHeadlessGoalLoopPty: async ({ stateDir, stateDirSource, childEnv }) => {
        scopes.push({ root: stateDir, source: stateDirSource, childEnv });
        throw new Error('PTY unavailable');
      },
      spawnSync: ((_command: string, _argv: string[], options: SpawnSyncOptions) => {
        scopes.push({ root: options.env?.ELANOUS_STATE_DIR, source: options.env?.ELANOUS_STATE_DIR_SOURCE,
          home: options.env?.CODEX_HOME, mirrorOverride: options.env?.ELANOUS_REMOTE_CODEX_MIRROR_PATH });
        return { status: 0, stdout: 'GOAL-COMPLETE', stderr: '' };
      }) as unknown as NonNullable<Parameters<typeof defaultSeams>[0]>['spawnSync'],
    });
    await seams.implement({ cwd, feature: 'Fixture implement goal', runId: 'fixture-capsule-implement' });
    expect(scopes).toEqual([
      { root: configDir, source: 'derived', childEnv: {
        ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
        ELANOUS_LLM_MODE: 'real',
        ELANOUS_TEST_FAKE_LLM: '1',
      } },
      { root: configDir, source: 'derived', home: undefined, mirrorOverride: undefined },
    ]);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(cwd, { recursive: true, force: true });
  }
});
