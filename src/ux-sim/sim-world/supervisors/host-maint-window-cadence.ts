// SIM-WORLD supervisors · HOST-MAINT-WINDOW-CADENCE (0.4.6 P1) — rotating 2h host maintenance
// cadence across dynamic TSV schedules (6-host online fixture + 9-row status diff table with
// conditional failover-unmet and offline cloud deferral) plus failure OP mail (real isolated
// SQLite MsgStore), demand-conservation + golden-AMI VM supplement, and reboot->verify->undrain.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadMaintCadencePolicy,
  parseMaintCadenceTsv,
  runMaintCadenceWeek,
  type HostRuntimeState,
} from '../../../disk-steward/steward.js';
import { openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const SIX_HOST_TSV = [
  '# host\tperiod\tstart_KST\tduration_min\tstatus\tnote',
  'node-gate-a\t24h\t08:40\t120\tplanned\tgate host outside release window',
  'node-cloud-a\t24h\t10:40\t120\tplanned\tcloud running VM only',
  'node-cloud-b\t24h\t12:40\t120\tplanned\tcloud running VM only',
  'node-gate-b\t24h\t16:40\t120\tplanned\tVM supplement candidate if capacity requires',
  'node-data\t24h\t20:40\t120\tplanned\tData-volume disk high',
  'node-gate-c\t24h\t22:40\t120\tplanned\tgate host outside release window',
].join('\n');

const NINE_ROW_TSV = [
  '# host\tperiod\tstart_KST\tduration_min\tstatus\tnote',
  'node-hq\t24h\t06:40\t120\tconditional\tHQ failover prerequisite; no drain until approved failover readiness',
  'node-gate-a\t24h\t08:40\t120\tplanned\tgate host outside release window',
  'node-cloud-a\t24h\t10:40\t120\tplanned\tcloud running VM only',
  'node-cloud-b\t24h\t12:40\t120\tplanned\tcloud running VM only',
  'node-cloud-off\t24h\t14:40\t120\tplanned\tcloud running VM only',
  'node-gate-b\t24h\t16:40\t120\tplanned\tVM supplement candidate if capacity requires',
  'node-desk\t24h\t18:40\t120\tconditional\tHQ failover prerequisite; personal tabs preserved',
  'node-data\t24h\t20:40\t120\tplanned\tData-volume disk high',
  'node-gate-c\t24h\t22:40\t120\tplanned\tgate host outside release window',
].join('\n');

function makeHost(
  host: string,
  overrides: Partial<HostRuntimeState> = {},
): HostRuntimeState {
  return {
    host,
    online: true,
    admissionAllowed: true,
    isCloud: host.startsWith('node-cloud'),
    failoverReady: true,
    diskUsedPct: 76,
    dailyDiskGrowthPct: 6,
    gcReclaimPct: 10,
    gcReclaimBytes: 16 * 1024 * 1024 * 1024,
    trainSlotsTotal: 4,
    trainSlotsUsed: 2,
    podPoolCapacity: 6,
    podPoolUsed: 3,
    inPodPool: true,
    newTabsAllowed: true,
    ...overrides,
  };
}

const supHostMaintWeek: SimWorldScenario = {
  id: 'SUP-HOST-MAINT-WEEK',
  title: '7-day dynamic TSV maintenance cadence: 6-host online fixture (42/42 · 0 >=90% alerts · 0 interruptions) + 9-row status diff table (conditional drain 0 · offline cloud start 0 · separate counts)',
  async run(ctx) {
    const policy = loadMaintCadencePolicy();
    const debugLogA = join(ctx.universeRoot, 'week-6host-debug.log');
    const debugLogB = join(ctx.universeRoot, 'week-9row-debug.log');

    // Part A: 6-host all-online fixture — every host runs 120m daily for 7 days = 42 runs.
    const rows6 = parseMaintCadenceTsv(SIX_HOST_TSV);
    const hosts6 = rows6.map((r) => makeHost(r.host));
    const rep6 = runMaintCadenceWeek(rows6, hosts6, {
      policy,
      debugLogPath: debugLogA,
      demandFor: () => ({ trainQueueWaiting: 2, podDemandExtra: 2 }),
    });

    const all42DrainedClean = rep6.windows.every(
      (w) =>
        w.outcome === 'completed'
        && w.durationMin === 120
        && w.trainQuotaDuringDrain === 0
        && w.podPoolExcludedDuringDrain === true
        && w.newTabsAllowedDuringDrain === false
        && w.undrained === true
        && w.interruptions === 0
        && w.gcSteps.length === policy.requiredGcSteps.length
        && w.repoSteps.length === policy.requiredRepoSteps.length
        && w.reclaimedBytes > 0
        && w.placements.every((p) => p.destination !== w.host)
        && w.placements.reduce((s, p) => s + p.trains, 0) === w.migratedTrains
        && w.placements.reduce((s, p) => s + p.pods, 0) === w.migratedPods,
    );

    // Part B: Dynamic 9-row TSV table with 2 conditional failover-unmet rows + 1 offline cloud row.
    const rows9 = parseMaintCadenceTsv(NINE_ROW_TSV);
    const hosts9 = rows9.map((r) => {
      if (r.status === 'conditional') return makeHost(r.host, { failoverReady: false, dailyDiskGrowthPct: 0, diskUsedPct: 60 });
      if (r.host === 'node-cloud-off') return makeHost(r.host, { online: false, isCloud: true, dailyDiskGrowthPct: 0, diskUsedPct: 40 });
      return makeHost(r.host);
    });
    const rep9 = runMaintCadenceWeek(rows9, hosts9, {
      policy,
      debugLogPath: debugLogB,
    });

    const conditionalRows = rep9.rowDiffTable.filter((r) => r.tsvStatus === 'conditional');
    const offlineCloudRow = rep9.rowDiffTable.find((r) => r.host === 'node-cloud-off');
    const plannedOnlineRows = rep9.rowDiffTable.filter((r) => r.tsvStatus === 'planned' && r.online);
    const debugLinesA = existsSync(debugLogA) ? readFileSync(debugLogA, 'utf8').trim().split('\n').filter(Boolean) : [];
    const debugLinesB = existsSync(debugLogB) ? readFileSync(debugLogB, 'utf8').trim().split('\n').filter(Boolean) : [];

    ctx.recorder.event('host-maint-week', {
      rep6Executed: rep6.executedCount,
      rep6DiskAlerts: rep6.diskAlert90Count,
      rep6Interruptions: rep6.interruptionsTotal,
      rep6ReclaimedBytes: rep6.totalReclaimedBytes,
      rep9RowCount: rep9.rowCount,
      rep9Executed: rep9.executedCount,
      rep9ConditionalDeferred: rep9.conditionalDeferredCount,
      rep9OfflineDeferred: rep9.offlineDeferredCount,
      debugLinesA: debugLinesA.length,
      debugLinesB: debugLinesB.length,
    });

    const ok =
      rep6.executedCount === 42
      && rep6.diskAlert90Count === 0
      && rep6.interruptionsTotal === 0
      && all42DrainedClean
      && rep9.rowCount === 9
      && rep9.rowDiffTable.length === 9
      && rep9.executedCount === 42
      && rep9.conditionalDeferredCount === 14
      && rep9.offlineDeferredCount === 7
      && rep9.diskAlert90Count === 0
      && rep9.interruptionsTotal === 0
      && conditionalRows.length === 2
      && conditionalRows.every((r) => r.drainCount === 0 && r.conditionalDeferredDays === 7)
      && offlineCloudRow !== undefined
      && offlineCloudRow.drainCount === 0
      && offlineCloudRow.cloudMaintStartCount === 0
      && offlineCloudRow.offlineDeferredDays === 7
      && plannedOnlineRows.length === 6
      && plannedOnlineRows.every((r) => r.executedDays === 7 && r.drainCount === 7 && r.undrainCount === 7)
      && debugLinesA.length > 0
      && debugLinesB.length > 0;

    if (ok) return { ok: true };
    return fail(
      'host-maint week cadence invariant failed',
      JSON.stringify({
        rep6: { executed: rep6.executedCount, alerts: rep6.diskAlert90Count, interruptions: rep6.interruptionsTotal, all42DrainedClean },
        rep9: {
          rows: rep9.rowCount,
          executed: rep9.executedCount,
          cond: rep9.conditionalDeferredCount,
          off: rep9.offlineDeferredCount,
          alerts: rep9.diskAlert90Count,
        },
        debugLines: [debugLinesA.length, debugLinesB.length],
      }),
    );
  },
};

const supHostMaintFaults: SimWorldScenario = {
  id: 'SUP-HOST-MAINT-FAULTS',
  title: 'Failure & edge paths: stage failure -> real isolated SQLite MsgStore OP mail + guaranteed undrain; concurrent demand spike -> migration + 1 golden-AMI VM start/join/stop within cap; reboot -> verify -> undrain',
  async run(ctx) {
    const policy = loadMaintCadencePolicy();
    const msgDbPath = join(ctx.universeRoot, 'isolated-msg.db');
    const debugLogPath = join(ctx.universeRoot, 'faults-debug.log');
    const rows = parseMaintCadenceTsv(SIX_HOST_TSV);

    // Tighter spare capacity so concurrent demand spike MUST trigger golden-AMI VM supplement.
    const hosts = rows.map((r) =>
      makeHost(r.host, {
        trainSlotsTotal: 2,
        trainSlotsUsed: 2,
        podPoolCapacity: 3,
        podPoolUsed: 3,
      }),
    );
    // Give one peer minimal spare so normal windows can migrate, while day-1 spike overflows to VM.
    hosts[0]!.trainSlotsTotal = 4;
    hosts[0]!.podPoolCapacity = 6;
    hosts[1]!.trainSlotsTotal = 4;
    hosts[1]!.podPoolCapacity = 6;

    const report = runMaintCadenceWeek(rows, hosts, {
      policy,
      msgDbPath,
      debugLogPath,
      injectFor: (day, row) => {
        if (day === 1 && row.host === 'node-gate-a') {
          return { demandOverride: { trainQueueWaiting: 3, podDemandExtra: 4 } };
        }
        if (day === 2 && row.host === 'node-cloud-a') {
          return { failStage: 'disk-gc', failError: 'simulated gc io error' };
        }
        if (day === 3 && row.host === 'node-data') {
          return { needsReboot: true };
        }
        return undefined;
      },
    });

    const demandWin = report.windows.find((w) => w.day === 1 && w.host === 'node-gate-a');
    const failWin = report.windows.find((w) => w.day === 2 && w.host === 'node-cloud-a');
    const rebootWin = report.windows.find((w) => w.day === 3 && w.host === 'node-data');

    // Read back real persisted OP alert mail from the isolated SQLite MsgStore.
    const store = openMsgStoreReadOnly(msgDbPath);
    let storedRows: Array<{ id: number; sender: string; recipient: string; kind: string; body: string }> = [];
    try {
      storedRows = store.db
        .query('SELECT id, sender, recipient, kind, body FROM msg_messages ORDER BY id')
        .all() as Array<{ id: number; sender: string; recipient: string; kind: string; body: string }>;
    } finally {
      store.close();
    }

    const debugText = existsSync(debugLogPath) ? readFileSync(debugLogPath, 'utf8') : '';

    ctx.recorder.event('host-maint-faults', {
      vmStarted: demandWin?.vmSupplementStarted ?? false,
      vmJoined: demandWin?.vmSupplementJoined ?? false,
      vmStopped: demandWin?.vmSupplementStopped ?? false,
      vmCostUsd: report.vmSupplementTotalCostUsd,
      failOutcome: failWin?.outcome ?? null,
      failUndrained: failWin?.undrained ?? false,
      opMailStored: storedRows.length,
      rebooted: rebootWin?.rebooted ?? false,
      verifiedAfterReboot: rebootWin?.verifiedAfterReboot ?? false,
      rebootUndrained: rebootWin?.undrained ?? false,
    });

    const ok =
      demandWin !== undefined
      && demandWin.vmSupplementStarted === true
      && demandWin.vmSupplementJoined === true
      && demandWin.vmSupplementStopped === true
      && demandWin.vmSupplementAmi === policy.vmSupplement.goldenAmi
      && demandWin.interruptions === 0
      && report.vmSupplementTotalCostUsd > 0
      && report.vmSupplementTotalCostUsd <= policy.vmSupplement.costCapUsdPerWeek
      && failWin !== undefined
      && failWin.outcome === 'failed-undrained'
      && failWin.failedStage === 'disk-gc'
      && failWin.undrained === true
      && failWin.stagesExecuted.includes('undrain')
      && failWin.opMail?.ok === true
      && typeof failWin.opMail?.messageId === 'number'
      && storedRows.length === 1
      && storedRows[0]!.sender === 'DISK-STEWARD'
      && storedRows[0]!.recipient === 'OP'
      && storedRows[0]!.body.includes('node-cloud-a')
      && storedRows[0]!.body.includes('disk-gc')
      && rebootWin !== undefined
      && rebootWin.outcome === 'completed'
      && rebootWin.rebooted === true
      && rebootWin.verifiedAfterReboot === true
      && rebootWin.undrained === true
      && rebootWin.stagesExecuted.indexOf('reboot') >= 0
      && rebootWin.stagesExecuted.indexOf('verify') > rebootWin.stagesExecuted.indexOf('reboot')
      && rebootWin.stagesExecuted.indexOf('undrain') > rebootWin.stagesExecuted.indexOf('verify')
      && debugText.includes('"event":"vm-started"')
      && debugText.includes('"event":"vm-stopped"')
      && debugText.includes('"event":"stage-failed"')
      && debugText.includes('"stage":"reboot"');

    if (ok) return { ok: true };
    return fail(
      'host-maint fault path invariant failed',
      JSON.stringify({ demandWin, failWin, rebootWin, storedRows }),
    );
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  supHostMaintWeek,
  supHostMaintFaults,
];
