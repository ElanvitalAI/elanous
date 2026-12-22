import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { idleOnlyIfUsable, simWorldScenarios } from './GOAL-IDLE-ONLY-IF-USABLE-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

const run = async (hosts: Parameters<typeof idleOnlyIfUsable>[1]) => {
  const root = mkdtempSync(join(tmpdir(), 'usable-'));
  try { return await idleOnlyIfUsable(root, hosts); } finally { rmSync(root, { recursive: true, force: true }); }
};

test('an idle host that cannot take the work does not hold a paid launch', async () => {
  const closed = await run({ 'fixed-closed': { open: false, idlePeriods: 0 } });
  expect(closed).toMatchObject({ idle: 1, usable: [], launched: closed.asked });
  const passedOver = await run({ 'fixed-idle': { open: true, idlePeriods: 1 } });
  expect(passedOver).toMatchObject({ idle: 1, usable: [], launched: passedOver.asked });
}, 30_000);

test('usable idle hosts are subtracted from the request, and only they are', async () => {
  const one = await run({ 'fixed-open': { open: true, idlePeriods: 0 }, 'fixed-closed': { open: false, idlePeriods: 0 } });
  expect(one).toMatchObject({ idle: 2, usable: ['fixed-open'], launched: one.asked - 1 });
  const four = await run(Object.fromEntries(['a', 'b', 'c', 'd'].map(n => [`fixed-${n}`, { open: true, idlePeriods: 0 }])));
  expect(four).toMatchObject({ launched: 0, outcome: { outcome: 'none', why: '4 idle paid host(s) cover the request' } });
}, 30_000);

test('registered scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'usable-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
