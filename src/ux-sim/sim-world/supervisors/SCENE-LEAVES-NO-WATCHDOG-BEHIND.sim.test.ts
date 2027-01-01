import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { simWorldScenarios } from './SCENE-LEAVES-NO-WATCHDOG-BEHIND.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2]) {
  test(`SCENE-LEAVES-NO-WATCHDOG-BEHIND passes with seed ${seed}`, async () => {
    const events: unknown[] = [];
    const ctx = {
      seed,
      recorder: { event(_name: string, value: unknown) { events.push(value); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  }, 30_000);
}

test('child state root stamps explicit provenance when the parent has no source', async () => {
  const previous = process.env.ELANOUS_STATE_DIR_SOURCE;
  delete process.env.ELANOUS_STATE_DIR_SOURCE;
  try {
    const ctx = {
      seed: 6,
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = previous;
  }
}, 30_000);

test('child state root overrides a conflicting parent provenance', async () => {
  const previous = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
  try {
    const ctx = {
      seed: 3,
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = previous;
  }
}, 30_000);

test('child state root overrides an unknown parent provenance', async () => {
  const previous = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'unknown';
  try {
    const ctx = {
      seed: 5,
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = previous;
  }
}, 30_000);

test('child state root stamps explicit provenance when the parent root differs', async () => {
  const previousDir = process.env.ELANOUS_STATE_DIR;
  const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = join(tmpdir(), `foreign-parent-${process.pid}`);
  process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
  try {
    const ctx = {
      seed: 4,
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    if (previousDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousDir;
    if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
  }
}, 30_000);

test('child provenance does not reuse an explicit tag from a different parent root', () => {
  const child = join(tmpdir(), `child-provenance-${process.pid}`);
  const parent = join(tmpdir(), `parent-provenance-${process.pid}`);
  expect(stateDirSourceForChild(child, { ELANOUS_STATE_DIR: parent, ELANOUS_STATE_DIR_SOURCE: 'explicit' })).toBe('explicit');
});
