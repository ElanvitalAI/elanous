import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  absorbSearchWatchesIntoGuardian,
  loadRemoteSchedInventoryPolicy,
  parseRemoteCrontab,
  parseRemoteLaunchd,
  parseRemoteSystemd,
  patrolRemoteHostSchedules,
  type RemoteHostProbePayload,
} from './remote-host-sched-inventory.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmpDir = () => { const d = mkdtempSync(join(tmpdir(), 'remote-sched-inv-')); dirs.push(d); return d; };

describe('REMOTE-HOST-SCHED-INVENTORY unit contracts', () => {
  test('parsers handle crontab, launchctl list, and systemctl list-timers cleanly', () => {
    const cron = parseRemoteCrontab([
      '# comment',
      'CRON_TZ=Asia/Seoul',
      'PATH=/usr/bin:/bin',
      '*/2 * * * * eln loop trigger tick --if-stale 100 # elanous-loop=graph-trigger-tick',
      '@hourly /usr/local/bin/remote-hq-search-watch.sh # remote-hq-search-watch',
    ].join('\n'));
    expect(cron).toHaveLength(2);
    expect(cron[0]!.schedule).toBe('Asia/Seoul */2 * * * *');
    expect(cron[1]!.label).toBe('remote-hq-search-watch');

    const launchd = parseRemoteLaunchd([
      'PID\tStatus\tLabel',
      '123\t0\tcom.apple.Finder',
      '456\t0\tcom.elanous.nexus',
      '789\t0\tcom.elanous.remote-hq-search-watch',
    ].join('\n'));
    expect(launchd.map((e) => [e.label, e.active])).toEqual([
      ['com.elanous.nexus', true],
      ['com.elanous.remote-hq-search-watch', true],
    ]);

    const systemd = parseRemoteSystemd([
      'NEXT LEFT LAST PASSED UNIT ACTIVATES',
      'Tue 12:00 5m ago Tue 11:55 10m ago elanous-nexus.timer elanous-nexus.service',
      'n/a n/a n/a n/a res-hq-search-watch.service loaded active running',
      '2 timers listed.',
    ].join('\n'));
    expect(systemd.map((e) => [e.label, e.active])).toEqual([
      ['elanous-nexus.timer', true],
      ['res-hq-search-watch.service', true],
    ]);
  });

  test('patrolRemoteHostSchedules writes Markdown inventory table and gates search-watch unload behind OP approval', async () => {
    const dir = tmpDir();
    const outMd = join(dir, 'REMOTE-SCHED-INVENTORY.md');
    const unloaded = new Set<string>();

    const probeHost = (host: string): RemoteHostProbePayload => {
      if (host === 'node-a') {
        const launchdLines = [
          'PID\tStatus\tLabel',
          '100\t0\tcom.elanous.nexus',
          ...(unloaded.has('node-a:com.elanous.remote-hq-search-watch') ? [] : ['101\t0\tcom.elanous.remote-hq-search-watch']),
        ];
        return {
          reachable: true,
          os: 'darwin',
          crontab: '*/2 * * * * eln loop trigger tick --if-stale 100',
          launchd: launchdLines.join('\n'),
        };
      }
      if (host === 'node-b') {
        const launchdLines = [
          'PID\tStatus\tLabel',
          '200\t0\tcom.elanous.nexus',
          ...(unloaded.has('node-b:com.elanous.res-hq-search-watch') ? [] : ['201\t0\tcom.elanous.res-hq-search-watch']),
        ];
        return {
          reachable: true,
          os: 'darwin',
          launchd: launchdLines.join('\n'),
        };
      }
      return { reachable: false, os: 'linux', error: 'connection timed out' };
    };

    const policy = loadRemoteSchedInventoryPolicy();
    const report = await patrolRemoteHostSchedules(['node-a', 'node-b', 'node-off'], {
      policy,
      probeHost,
      now: () => new Date(Date.UTC(2026, 11, 1, 6, 0, 0)),
      outputMarkdownPath: outMd,
    });

    expect(report.hostCount).toBe(3);
    expect(report.reachableCount).toBe(2);
    expect(report.absorbTargetCount).toBe(2);
    expect(existsSync(outMd)).toBe(true);
    const md = readFileSync(outMd, 'utf8');
    expect(md).toContain('| node-a | darwin | yes |');
    expect(md).toContain('remote-hq-search-watch');
    expect(md).toContain('res-hq-search-watch');

    // Without OP approval: fail-closed (awaiting-op-approval, 0 unloads)
    const blocked = await absorbSearchWatchesIntoGuardian(report, { policy, probeHost });
    expect(blocked.status).toBe('awaiting-op-approval');
    expect(blocked.unloadReceipts).toEqual([]);
    expect(unloaded.size).toBe(0);

    // With OP approval: unloads both with rc=0 receipts, absorbs into loop:guardian, verifies removed
    const absorbed = await absorbSearchWatchesIntoGuardian(
      report,
      {
        policy,
        probeHost,
        unloadUnit: (host, entry) => {
          unloaded.add(`${host}:${entry.label}`);
          return { rc: 0, detail: 'bootout ok' };
        },
        now: () => new Date(Date.UTC(2026, 11, 1, 6, 5, 0)),
      },
      { approvedBy: 'OP', decisionRef: 'decision:OP-1201-SW', approvedAt: new Date(Date.UTC(2026, 11, 1, 6, 4, 0)).toISOString() },
    );

    expect(absorbed.status).toBe('absorbed');
    expect(absorbed.verifiedRemoved).toBe(true);
    expect(absorbed.unloadReceipts).toHaveLength(2);
    expect(absorbed.unloadReceipts.every((r) => r.rc === 0 && r.ok && r.absorbedBy === 'loop:guardian')).toBe(true);
    expect(absorbed.absorbedWatches).toHaveLength(2);
  });
});
