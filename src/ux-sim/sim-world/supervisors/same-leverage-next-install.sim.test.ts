import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { sceneStepEnv } from './same-leverage-next-install.js';

test('scene step root replaces inherited state provenance together', () => {
  const env = sceneStepEnv({ ELANOUS_STATE_DIR: '/old', ELANOUS_STATE_DIR_SOURCE: 'derived', PATH: '/bin' }, '/scene', '/seat');
  expect(env.ELANOUS_STATE_DIR).toBe('/scene');
  expect(env.ELANOUS_STATE_DIR_SOURCE).toBe('explicit');
  expect(env.ELANOUS_SEAT_STATE).toBe('/seat');
});

test('scene step preserves the supplied executable search path', () => {
  const env = sceneStepEnv({ PATH: '/scene/bin', ELANOUS_STATE_DIR_SOURCE: 'derived' }, '/scene/state', '/scene/seat');
  expect(env.PATH).toBe('/scene/bin');
  expect(env.ELANOUS_STATE_DIR).toBe('/scene/state');
  expect(env.ELANOUS_STATE_DIR_SOURCE).toBe('explicit');
});

test('scene step assigns explicit provenance without mutating an empty parent environment', () => {
  const parent: NodeJS.ProcessEnv = {};
  const env = sceneStepEnv(parent, '/isolated/state', '/isolated/seat');
  expect(env.ELANOUS_STATE_DIR).toBe('/isolated/state');
  expect(env.ELANOUS_STATE_DIR_SOURCE).toBe('explicit');
  expect(env.ELANOUS_SEAT_STATE).toBe('/isolated/seat');
  expect(parent).toEqual({});
});

test('scene step falls back to process PATH and replaces inherited seat state', () => {
  const env = sceneStepEnv({ ELANOUS_SEAT_STATE: '/old-seat' }, '/next/state', '/next/seat');
  expect(env.PATH).toBe(process.env.PATH ?? '');
  expect(env.ELANOUS_STATE_DIR).toBe('/next/state');
  expect(env.ELANOUS_STATE_DIR_SOURCE).toBe('explicit');
  expect(env.ELANOUS_SEAT_STATE).toBe('/next/seat');
});

test('scene step accepts an absent parent environment', () => {
  const env = sceneStepEnv(undefined, '/absent/state', '/absent/seat');
  expect(env.PATH).toBe(process.env.PATH ?? '');
  expect(env.ELANOUS_STATE_DIR).toBe('/absent/state');
  expect(env.ELANOUS_STATE_DIR_SOURCE).toBe('explicit');
  expect(env.ELANOUS_SEAT_STATE).toBe('/absent/seat');
});

test('successive urgent installs run both preserved paths through the registered scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'same-leverage-repair-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'same-leverage-repair', worldId: 'supervisors', only: 'SAME-LEVERAGE-NEXT-INSTALL', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
