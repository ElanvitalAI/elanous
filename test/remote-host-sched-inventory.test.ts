import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  absorbSearchWatchesIntoGuardian,
  loadRemoteSchedInventoryPolicy,
  patrolRemoteHostSchedules,
  type RemoteHostProbePayload,
} from '../src/loops/remote-host-sched-inventory.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmpDir = () => { const d = mkdtempSync(join(tmpdir(), 'remote-sched-e2e-')); dirs.push(d); return d; };

describe('REMOTE-HOST-SCHED-INVENTORY fleet verification (msb1 + minim5 search-watch absorption)', () => {
  test('generates per-host inventory table and emits 2 rc=0 unload receipts for msb1 remote-hq-search-watch and minim5 res-hq-search-watch under OP approval', async () => {
    const dir = tmpDir();
    const outMd = join(dir, 'REMOTE-SCHED-INVENTORY.md');
    const unloaded = new Set<string>();
    const policy = loadRemoteSchedInventoryPolicy();
    const now = () => new Date(Date.UTC(2026, 11, 1, 6, 30, 0));

    const probeHost = (host: string): RemoteHostProbePayload => {
      if (host === 'msb1') {
        return {
          reachable: true,
          os: 'darwin',
          crontab: '*/2 * * * * eln loop trigger tick --if-stale 100',
          launchd: [
            'PID\tStatus\tLabel',
            '410\t0\tcom.elanous.nexus',
            ...(unloaded.has('msb1:com.elanous.remote-hq-search-watch') ? [] : ['411\t0\tcom.elanous.remote-hq-search-watch']),
          ].join('\n'),
        };
      }
      if (host === 'minim5') {
        return {
          reachable: true,
          os: 'darwin',
          crontab: '*/2 * * * * eln loop trigger tick --if-stale 100',
          launchd: [
            'PID\tStatus\tLabel',
            '510\t0\tcom.elanous.nexus',
            ...(unloaded.has('minim5:com.elanous.res-hq-search-watch') ? [] : ['511\t0\tcom.elanous.res-hq-search-watch']),
          ].join('\n'),
        };
      }
      return {
        reachable: true,
        os: 'linux',
        systemd: 'Tue 12:00 1m Tue 11:55 5m elanous-nexus.timer elanous-nexus.service',
      };
    };

    const inventory = await patrolRemoteHostSchedules(['msb1', 'minim5', 'aws1', 'gcp1'], {
      policy,
      probeHost,
      now,
      outputMarkdownPath: outMd,
    });

    expect(inventory.hostCount).toBe(4);
    expect(inventory.absorbTargetCount).toBe(2);
    expect(existsSync(outMd)).toBe(true);
    const md = readFileSync(outMd, 'utf8');
    expect(md).toContain('| msb1 |');
    expect(md).toContain('| minim5 |');
    expect(md).toContain('remote-hq-search-watch');
    expect(md).toContain('res-hq-search-watch');

    const absorbed = await absorbSearchWatchesIntoGuardian(
      inventory,
      {
        policy,
        probeHost,
        now,
        unloadUnit: (host, entry) => {
          unloaded.add(`${host}:${entry.label}`);
          return { rc: 0, detail: 'bootout-ok' };
        },
      },
      { approvedBy: 'OP', decisionRef: 'decision:OP-1201-REMOTE-SW', approvedAt: now().toISOString() },
    );

    expect(absorbed.status).toBe('absorbed');
    expect(absorbed.verifiedRemoved).toBe(true);
    expect(absorbed.unloadReceipts).toHaveLength(2);
    expect(absorbed.unloadReceipts.map((r) => [r.host, r.label, r.rc, r.absorbedBy])).toEqual([
      ['msb1', 'com.elanous.remote-hq-search-watch', 0, 'loop:guardian'],
      ['minim5', 'com.elanous.res-hq-search-watch', 0, 'loop:guardian'],
    ]);
  });
});
