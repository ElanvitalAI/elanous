// MACROPHAGE-HYGIENE-MERGE (0.4.8 P2) — tests YAML policy loading, legacy cron/launchd
// retirement receipts (rc=0), maintenance-window gating, emergency tmp-gc, dirty worktree protection,
// and isolated test-universe disk/worktree cleanup receipts.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFilesystemHygieneActuators,
  isInMaintenanceWindow,
  loadMacrophageHygienePolicy,
  retireAbsorbedLegacyTriggers,
  runMacrophageHygienePass,
} from './hygiene.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('MACROPHAGE-HYGIENE-MERGE — unified YAML policy, trigger retirement & test-universe cleanup', () => {
  test('loads canonical graphs/policies/macrophage-hygiene.yaml absorbing all 4 legacy tracks', () => {
    const policy = loadMacrophageHygienePolicy();
    expect(policy.version).toBe(1);
    expect(policy.absorbedTriggers.map((t) => t.id)).toEqual([
      'tmp-gc',
      'wt-hygiene',
      'host-orphan-pty',
      'host-gc',
    ]);
    expect(policy.hostOrphanPty.delegateTo).toBe('kit:reap');
    expect(policy.wtHygiene.requireClean).toBe(true);
  });

  test('retireAbsorbedLegacyTriggers produces rc=0 retirement receipt for all 4 legacy cron/launchd entries', () => {
    const policy = loadMacrophageHygienePolicy();
    const retiredCron: string[] = [];
    const retiredLaunchd: string[] = [];

    const receipt = retireAbsorbedLegacyTriggers(
      {
        cronLines: [
          '0 * * * * /usr/local/bin/tmp-gc.sh --self',
          '30 3 * * * /usr/local/bin/wt-hygiene.sh',
          '0 4 * * * /usr/local/bin/host-gc.sh',
          '*/5 * * * * eln loop trigger tick',
        ],
        launchdLabels: [
          'com.elanous.host-orphan-pty-sweep',
          'com.elanous.nexus-daemon',
        ],
      },
      policy,
      {
        retireCronLine: (line) => {
          retiredCron.push(line);
          return 0;
        },
        bootoutLaunchd: (label) => {
          retiredLaunchd.push(label);
          return 0;
        },
      },
    );

    expect(receipt.ok).toBe(true);
    expect(receipt.remainingActive).toBe(0);
    expect(receipt.retired.map((r) => `${r.triggerId}:${r.kind}:rc=${r.rc}`)).toEqual([
      'tmp-gc:cron:rc=0',
      'wt-hygiene:cron:rc=0',
      'host-gc:cron:rc=0',
      'host-orphan-pty:launchd:rc=0',
    ]);
    expect(retiredCron.length).toBe(3); // 출처: absorbed cron tracks tmp-gc, wt-hygiene, host-gc
    expect(retiredLaunchd).toEqual(['com.elanous.host-orphan-pty-sweep']);
  });

  test('maintenance window cleanup removes stale tmp/cache/clean-worktrees, spares dirty worktrees, and reaps orphan PTYs', () => {
    const policy = loadMacrophageHygienePolicy();
    const root = mkdtempSync(join(tmpdir(), 'macrophage-hygiene-u-'));
    temps.push(root);

    const staleTmp = join(root, 'tmp-stale');
    const freshTmp = join(root, 'tmp-fresh');
    const staleCleanWt = join(root, 'wt-clean-old');
    const staleDirtyWt = join(root, 'wt-dirty-old');
    const staleCache = join(root, 'cache-old');
    for (const dir of [staleTmp, freshTmp, staleCleanWt, staleDirtyWt, staleCache]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'file.txt'), 'sample', 'utf8');
    }

    const reaped: number[] = [];
    const actuators = createFilesystemHygieneActuators((cand) => {
      reaped.push(cand.pid);
      return true;
    });

    const inWindowNow = new Date(Date.UTC(2026, 11, 1, policy.maintenanceWindow.startHourUtc + 1, 0));
    expect(isInMaintenanceWindow(inWindowNow, policy)).toBe(true);

    const receipt = runMacrophageHygienePass(
      {
        now: inWindowNow,
        diskUsedPct: policy.tmpGc.maxDiskUsedPct - 10,
        tmpEntries: [
          { path: staleTmp, ageHours: policy.tmpGc.staleAgeHours + 4, bytes: 2048 },
          { path: freshTmp, ageHours: 1, bytes: 512 },
        ],
        worktrees: [
          { path: staleCleanWt, branch: 'feat/old-clean', clean: true, ageDays: policy.wtHygiene.staleDays + 2, underAllowedRoot: true },
          { path: staleDirtyWt, branch: 'feat/old-dirty', clean: false, ageDays: policy.wtHygiene.staleDays + 5, underAllowedRoot: true },
        ],
        ptyCandidates: [
          { pid: 41001, ppid: 1, state: 'S', executable: 'zsh', ageHours: policy.hostOrphanPty.orphanShellMinAgeHours + 1, command: 'zsh -i' },
          { pid: 41002, ppid: 500, state: 'Z', executable: 'bun', ageHours: policy.hostOrphanPty.zombieMinAgeHours + 2, command: 'bun <defunct>' },
          { pid: 41003, ppid: 500, state: 'S', executable: 'zsh', ageHours: 1, command: 'zsh active' },
        ],
        hostGcEntries: [
          { path: staleCache, ageDays: policy.hostGc.staleCacheDays + 3, bytes: 4096 },
        ],
      },
      policy,
      actuators,
    );

    expect(receipt.inMaintenanceWindow).toBe(true);
    expect(receipt.tmpGcRemoved).toEqual([staleTmp]);
    expect(receipt.prunedWorktrees).toEqual([staleCleanWt]);
    expect(receipt.skippedDirtyWorktrees).toEqual([staleDirtyWt]);
    expect(receipt.reapedPids).toEqual([41002, 41001]);
    expect(receipt.hostGcRemoved).toEqual([staleCache]);
    expect(receipt.freedBytes).toBe(2048 + 4096);
    expect(receipt.deferredTracks).toEqual([]);

    expect(existsSync(staleTmp)).toBe(false);
    expect(existsSync(freshTmp)).toBe(true);
    expect(existsSync(staleCleanWt)).toBe(false);
    expect(existsSync(staleDirtyWt)).toBe(true);
    expect(existsSync(staleCache)).toBe(false);
  });

  test('outside maintenance window: defers wt-hygiene and host-gc, but triggers emergency tmp-gc on disk breach', () => {
    const policy = loadMacrophageHygienePolicy();
    const root = mkdtempSync(join(tmpdir(), 'macrophage-emerg-'));
    temps.push(root);

    const staleTmp = join(root, 'tmp-breach');
    const staleWt = join(root, 'wt-deferred');
    mkdirSync(staleTmp, { recursive: true });
    mkdirSync(staleWt, { recursive: true });

    const outOfWindowNow = new Date(Date.UTC(2026, 11, 1, policy.maintenanceWindow.endHourUtc + 6, 0));
    expect(isInMaintenanceWindow(outOfWindowNow, policy)).toBe(false);

    const receipt = runMacrophageHygienePass(
      {
        now: outOfWindowNow,
        diskUsedPct: policy.tmpGc.maxDiskUsedPct + 5,
        tmpEntries: [{ path: staleTmp, ageHours: policy.tmpGc.staleAgeHours + 2, bytes: 1024 }],
        worktrees: [{ path: staleWt, branch: 'feat/old', clean: true, ageDays: policy.wtHygiene.staleDays + 1, underAllowedRoot: true }],
        ptyCandidates: [],
        hostGcEntries: [],
      },
      policy,
      createFilesystemHygieneActuators(() => true),
    );

    expect(receipt.inMaintenanceWindow).toBe(false);
    expect(receipt.emergencyTmpGcTriggered).toBe(true);
    expect(receipt.tmpGcRemoved).toEqual([staleTmp]);
    expect(receipt.prunedWorktrees).toEqual([]);
    expect(receipt.deferredTracks).toEqual(['wt-hygiene', 'host-gc']);
    expect(existsSync(staleTmp)).toBe(false);
    expect(existsSync(staleWt)).toBe(true);
  });
});
