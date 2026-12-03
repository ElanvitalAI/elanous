// SIM-WORLD supervisors · REMOTE-HOST-SCHED-INVENTORY (0.4.6 P1) — patrols remote hand hosts
// (crontab · launchd · systemd), auto-generates per-host Markdown inventory once, enforces OP
// approval before unloading legacy search-watch units, absorbs both into loop:guardian, and
// captures rc=0 unload receipts + post-unload verification.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  absorbSearchWatchesIntoGuardian,
  loadRemoteSchedInventoryPolicy,
  patrolRemoteHostSchedules,
  type RemoteHostProbePayload,
} from '../../../loops/remote-host-sched-inventory.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const supRemoteHostSchedInventory: SimWorldScenario = {
  id: 'SUP-REMOTE-HOST-SCHED-INVENTORY',
  title: 'remote host crontab/launchd/systemd inventory patrol + auto Markdown table + OP-gated guardian absorption of 2 search-watch units with rc=0 receipts',
  async run(ctx) {
    const policy = loadRemoteSchedInventoryPolicy();
    const outMd = join(ctx.universeRoot, 'REMOTE-SCHED-INVENTORY.md');
    const unloaded = new Set<string>();
    const now = () => new Date(Date.UTC(2026, 11, 1, 6, 10, 0));

    const probeHost = (host: string): RemoteHostProbePayload => {
      if (host === 'hand-mac-a') {
        return {
          reachable: true,
          os: 'darwin',
          crontab: '*/2 * * * * eln loop trigger tick --if-stale 100',
          launchd: [
            'PID\tStatus\tLabel',
            '11\t0\tcom.apple.WindowServer',
            '12\t0\tcom.elanous.nexus',
            ...(unloaded.has('hand-mac-a:com.elanous.remote-hq-search-watch') ? [] : ['13\t0\tcom.elanous.remote-hq-search-watch']),
          ].join('\n'),
        };
      }
      if (host === 'hand-mac-b') {
        return {
          reachable: true,
          os: 'darwin',
          crontab: '0 3 * * * /opt/scripts/demo-live-smoke.sh',
          launchd: [
            'PID\tStatus\tLabel',
            '22\t0\tcom.elanous.nexus',
            ...(unloaded.has('hand-mac-b:com.elanous.res-hq-search-watch') ? [] : ['23\t0\tcom.elanous.res-hq-search-watch']),
          ].join('\n'),
        };
      }
      if (host === 'hand-linux-a') {
        return {
          reachable: true,
          os: 'linux',
          crontab: '*/5 * * * * eln hq heartbeat',
          systemd: 'Tue 12:00 1m Tue 11:55 5m elanous-nexus.timer elanous-nexus.service',
        };
      }
      return { reachable: false, os: 'linux', error: 'ssh-timeout' };
    };

    const report = await patrolRemoteHostSchedules(['hand-mac-a', 'hand-mac-b', 'hand-linux-a', 'hand-offline'], {
      policy,
      probeHost,
      now,
      outputMarkdownPath: outMd,
    });

    const mdExists = existsSync(outMd);
    const mdText = mdExists ? readFileSync(outMd, 'utf8') : '';

    // 1) Without OP approval -> strictly blocked (0 unloads)
    const unapproved = await absorbSearchWatchesIntoGuardian(report, { policy, probeHost, now });

    // 2) With OP approval -> absorbs both into loop:guardian and unloads with rc=0 receipts
    const approved = await absorbSearchWatchesIntoGuardian(
      report,
      {
        policy,
        probeHost,
        now,
        unloadUnit: (host, entry) => {
          unloaded.add(`${host}:${entry.label}`);
          return { rc: 0, detail: 'unloaded' };
        },
      },
      { approvedBy: 'OP', decisionRef: 'decision:OP-SEARCH-WATCH-ABSORB', approvedAt: now().toISOString() },
    );

    ctx.recorder.event('remote-host-sched-inventory', {
      hostCount: report.hostCount,
      reachableCount: report.reachableCount,
      absorbTargetCount: report.absorbTargetCount,
      mdExists,
      unapprovedStatus: unapproved.status,
      approvedStatus: approved.status,
      receiptCount: approved.unloadReceipts.length,
      verifiedRemoved: approved.verifiedRemoved,
    });

    const ok =
      report.hostCount === 4
      && report.reachableCount === 3
      && report.absorbTargetCount === 2
      && mdExists
      && mdText.includes('hand-mac-a')
      && mdText.includes('hand-mac-b')
      && mdText.includes('hand-linux-a')
      && unapproved.status === 'awaiting-op-approval'
      && unapproved.unloadReceipts.length === 0
      && approved.status === 'absorbed'
      && approved.verifiedRemoved === true
      && approved.unloadReceipts.length === 2
      && approved.unloadReceipts.every((r) => r.rc === 0 && r.ok && r.absorbedBy === 'loop:guardian')
      && approved.absorbedWatches.length === 2;

    if (ok) return { ok: true };
    return fail('remote-host-sched-inventory invariant failed', JSON.stringify({ report, unapproved, approved }));
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [supRemoteHostSchedInventory];
