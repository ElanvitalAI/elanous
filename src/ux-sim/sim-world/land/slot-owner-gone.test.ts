import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASE_NAMES, redOf, syntheticSlotCases } from './slot-owner-gone.js';
import { liveEntries } from '../../../kit/tsc-radius/index.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import type { SlotEntry } from '../../../kit/tsc-radius/slot-ledger.js';
for (const name of CASE_NAMES) test(`slot owner gone: ${name}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'slot-gone-'));
  try { expect(await redOf(name, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('synthetic slot lifecycle retains either process and reclaims both gone', () => {
  expect(syntheticSlotCases()).toEqual({ bothAlive: 1, launcherOnly: 1, compilerOnly: 1, bothGone: 0, unknown: 1 });
});

test('reclaiming a dead check does not remove an unrelated live slot', () => {
  const dead: SlotEntry = { id: 'dead', pid: 42, owner: 'dead', kind: 'gate-full', gb: 1, startedAt: 1, retainOnOwnerDeath: true };
  const live: SlotEntry = { ...dead, id: 'live', pid: 43, owner: 'live' };
  const entries = liveEntries([dead, live], 2, pid => pid === 43, loadTscRadiusPolicy().slots, undefined, () => false);
  expect(entries).toEqual([live]);
});

test('slot-owner scenarios remain clean when all cases run concurrently', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slot-gone-concurrent-'));
  try {
    expect(await Promise.all(CASE_NAMES.map(name => redOf(name, join(root, name))))).toEqual(CASE_NAMES.map(() => null));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
