import { deepEqual, equal, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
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
      // A separate garden keeps the original disk checks' inputs untouched. Use real linked
      // worktrees and a local origin so the pass itself decides what is saved.
      const garden = join(base, 'garden'); const gardenHome = join(base, 'garden-home');
      const repo = join(base, 'repo'); const origin = join(base, 'origin.git');
      mkdirSync(repo, { recursive: true });
      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
      git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.name', 'Scene'); git(repo, 'config', 'user.email', 'scene@example.test');
      writeFileSync(join(repo, 'file'), 'saved\n'); git(repo, 'add', 'file'); git(repo, 'commit', '-qm', 'saved');
      git(repo, 'clone', '-q', '--bare', repo, origin); git(repo, 'remote', 'add', 'origin', origin);
      const trees = join(garden, 'HAND', 'worktrees'); mkdirSync(trees, { recursive: true });
      const tree = (name: string) => { const path = join(trees, name); git(repo, 'worktree', 'add', '-q', '-b', `scene-${name}`, path); return path; };
      const clean = tree('old-clean'); const never = tree(policy.neverRemove[0]!);
      const recent = tree('recent'); const busy = tree('busy'); const unsaved = tree('unsaved'); const middle = tree('middle');
      writeFileSync(join(unsaved, 'file'), 'only here\n'); git(unsaved, 'add', 'file'); git(unsaved, 'commit', '-qm', 'unsaved');
      const age = (path: string, date: Date) => {
        for (const name of readdirSync(path)) { const child = join(path, name); if (statSync(child).isDirectory()) age(child, date); else utimesSync(child, date, date); }
        utimesSync(path, date, date);
      };
      const ancient = new Date(now.getTime() - (policy.maxAgeDays * 24 + 48) * 3600000);
      for (const path of [clean, never, busy, unsaved]) age(path, ancient);
      age(recent, now);
      age(middle, new Date(now.getTime() - ((policy.maxAgeDays * 24 + policy.pressure.maxAgeHours) / 2) * 3600000));
      const gardenFleet = join(gardenHome, policy.pressure.fleetBatchRoot.slice(2));
      const protectedBatch = join(gardenFleet, 'fc-incomplete'); mkdirSync(protectedBatch, { recursive: true });
      writeFileSync(join(protectedBatch, 'goals.json'), '{}'); age(protectedBatch, ancient);
      const gardenCaches = policy.pressure.caches.map(entry => join(gardenHome, entry.slice(2)));
      for (const cache of gardenCaches) mkdirSync(cache, { recursive: true });
      const gardenDeps = { ...deps, busyPaths: () => [busy], device: (path: string) => path === garden ? 1 : 2 };
      const gardenRun = () => runHandWtAge({ root: garden, homeDir: gardenHome, stateRoot: join(base, 'garden-state'), policy, apply: false, fleetBelowMb: 60000 }, gardenDeps);
      sameDisk = false; low = 50000;
      const gardenNormal = gardenRun();
      equal(gardenNormal.mode, 'normal');
      equal(gardenNormal.kept['never-remove'], 1, `normal never-remove: expected 1, observed ${gardenNormal.kept['never-remove'] ?? 0}`);
      deepEqual(gardenNormal.removed, [clean]); deepEqual(gardenNormal.caches, []);
      deepEqual(gardenNormal.kept, { busy: 1, 'never-remove': 1, recent: 2, 'commits-only-here': 1, 'fleet-layout-unknown': 1 });
      deepEqual(gardenNormal.onlyHere, [unsaved]);
      low = 15000;
      const gardenPressure = gardenRun();
      equal(gardenPressure.mode, 'pressure'); deepEqual(gardenPressure.removed, [middle, clean].sort());
      deepEqual(gardenPressure.caches, gardenCaches);
      deepEqual(gardenPressure.kept, { busy: 1, 'never-remove': 1, recent: 1, 'commits-only-here': 1, 'fleet-layout-unknown': 1 });
      deepEqual(gardenPressure.onlyHere, [unsaved]);
      ctx.recorder.event('cleaner.full-disk', { mode: receipt.mode, held: row.status, unread: true });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'Cleaner disk contract failed', diff: e instanceof Error ? e.stack ?? e.message : String(e) }; }
  },
}];
