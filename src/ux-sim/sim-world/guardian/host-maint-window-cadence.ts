// HOST-MAINT-WINDOW-CADENCE — Rotating 120-min host maintenance cadence over injected MAINT-CADENCE.tsv, status diff report, VM supplement, failure OP mail, reboot/verify, and guaranteed undrain
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  loadMaintCadencePolicy,
  parseMaintCadenceTsv,
  runMaintCadenceWeek,
  type HostRuntimeState,
} from '../../../disk-steward/steward.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const EXPECTED_GC_STEPS = ['worktrees-3d', 'registry-keep-5', 'docker-prune', 'tmp-clean', 'bun-cache'];
const EXPECTED_REPO_STEPS = ['ref-prune', 'repack', 'commit-graph'];
const EXPECTED_STAGES = ['drain', 'disk-gc', 'repo-maint', 'rail', 'verify', 'undrain'];
const EXPECTED_REBOOT_STAGES = ['drain', 'disk-gc', 'repo-maint', 'rail', 'reboot', 'verify', 'undrain'];
const GIB = 1024 * 1024 * 1024;

function fixtureHosts() {
  const byPrio = new Map(DEFAULT_HOSTS.map((h) => [h.priority, h]));
  const six = [3, 11, 12, 1, 4, 10].map((p) => byPrio.get(p)!);
  const condA = byPrio.get(9)!;
  const condB = byPrio.get(2)!;
  const offlineCloud = byPrio.get(13)!;
  const cloudSet = new Set(DEFAULT_HOSTS.filter((h) => h.paid).map((h) => h.host));
  return {
    six,
    condHosts: [condA, condB],
    offlineCloud,
    cloudSet,
    sixTsv: [
      '# host\tperiod\tstart_KST\tduration_min\tstatus\tnote',
      `${six[0]!.host}\t24h\t08:40\t120\tplanned\tgate host outside release window`,
      `${six[1]!.host}\t24h\t10:40\t120\tplanned\tcloud running VM only`,
      `${six[2]!.host}\t24h\t12:40\t120\tplanned\tcloud running VM only`,
      `${six[3]!.host}\t24h\t16:40\t120\tplanned\tVM supplement candidate if capacity requires`,
      `${six[4]!.host}\t24h\t20:40\t120\tplanned\tData-volume disk high`,
      `${six[5]!.host}\t24h\t22:40\t120\tplanned\tgate host outside release window`,
    ].join('\n'),
    nineTsv: [
      '# host\tperiod\tstart_KST\tduration_min\tstatus\tnote',
      `${condA.host}\t24h\t06:40\t120\tconditional\tHQ failover prerequisite; no drain until approved failover readiness`,
      `${six[0]!.host}\t24h\t08:40\t120\tplanned\tgate host outside release window`,
      `${six[1]!.host}\t24h\t10:40\t120\tplanned\tcloud running VM only; Codex tabs preserved`,
      `${six[2]!.host}\t24h\t12:40\t120\tplanned\tcloud running VM only`,
      `${offlineCloud.host}\t24h\t14:40\t120\tplanned\tcloud running VM only`,
      `${six[3]!.host}\t24h\t16:40\t120\tplanned\tVM supplement candidate if capacity requires`,
      `${condB.host}\t24h\t18:40\t120\tconditional\tHQ failover prerequisite; personal tabs preserved`,
      `${six[4]!.host}\t24h\t20:40\t120\tplanned\tData-volume disk high; preserve active dependency links`,
      `${six[5]!.host}\t24h\t22:40\t120\tplanned\tgate host outside release window; no VM stop/reboot`,
    ].join('\n'),
  };
}

const CUSTOM_FOUR_HOST_TSV = [
  '# host\tperiod\tstart_KST\tduration_min\tstatus\tnote',
  'custom-a\t24h\t08:00\t120\tplanned\tdynamic row 1',
  'custom-b\t24h\t10:00\t120\tplanned\tdynamic row 2',
  'custom-c\t24h\t12:00\t120\tplanned\tdynamic row 3',
  'custom-d\t24h\t14:00\t120\tplanned\tdynamic row 4',
].join('\n');

function writeTsvDevice(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
  return readFileSync(path, 'utf8');
}

function makeHost(host: string, cloudSet: ReadonlySet<string>, overrides: Partial<HostRuntimeState> = {}): HostRuntimeState {
  return {
    host,
    online: true,
    admissionAllowed: true,
    isCloud: cloudSet.has(host),
    failoverReady: true,
    diskUsedPct: 75,
    dailyDiskGrowthPct: 6,
    gcReclaimPct: 10,
    gcReclaimBytes: 14 * GIB,
    trainSlotsTotal: 4,
    trainSlotsUsed: 2,
    podPoolCapacity: 6,
    podPoolUsed: 3,
    inPodPool: true,
    newTabsAllowed: true,
    ...overrides,
  };
}

function fail(reason: string, diff: string): SimWorldScenarioOutcome {
  return { ok: false, reason, diff };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-MAINT-WINDOW-CADENCE',
    title: 'Rotating 120-min host maintenance cadence over injected MAINT-CADENCE.tsv, status diff report, VM supplement, failure OP mail, reboot/verify, and guaranteed undrain',
    async run(ctx) {
      const policy = loadMaintCadencePolicy();
      const hosts = fixtureHosts();
      const [hGateA, hCloudA, , hWorkA, hDataA, hGateB] = hosts.six;
      const [condA, condB] = hosts.condHosts;
      const absentHost = 'wsl';

      // 1) Fixed 6-host online fixture from injected TSV device
      ctx.recorder.step('fixture-6-online');
      const tsv6Path = join(ctx.universeRoot, 'fixture-6', 'seat-state', 'OP', 'MAINT-CADENCE.tsv');
      const debugLog6 = join(ctx.universeRoot, 'fixture-6', 'debug.log');
      const rows6 = parseMaintCadenceTsv(writeTsvDevice(tsv6Path, hosts.sixTsv));
      const rep6 = runMaintCadenceWeek(rows6, rows6.map((r) => makeHost(r.host, hosts.cloudSet)), {
        policy,
        debugLogPath: debugLog6,
        demandFor: () => ({ trainQueueWaiting: 2, podDemandExtra: 2 }),
      });

      const all42Valid =
        rep6.windows.length === 42
        && rep6.windows.every(
          (w) =>
            w.outcome === 'completed'
            && w.durationMin === 120
            && w.drained === true
            && w.trainQuotaDuringDrain === 0
            && w.podPoolExcludedDuringDrain === true
            && w.newTabsAllowedDuringDrain === false
            && w.undrained === true
            && w.interruptions === 0
            && JSON.stringify(w.gcSteps) === JSON.stringify(EXPECTED_GC_STEPS)
            && JSON.stringify(w.repoSteps) === JSON.stringify(EXPECTED_REPO_STEPS)
            && JSON.stringify(w.stagesExecuted) === JSON.stringify(EXPECTED_STAGES)
            && w.reclaimedBytes === 14 * GIB
            && w.placements.every((p) => p.destination !== w.host)
            && w.placements.reduce((s, p) => s + p.trains, 0) === w.migratedTrains
            && w.placements.reduce((s, p) => s + p.pods, 0) === w.migratedPods,
        );

      if (
        rep6.days !== 7
        || rep6.rowCount !== 6
        || rep6.executedCount !== 42
        || rep6.diskAlert90Count !== 0
        || rep6.interruptionsTotal !== 0
        || rep6.totalReclaimedBytes !== 42 * 14 * GIB
        || !all42Valid
      ) {
        return fail(
          '6-host online fixture failed invariants',
          JSON.stringify({
            days: rep6.days,
            rowCount: rep6.rowCount,
            executedCount: rep6.executedCount,
            diskAlert90Count: rep6.diskAlert90Count,
            interruptionsTotal: rep6.interruptionsTotal,
            totalReclaimedBytes: rep6.totalReclaimedBytes,
            all42Valid,
          }),
        );
      }

      // 2) Dynamic 4-row custom TSV proving no 6-host hardcoding and no resurrection of absent hosts
      ctx.recorder.step('dynamic-4-tsv');
      const tsv4Path = join(ctx.universeRoot, 'fixture-4', 'seat-state', 'OP', 'MAINT-CADENCE.tsv');
      const rows4 = parseMaintCadenceTsv(writeTsvDevice(tsv4Path, CUSTOM_FOUR_HOST_TSV));
      const rep4 = runMaintCadenceWeek(rows4, rows4.map((r) => makeHost(r.host, hosts.cloudSet)), { policy });
      if (
        rep4.rowCount !== 4
        || rep4.executedCount !== 28
        || rep4.diskAlert90Count !== 0
        || rep4.rowDiffTable.some((r) => r.host === absentHost || r.host === hGateA!.host)
      ) {
        return fail(
          'dynamic non-6-host TSV check failed',
          JSON.stringify({ rowCount: rep4.rowCount, executedCount: rep4.executedCount, hosts: rep4.rowDiffTable.map((r) => r.host) }),
        );
      }

      // 3) Current 9-row status-difference table: conditional hosts (drain=0), offline cloud (start=0), absent host not resurrected
      ctx.recorder.step('nine-row-status-diff');
      const tsv9Path = join(ctx.universeRoot, 'fixture-9', 'seat-state', 'OP', 'MAINT-CADENCE.tsv');
      const debugLog9 = join(ctx.universeRoot, 'fixture-9', 'debug.log');
      const rows9 = parseMaintCadenceTsv(writeTsvDevice(tsv9Path, hosts.nineTsv));
      const condSet = new Set([condA!.host, condB!.host]);
      const states9 = rows9.map((r) => {
        if (condSet.has(r.host)) {
          return makeHost(r.host, hosts.cloudSet, { failoverReady: false, dailyDiskGrowthPct: 0, diskUsedPct: 55 });
        }
        if (r.host === hosts.offlineCloud.host) {
          return makeHost(r.host, hosts.cloudSet, { online: false, isCloud: true, dailyDiskGrowthPct: 0, diskUsedPct: 40 });
        }
        return makeHost(r.host, hosts.cloudSet);
      });
      const rep9 = runMaintCadenceWeek(rows9, states9, { policy, debugLogPath: debugLog9 });
      const byHost9 = new Map(rep9.rowDiffTable.map((r) => [r.host, r]));
      const rowCondA = byHost9.get(condA!.host);
      const rowCondB = byHost9.get(condB!.host);
      const rowOffCloud = byHost9.get(hosts.offlineCloud.host);

      if (
        rep9.rowCount !== 9
        || rep9.rowDiffTable.length !== 9
        || byHost9.has(absentHost)
        || rep9.executedCount !== 42
        || rep9.conditionalDeferredCount !== 14
        || rep9.offlineDeferredCount !== 7
        || rep9.diskAlert90Count !== 0
        || rep9.interruptionsTotal !== 0
        || rowCondA?.tsvStatus !== 'conditional'
        || rowCondA.drainCount !== 0
        || rowCondA.conditionalDeferredDays !== 7
        || rowCondA.executedDays !== 0
        || rowCondB?.tsvStatus !== 'conditional'
        || rowCondB.drainCount !== 0
        || rowCondB.conditionalDeferredDays !== 7
        || rowCondB.executedDays !== 0
        || rowOffCloud?.online !== false
        || rowOffCloud.isCloud !== true
        || rowOffCloud.drainCount !== 0
        || rowOffCloud.cloudMaintStartCount !== 0
        || rowOffCloud.offlineDeferredDays !== 7
        || rowOffCloud.executedDays !== 0
      ) {
        return fail(
          '9-row status diff table failed invariants',
          JSON.stringify({
            rowCount: rep9.rowCount,
            executed: rep9.executedCount,
            conditionalDeferred: rep9.conditionalDeferredCount,
            offlineDeferred: rep9.offlineDeferredCount,
            rowCondA,
            rowCondB,
            rowOffCloud,
          }),
        );
      }

      // 4) Faults & edge paths: concurrent demand -> VM start/join/stop under cap; failure -> OP SQLite mail + undrain; reboot -> verify -> undrain
      ctx.recorder.step('faults-and-edges');
      const msgDbPath = join(ctx.universeRoot, 'faults', 'isolated-msg.db');
      const debugLogFaults = join(ctx.universeRoot, 'faults', 'debug.log');
      const faultStates = rows9.map((r) => {
        if (condSet.has(r.host)) {
          return makeHost(r.host, hosts.cloudSet, {
            failoverReady: false,
            dailyDiskGrowthPct: 0,
            diskUsedPct: 55,
            trainSlotsTotal: 0,
            trainSlotsUsed: 0,
            podPoolCapacity: 0,
            podPoolUsed: 0,
          });
        }
        if (r.host === hosts.offlineCloud.host) {
          return makeHost(r.host, hosts.cloudSet, { online: false, isCloud: true, dailyDiskGrowthPct: 0, diskUsedPct: 40 });
        }
        return makeHost(r.host, hosts.cloudSet, { trainSlotsTotal: 2, trainSlotsUsed: 2, podPoolCapacity: 3, podPoolUsed: 3 });
      });
      faultStates.find((s) => s.host === hWorkA!.host)!.trainSlotsTotal = 4;
      faultStates.find((s) => s.host === hWorkA!.host)!.podPoolCapacity = 6;
      faultStates.find((s) => s.host === hGateB!.host)!.trainSlotsTotal = 4;
      faultStates.find((s) => s.host === hGateB!.host)!.podPoolCapacity = 6;

      const repFaults = runMaintCadenceWeek(rows9, faultStates, {
        policy,
        msgDbPath,
        debugLogPath: debugLogFaults,
        injectFor: (day, row) => {
          if (day === 1 && row.host === hGateA!.host) return { demandOverride: { trainQueueWaiting: 6, podDemandExtra: 7 } };
          if (day === 2 && row.host === hCloudA!.host) return { failStage: 'disk-gc', failError: 'simulated gc io error' };
          if (day === 3 && row.host === hDataA!.host) return { needsReboot: true };
          return undefined;
        },
      });

      const vmWin = repFaults.windows.find((w) => w.day === 1 && w.host === hGateA!.host);
      const failWin = repFaults.windows.find((w) => w.day === 2 && w.host === hCloudA!.host);
      const rebootWin = repFaults.windows.find((w) => w.day === 3 && w.host === hDataA!.host);

      const store = openMsgStoreReadOnly(msgDbPath);
      let storedMsgs: Array<{ sender: string; recipient: string; kind: string; body: string }> = [];
      try {
        storedMsgs = store.db.query('SELECT sender, recipient, kind, body FROM msg_messages ORDER BY id').all() as Array<{
          sender: string;
          recipient: string;
          kind: string;
          body: string;
        }>;
      } finally {
        store.close();
      }

      const debugText6 = existsSync(debugLog6) ? readFileSync(debugLog6, 'utf8') : '';
      const debugTextFaults = existsSync(debugLogFaults) ? readFileSync(debugLogFaults, 'utf8') : '';

      const faultsOk =
        repFaults.executedCount === 41
        && repFaults.failedCount === 1
        && repFaults.conditionalDeferredCount === 14
        && repFaults.offlineDeferredCount === 7
        && repFaults.diskAlert90Count === 0
        && repFaults.interruptionsTotal === 0
        && repFaults.vmSupplementCount === 1
        && repFaults.vmSupplementTotalCostUsd === 2.5
        && repFaults.vmSupplementTotalCostUsd <= 25
        && vmWin?.vmSupplementStarted === true
        && vmWin.vmSupplementJoined === true
        && vmWin.vmSupplementStopped === true
        && vmWin.vmSupplementAmi === 'ami-elanous-maint-golden-v1'
        && vmWin.interruptions === 0
        && failWin?.outcome === 'failed-undrained'
        && failWin.failedStage === 'disk-gc'
        && failWin.undrained === true
        && failWin.stagesExecuted.includes('undrain')
        && failWin.opMail?.ok === true
        && typeof failWin.opMail?.messageId === 'number'
        && storedMsgs.length === 1
        && storedMsgs[0]!.sender === 'DISK-STEWARD'
        && storedMsgs[0]!.recipient === 'OP'
        && storedMsgs[0]!.kind === 'alert'
        && storedMsgs[0]!.body.includes(hCloudA!.host)
        && storedMsgs[0]!.body.includes('disk-gc')
        && rebootWin?.outcome === 'completed'
        && rebootWin.rebooted === true
        && rebootWin.verifiedAfterReboot === true
        && rebootWin.undrained === true
        && JSON.stringify(rebootWin.stagesExecuted) === JSON.stringify(EXPECTED_REBOOT_STAGES)
        && debugText6.includes('"reclaimedBytes"')
        && debugTextFaults.includes('"event":"vm-started"')
        && debugTextFaults.includes('"event":"vm-stopped"')
        && debugTextFaults.includes('"event":"stage-failed"')
        && debugTextFaults.includes('"stage":"reboot"')
        && debugTextFaults.includes('"stage":"verify"')
        && debugTextFaults.includes('"stage":"undrain"');

      ctx.recorder.event('host-maint-window-cadence', {
        rep6Executed: rep6.executedCount,
        rep6DiskAlerts: rep6.diskAlert90Count,
        rep4Executed: rep4.executedCount,
        rep9RowCount: rep9.rowCount,
        rep9Executed: rep9.executedCount,
        rep9ConditionalDeferred: rep9.conditionalDeferredCount,
        rep9OfflineDeferred: rep9.offlineDeferredCount,
        faultsExecuted: repFaults.executedCount,
        faultsFailed: repFaults.failedCount,
        vmSupplementCount: repFaults.vmSupplementCount,
        vmSupplementCostUsd: repFaults.vmSupplementTotalCostUsd,
        opMailCount: storedMsgs.length,
        rebooted: rebootWin?.rebooted ?? false,
        verifiedAfterReboot: rebootWin?.verifiedAfterReboot ?? false,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: faultsOk ? 4 : 3,
        hints: 0,
        calls: 4,
        costUsd: repFaults.vmSupplementTotalCostUsd,
        timeMs: 0,
      });

      if (faultsOk) return { ok: true };
      return fail(
        'faults/edge paths failed invariants',
        JSON.stringify({ vmWin, failWin, rebootWin, storedMsgs, totals: { executed: repFaults.executedCount, failed: repFaults.failedCount, cost: repFaults.vmSupplementTotalCostUsd } }),
      );
    },
  },
];
