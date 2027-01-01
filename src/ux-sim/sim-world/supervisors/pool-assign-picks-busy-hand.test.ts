import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride } from '../../../elanous-config-dir.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './pool-assign-picks-busy-hand.js';

test('POOL-ASSIGN-PICKS-BUSY-HAND retries only before committing assignment', async () => {
  const scenario = simWorldScenarios[0]!;
  expect(scenario.id).toBe('POOL-ASSIGN-PICKS-BUSY-HAND');
  const universeRoot = mkdtempSync(join(tmpdir(), 'pool-assign-sim-test-'));
  try {
    const ctx = { seed: 1, universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('POOL-ASSIGN-PICKS-BUSY-HAND seed 3', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'pool-assign-sim-s3-'));
  try {
    const ctx = { seed: 3, universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('POOL-ASSIGN-PICKS-BUSY-HAND restores state when C1 live check throws and passes on rerun', async () => {
  const scenario = simWorldScenarios[0]!;
  const universeRoot = mkdtempSync(join(tmpdir(), 'pool-assign-sim-e1-'));
  const beforeConfig = getElanousConfigDirOverride();
  const beforeState = process.env.ELANOUS_STATE_DIR;
  const beforeSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const beforeSeatState = process.env.ELANOUS_SEAT_STATE;
  const beforeFactTest = process.env.ELANOUS_FED_STATE_IN_TEST;
  try {
    const throwingCtx = {
      seed: 2,
      universeRoot,
      recorder: {
        event(name: string) {
          if (name === 'pool-assign-live') throw new Error('injected C1 live failure');
        },
      },
    } as unknown as SimWorldScenarioContext;
    await expect(scenario.run(throwingCtx)).rejects.toThrow('injected C1 live failure');
    expect(getElanousConfigDirOverride()).toBe(beforeConfig);
    expect(process.env.ELANOUS_STATE_DIR).toBe(beforeState);
    expect(process.env.ELANOUS_STATE_DIR_SOURCE).toBe(beforeSource);
    expect(process.env.ELANOUS_SEAT_STATE).toBe(beforeSeatState);
    expect(process.env.ELANOUS_FED_STATE_IN_TEST).toBe(beforeFactTest);
    expect(existsSync(join(universeRoot, 'live-s2'))).toBe(false);

    const okCtx = { seed: 2, universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(okCtx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
