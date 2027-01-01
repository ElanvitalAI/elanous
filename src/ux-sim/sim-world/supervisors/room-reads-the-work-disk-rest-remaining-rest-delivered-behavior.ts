// ROOM-READS-THE-WORK-DISK-REST-REMAINING-REST-DELIVERED-BEHAVIOR — Remaining delivered work-disk reading behavior
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DISK_FREE_KB, localDiskFreeMb } from '../../../kit/resource-facts/capacity.js';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import { simWorldScenarios as existingWorkDiskScenes } from './room-reads-the-work-disk.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ROOM-READS-THE-WORK-DISK-REST-REMAINING-REST-DELIVERED-BEHAVIOR',
    title: 'Remaining delivered work-disk reading behavior',
    async run(ctx) {
      // 1. DISK_FREE_KB shell probe: fallback to $HOME when absent, prefer $HOME/fleet-work when present,
      //    and preserve empty/unknown on broken symlink or failing df (even if df prints a row).
      const probeHome = join(ctx.universeRoot, 'probe-home');
      const bin = join(ctx.universeRoot, 'probe-bin');
      mkdirSync(probeHome, { recursive: true });
      mkdirSync(bin, { recursive: true });
      const dfPath = join(bin, 'df');
      writeFileSync(
        dfPath,
        `#!/bin/sh\n[ -e "$2" ] || exit 1\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n'\ncase "$2" in\n  "$HOME") echo 'home 209715200 157286400 52428800 75% /';;\n  "$HOME/fleet-work") echo 'work 419430400 227540992 191889408 55% /work';;\n  *) exit 1;;\nesac\n`,
        { mode: 0o755 },
      );
      const runProbe = () =>
        spawnSync('sh', ['-c', DISK_FREE_KB], {
          env: { ...process.env, HOME: probeHome, PATH: `${bin}:/usr/bin:/bin` },
          encoding: 'utf8',
        }).stdout.trim();

      const absentOut = runProbe();
      if (absentOut !== '52428800') {
        return simWorldFailure(`DISK_FREE_KB absent fallback expected 52428800, got ${JSON.stringify(absentOut)}`, absentOut);
      }

      const workDir = join(probeHome, 'fleet-work');
      mkdirSync(workDir, { recursive: true });
      const presentOut = runProbe();
      if (presentOut !== '191889408') {
        return simWorldFailure(`DISK_FREE_KB work disk expected 191889408, got ${JSON.stringify(presentOut)}`, presentOut);
      }

      rmSync(workDir, { recursive: true, force: true });
      symlinkSync(join(ctx.universeRoot, 'missing-work-target'), workDir);
      const brokenOut = runProbe();
      if (brokenOut !== '') {
        return simWorldFailure(`DISK_FREE_KB broken symlink must be empty, got ${JSON.stringify(brokenOut)}`, brokenOut);
      }

      writeFileSync(
        dfPath,
        `#!/bin/sh\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nwork 200 17 183 8%% /work\\n'\nexit 1\n`,
        { mode: 0o755 },
      );
      const failedOut = runProbe();
      if (failedOut !== '') {
        return simWorldFailure(`DISK_FREE_KB failing df must be empty even after printing a row, got ${JSON.stringify(failedOut)}`, failedOut);
      }

      // 2. localDiskFreeMb: fallback when absent, null on broken symlink, null on negative/NaN readings.
      const localHome = join(ctx.universeRoot, 'local-home');
      mkdirSync(localHome, { recursive: true });
      const localAbsent = localDiskFreeMb(localHome, (p) => (p === localHome ? 52224 : 187392));
      if (localAbsent !== 52224) {
        return simWorldFailure(`localDiskFreeMb absent fallback expected 52224, got ${String(localAbsent)}`, String(localAbsent));
      }
      if (localDiskFreeMb(localHome, () => -1) !== null || localDiskFreeMb(localHome, () => Number.NaN) !== null) {
        return simWorldFailure('localDiskFreeMb must reject negative or NaN readings as null', 'invalid-reading');
      }
      symlinkSync(join(ctx.universeRoot, 'missing-local-target'), join(localHome, 'fleet-work'));
      if (localDiskFreeMb(localHome, (p) => { if (p === localHome) return 52224; throw new Error('unreadable'); }) !== null) {
        return simWorldFailure('localDiskFreeMb broken symlink must return null instead of falling back to home', 'broken-symlink');
      }

      // 3. runHandWtAge: independent rootMode vs fleetMode & negative freeMb rejection.
      const reapHome = join(ctx.universeRoot, 'reap-home');
      const hands = join(reapHome, 'hands');
      const fleetWork = join(reapHome, 'fleet-work');
      const batch = join(fleetWork, 'fc-split-pressure');
      const stateRoot = join(reapHome, 'state');
      mkdirSync(hands, { recursive: true });
      mkdirSync(batch, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      writeFileSync(join(batch, 'goals.json'), '{"goals":[]}');
      writeFileSync(join(batch, 'batch.rc'), '0\n');
      const nowMs = Date.parse('2026-12-30T00:00:00.000Z');
      const sixHoursAgo = new Date(nowMs - 6 * 3600_000);
      utimesSync(batch, sixHoursAgo, sixHoursAgo);
      utimesSync(join(batch, 'goals.json'), sixHoursAgo, sixHoursAgo);
      utimesSync(join(batch, 'batch.rc'), sixHoursAgo, sixHoursAgo);

      const basePolicy = loadHandWtAgePolicy();
      const policy = {
        ...basePolicy,
        maxAgeDays: 2,
        missionIdleHours: 24,
        pressure: {
          ...basePolicy.pressure,
          freeMbBelow: 65536,
          fleetBatchRoot: '~/fleet-work',
          fleetBatchMaxAgeHours: 2,
          handMaxAgeHours: 2,
          caches: [],
        },
      };

      // Negative freeMb on fleet-work must be rejected as unknown (null), never treated as pressure.
      const negReceipt = runHandWtAge(
        { root: hands, homeDir: reapHome, stateRoot, apply: true, policy },
        {
          ...liveHandWtAgeDeps,
          now: () => new Date(nowMs),
          busyPaths: () => [],
          device: (p) => (p.startsWith(fleetWork) ? 2 : 1),
          freeMb: (p) => (p.startsWith(fleetWork) ? -5 : 187392),
          removeDir: (p) => { rmSync(p, { recursive: true, force: true }); return true; },
        },
      );
      if (!existsSync(batch) || negReceipt.removed.length !== 0) {
        return simWorldFailure('negative freeMb on fleet-work must be treated as unknown, not pressure', JSON.stringify(negReceipt.removed));
      }

      // fleet-work under pressure (52224) while hands has room (187392):
      // rootMode stays normal (24h cutoff), while fleetMode switches to pressure (2h cutoff) and reaps fc-split-pressure.
      const splitReceipt = runHandWtAge(
        { root: hands, homeDir: reapHome, stateRoot, apply: true, policy },
        {
          ...liveHandWtAgeDeps,
          now: () => new Date(nowMs),
          busyPaths: () => [],
          device: (p) => (p.startsWith(fleetWork) ? 2 : 1),
          freeMb: (p) => (p.startsWith(fleetWork) ? 52224 : 187392),
          removeDir: (p) => { rmSync(p, { recursive: true, force: true }); return true; },
        },
      );
      const expectedNormalCutoff = new Date(nowMs - 48 * 3600_000).toISOString();
      if (splitReceipt.cutoff !== expectedNormalCutoff) {
        return simWorldFailure(`rootMode cutoff expected ${expectedNormalCutoff}, got ${splitReceipt.cutoff}`, splitReceipt.cutoff);
      }
      if (existsSync(batch) || !splitReceipt.removed.includes(batch)) {
        return simWorldFailure('fleet-work under pressure must reap old fc-* batch even when root has room', JSON.stringify(splitReceipt.removed));
      }

      // 4. Pin already-delivered ROOM-READS-THE-WORK-DISK behavior.
      const existingResult = await existingWorkDiskScenes[0]!.run(ctx);
      if (!existingResult.ok) {
        return existingResult;
      }

      ctx.recorder.event('remaining-delivered-work-disk-verified', {
        absentOut,
        presentOut,
        localAbsent,
        splitCutoff: splitReceipt.cutoff,
        reapedBatch: batch,
      });
      return { ok: true };
    },
  },
];
