import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withHandActionLease } from './hand-action-lease.js';

test('hand lease excludes concurrent actions, isolates seats, and expires after completion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-lease-'));
  const now = new Date('2026-12-03T06:00:00.000Z');
  let release!: () => void;
  let started!: () => void;
  const inAction = new Promise<void>(r => { started = r; });
  const barrier = new Promise<void>(r => { release = r; });
  try {
    const first = withHandActionLease(root, 'hand-24', now, async () => { started(); await barrier; return 'assigned'; });
    await inAction;
    expect(await withHandActionLease(root, 'HAND-24', now, async () => 'restart')).toEqual({ acquired: false, reason: 'HAND-24: hand action lease is held' });
    expect(await withHandActionLease(root, 'HAND-25', now, async () => 'restart')).toEqual({ acquired: true, value: 'restart' });
    release();
    expect(await first).toEqual({ acquired: true, value: 'assigned' });
    expect(await withHandActionLease(root, 'HAND-24', new Date('2026-12-03T06:00:30.000Z'), async () => 'restart')).toEqual({ acquired: false, reason: 'HAND-24: hand action lease is held' });
    expect(await withHandActionLease(root, 'HAND-24', new Date('2026-12-03T06:01:01.000Z'), async () => 'restart')).toEqual({ acquired: true, value: 'restart' });
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});

test('uncertain partial failures retain the reservation; storage failure refuses action', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-lease-'));
  const now = new Date('2026-12-03T06:00:00.000Z');
  try {
    await expect(withHandActionLease(root, 'HAND-24', now, async () => { throw new Error('partial write'); })).rejects.toThrow('partial write');
    expect(await withHandActionLease(root, 'HAND-24', now, async () => 'restart')).toEqual({ acquired: false, reason: 'HAND-24: hand action lease is held' });
    const file = join(root, 'not-a-directory'); writeFileSync(file, 'x');
    let ran = false;
    const result = await withHandActionLease(file, 'HAND-24', now, async () => { ran = true; });
    expect(result.acquired).toBe(false);
    expect(ran).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
