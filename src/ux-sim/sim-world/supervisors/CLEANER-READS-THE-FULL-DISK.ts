import { deepEqual, equal, ok } from 'node:assert/strict';
import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerAndStart, handDiskRow, liveHandWtAgeDeps, loadHandWtAgePolicy, readHandWtAgeReceipt, runHandWtAge, writeHandWtAgeReceipt } from '../../../kit/reap/hand-wt-age.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLEANER-READS-THE-FULL-DISK', title: 'Cleaner and guardian see every disk',
  async run(ctx) {
    try {
      const base = join(ctx.universeRoot, 'cleaner');
      const root = join(base, 'hands'); const home = join(base, 'home');
      const policy = loadHandWtAgePolicy();
      const fleet = join(home, policy.pressure.fleetBatchRoot.slice(2));
      mkdirSync(root, { recursive: true }); mkdirSync(fleet, { recursive: true });
      const now = new Date('2026-12-25T00:00:00Z');
      let low: number | null = 15000; let sameDisk = false; let after = false;
      const deps = { ...liveHandWtAgeDeps, now: () => now, busyPaths: () => [],
        device: (path: string) => path === root && !sameDisk ? 1 : 2,
        freeMb: (path: string) => path === root && !sameDisk ? (after ? 202000 : 200000) : low === null ? null : low + (after ? 1000 : 0),
      };
      const run = (hand = root, apply = false) => runHandWtAge({ root: hand, homeDir: home, stateRoot: base, policy, apply }, deps);
      const receipt = run();
      equal(receipt.mode, 'pressure'); equal(receipt.freeMbBefore, 15000);
      const receiptFile = join(base, 'receipt.json'); writeHandWtAgeReceipt(receiptFile, { ...receipt, apply: true });
      writeFileSync(join(base, 'old-receipt.json'), JSON.stringify({ ...receipt, disks: undefined }));
      equal(readHandWtAgeReceipt(join(base, 'old-receipt.json'))?.freeMbBefore, 15000);
      const answer = answerAndStart({ root, homeDir: home, receiptFile, argv: [], policy, deps, start: () => false });
      equal(answer.freeMbNow, 15000);
      const row = handDiskRow('synthetic', answer, null, policy, now.toISOString());
      equal(row.status, 'held'); equal(row.hold?.freeMb, 15000);
      // Simulate the change in free space while the actual pass runs, without deleting anything.
      let count = 0;
      const changing = { ...deps, freeMb: (path: string) => { if (++count > 3) after = true; return deps.freeMb(path); } };
      const both = runHandWtAge({ root, homeDir: home, stateRoot: base, policy, apply: true }, changing);
      equal(both.freedBytes, 3000 * 1024 * 1024);
      after = false; count = 0; sameDisk = true; low = 50000;
      const single = runHandWtAge({ root, homeDir: home, stateRoot: base, policy, apply: true }, changing);
      equal(single.mode, 'normal'); equal(single.freedBytes, 1000 * 1024 * 1024);
      after = false;
      const missing = run(join(base, 'missing')); equal(missing.freeMbBefore, 50000);
      // Neither the hand root nor its parent exists, and only the disk of the nearest folder above them is full.
      const above = runHandWtAge({ root: join(base, 'gone', 'hands'), homeDir: home, stateRoot: base, policy, apply: false }, { ...deps,
        device: (path: string) => { const { dev } = statSync(path); return path === base ? dev + 1 : dev; }, freeMb: (path: string) => path === base ? 9000 : 50000 });
      equal(above.freeMbBefore, 9000); equal(above.mode, 'pressure');
      sameDisk = false; low = null;
      const unread = run(); equal(unread.freeMbBefore, 200000);
      deepEqual(unread.disks?.find(d => d.path === fleet), { path: fleet, freeMb: null });
      const unknown = runHandWtAge({ root, homeDir: home, stateRoot: base, policy, apply: false }, { ...deps, freeMb: () => null });
      equal(unknown.freeMbBefore, null); equal(unknown.mode, 'normal');
      // A finished batch is selected by the existing fleetBelowMb path in normal mode.
      const batch = join(fleet, 'fc-done'); mkdirSync(batch);
      const old = new Date(now.getTime() - (policy.missionIdleHours + 1) * 3600000);
      for (const name of ['goals.json', 'batch.rc']) { const file = join(batch, name); writeFileSync(file, '{}'); utimesSync(file, old, old); }
      utimesSync(batch, old, old);
      low = 50000;
      const normalTwo = runHandWtAge({ root, homeDir: home, stateRoot: base, policy, apply: false, fleetBelowMb: 60000 }, deps);
      sameDisk = true;
      const normalOne = runHandWtAge({ root, homeDir: home, stateRoot: base, policy, apply: false, fleetBelowMb: 60000 }, deps);
      deepEqual(normalTwo.removed, normalOne.removed); deepEqual(normalTwo.caches, normalOne.caches);
      deepEqual(normalTwo.removed, [batch]);
      ok(normalTwo.mode === 'normal' && normalOne.mode === 'normal');
      ctx.recorder.event('cleaner.full-disk', { mode: receipt.mode, held: row.status, unread: true });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'Cleaner disk contract failed', diff: e instanceof Error ? e.stack ?? e.message : String(e) }; }
  },
}];
