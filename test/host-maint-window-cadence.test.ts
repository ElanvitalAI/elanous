import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  loadMaintCadencePolicy,
  parseMaintCadenceTsv,
  runMaintCadenceWeek,
  type HostRuntimeState,
  type MaintCadenceWeekReport,
} from '../src/disk-steward/steward.js';
import { openMsgStoreReadOnly } from '../src/msg/msg-store.js';

const REPO = resolve(import.meta.dir, '..');
const CLI_SCRIPT = join(REPO, 'scripts', 'disk-steward.ts');

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmpDir = () => { const d = mkdtempSync(join(tmpdir(), 'host-maint-e2e-')); dirs.push(d); return d; };

const FIXTURE_6_HOSTS_TSV = [
  '# host\tperiod\tstart_KST\tduration_min\tstatus\tnote',
  'msb1\t24h\t08:40\t120\tplanned\tgate host outside release window',
  'aws2\t24h\t10:40\t120\tplanned\tcloud running VM only',
  'gcp1\t24h\t12:40\t120\tplanned\tcloud running VM only',
  'minim5\t24h\t16:40\t120\tplanned\tVM supplement candidate if capacity requires',
  'minih\t24h\t20:40\t120\tplanned\tData-volume disk high',
  'aws1\t24h\t22:40\t120\tplanned\tgate host outside release window',
].join('\n');

const LIVE_SCHEMA_9_ROWS_TSV = [
  '# host\tperiod\tstart_KST\tduration_min\tstatus\tnote',
  'mshq\t24h\t06:40\t120\tconditional\tHQ failover prerequisite; no drain until approved failover readiness',
  'msb1\t24h\t08:40\t120\tplanned\tgate host outside release window',
  'aws2\t24h\t10:40\t120\tplanned\tcloud running VM only; Codex tabs preserved',
  'gcp1\t24h\t12:40\t120\tplanned\tcloud running VM only',
  'gcp2\t24h\t14:40\t120\tplanned\tcloud running VM only',
  'minim5\t24h\t16:40\t120\tplanned\tVM supplement candidate if capacity requires',
  'mbp\t24h\t18:40\t120\tconditional\tHQ failover prerequisite; personal tabs preserved',
  'minih\t24h\t20:40\t120\tplanned\tData-volume disk high; preserve active dependency links',
  'aws1\t24h\t22:40\t120\tplanned\tgate host outside release window; no VM stop/reboot',
].join('\n');

function hostState(host: string, overrides: Partial<HostRuntimeState> = {}): HostRuntimeState {
  return {
    host,
    online: true,
    admissionAllowed: true,
    isCloud: /^(?:aws|gcp)\d$/u.test(host),
    failoverReady: true,
    diskUsedPct: 75,
    dailyDiskGrowthPct: 6,
    gcReclaimPct: 10,
    gcReclaimBytes: 14 * 1024 * 1024 * 1024,
    trainSlotsTotal: 4,
    trainSlotsUsed: 2,
    podPoolCapacity: 6,
    podPoolUsed: 3,
    inPodPool: true,
    newTabsAllowed: true,
    ...overrides,
  };
}

describe('HOST-MAINT-WINDOW-CADENCE end-to-end verification', () => {
  test('fixed 6-host online fixture (msb1,minim5,minih,aws1,aws2,gcp1) completes 42/42 120m windows with 0 >=90% alerts', () => {
    const dir = tmpDir();
    const debugLogPath = join(dir, 'fixture6-debug.log');
    const rows = parseMaintCadenceTsv(FIXTURE_6_HOSTS_TSV);
    const report = runMaintCadenceWeek(rows, rows.map((r) => hostState(r.host)), {
      debugLogPath,
      demandFor: () => ({ trainQueueWaiting: 2, podDemandExtra: 2 }),
    });

    expect(report.days).toBe(7);
    expect(report.rowCount).toBe(6);
    expect(report.executedCount).toBe(42);
    expect(report.diskAlert90Count).toBe(0);
    expect(report.interruptionsTotal).toBe(0);
    expect(report.totalReclaimedBytes).toBe(42 * 14 * 1024 * 1024 * 1024);
    expect(report.rowDiffTable.every((r) => r.executedDays === 7 && r.drainCount === 7 && r.undrainCount === 7 && r.diskAlert90Count === 0)).toBe(true);
    expect(existsSync(debugLogPath)).toBe(true);
  });

  test('dynamic 9-row TSV table separates mshq/mbp conditional (drain=0) and offline cloud (start=0) from daily executed rows', () => {
    const rows = parseMaintCadenceTsv(LIVE_SCHEMA_9_ROWS_TSV);
    const states = rows.map((r) => {
      if (r.host === 'mshq' || r.host === 'mbp') return hostState(r.host, { failoverReady: false, dailyDiskGrowthPct: 0, diskUsedPct: 55 });
      if (r.host === 'gcp2') return hostState(r.host, { online: false, isCloud: true, dailyDiskGrowthPct: 0, diskUsedPct: 40 });
      return hostState(r.host);
    });
    const report = runMaintCadenceWeek(rows, states);

    expect(report.rowCount).toBe(9);
    expect(report.rowDiffTable).toHaveLength(9);
    expect(report.executedCount).toBe(42);
    expect(report.conditionalDeferredCount).toBe(14);
    expect(report.offlineDeferredCount).toBe(7);
    expect(report.diskAlert90Count).toBe(0);
    expect(report.interruptionsTotal).toBe(0);

    const byHost = new Map(report.rowDiffTable.map((r) => [r.host, r]));
    expect(byHost.get('mshq')).toMatchObject({ tsvStatus: 'conditional', drainCount: 0, conditionalDeferredDays: 7, executedDays: 0 });
    expect(byHost.get('mbp')).toMatchObject({ tsvStatus: 'conditional', drainCount: 0, conditionalDeferredDays: 7, executedDays: 0 });
    expect(byHost.get('gcp2')).toMatchObject({ tsvStatus: 'planned', online: false, drainCount: 0, cloudMaintStartCount: 0, offlineDeferredDays: 7 });
    for (const h of ['msb1', 'aws2', 'gcp1', 'minim5', 'minih', 'aws1']) {
      expect(byHost.get(h)).toMatchObject({ executedDays: 7, drainCount: 7, undrainCount: 7, diskAlert90Count: 0 });
    }
  });

  test('standalone CLI scripts/disk-steward.ts cadence-sim runs in isolated HOME/TMP with real SQLite OP failure mail and debug.log', () => {
    const dir = tmpDir();
    const isoHome = join(dir, 'home');
    const isoTmp = join(dir, 'tmp');
    mkdirSync(isoHome, { recursive: true });
    mkdirSync(isoTmp, { recursive: true });

    const tsvPath = join(dir, 'MAINT-CADENCE.tsv');
    const hostStatePath = join(dir, 'hosts.json');
    const msgDbPath = join(dir, 'isolated-msg.db');
    const debugLogPath = join(dir, 'isolated-debug.log');

    writeFileSync(tsvPath, LIVE_SCHEMA_9_ROWS_TSV, 'utf8');
    const rows = parseMaintCadenceTsv(LIVE_SCHEMA_9_ROWS_TSV);
    const states = rows.map((r) => {
      if (r.host === 'mshq' || r.host === 'mbp') {
        return hostState(r.host, {
          failoverReady: false,
          dailyDiskGrowthPct: 0,
          diskUsedPct: 55,
          trainSlotsTotal: 0,
          trainSlotsUsed: 0,
          podPoolCapacity: 0,
          podPoolUsed: 0,
        });
      }
      if (r.host === 'gcp2') return hostState(r.host, { online: false, isCloud: true, dailyDiskGrowthPct: 0, diskUsedPct: 40 });
      return hostState(r.host, { trainSlotsTotal: 2, trainSlotsUsed: 2, podPoolCapacity: 3, podPoolUsed: 3 });
    });
    // Ensure normal windows can migrate while day-1 demand spike forces golden-AMI VM supplement.
    states.find((s) => s.host === 'minim5')!.trainSlotsTotal = 4;
    states.find((s) => s.host === 'minim5')!.podPoolCapacity = 6;
    states.find((s) => s.host === 'aws1')!.trainSlotsTotal = 4;
    states.find((s) => s.host === 'aws1')!.podPoolCapacity = 6;
    writeFileSync(hostStatePath, JSON.stringify(states, null, 2), 'utf8');

    const proc = spawnSync(
      process.execPath,
      [
        CLI_SCRIPT,
        'cadence-sim',
        '--tsv', tsvPath,
        '--host-state-json', hostStatePath,
        '--msg-db', msgDbPath,
        '--debug-log', debugLogPath,
        '--inject-failure', 'aws2:disk-gc:2',
        '--inject-reboot', 'minih:3',
        '--inject-demand', '6:7:msb1:1',
        '--json',
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        timeout: 30_000, // Source: #41287 allowance for standalone Bun CLI subprocess + SQLite MsgStore on loaded gate hosts.
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: isoHome,
          TMPDIR: isoTmp,
          TMP: isoTmp,
          TEMP: isoTmp,
          ELANOUS_FED_STATE_OFF: '1',
        },
      },
    );

    expect(proc.status).toBe(0);
    const report = JSON.parse(proc.stdout) as MaintCadenceWeekReport;
    const policy = loadMaintCadencePolicy();

    expect(report.rowCount).toBe(9);
    expect(report.executedCount).toBe(41);
    expect(report.failedCount).toBe(1);
    expect(report.conditionalDeferredCount).toBe(14);
    expect(report.offlineDeferredCount).toBe(7);
    expect(report.diskAlert90Count).toBe(0);
    expect(report.interruptionsTotal).toBe(0);
    expect(report.vmSupplementCount).toBe(1);
    expect(report.vmSupplementTotalCostUsd).toBeLessThanOrEqual(policy.vmSupplement.costCapUsdPerWeek);

    const failWin = report.windows.find((w) => w.day === 2 && w.host === 'aws2')!;
    expect(failWin.outcome).toBe('failed-undrained');
    expect(failWin.undrained).toBe(true);
    expect(failWin.opMail?.ok).toBe(true);

    const rebootWin = report.windows.find((w) => w.day === 3 && w.host === 'minih')!;
    expect(rebootWin.rebooted).toBe(true);
    expect(rebootWin.verifiedAfterReboot).toBe(true);
    expect(rebootWin.undrained).toBe(true);

    const vmWin = report.windows.find((w) => w.day === 1 && w.host === 'msb1')!;
    expect(vmWin.vmSupplementStarted).toBe(true);
    expect(vmWin.vmSupplementJoined).toBe(true);
    expect(vmWin.vmSupplementStopped).toBe(true);

    // Real SQLite MsgStore readback inside isolated tmpdir
    const store = openMsgStoreReadOnly(msgDbPath);
    try {
      const msgs = store.db.query('SELECT sender, recipient, kind, body FROM msg_messages ORDER BY id').all() as Array<{
        sender: string; recipient: string; kind: string; body: string;
      }>;
      expect(msgs).toHaveLength(1);
      expect(msgs[0]!.sender).toBe('DISK-STEWARD');
      expect(msgs[0]!.recipient).toBe('OP');
      expect(msgs[0]!.body).toContain('aws2');
      expect(msgs[0]!.body).toContain('disk-gc');
    } finally {
      store.close();
    }

    const debugText = readFileSync(debugLogPath, 'utf8');
    expect(debugText).toContain('"event":"vm-started"');
    expect(debugText).toContain('"event":"stage-failed"');
    expect(debugText).toContain('"stage":"reboot"');
    expect(debugText).toContain('"stage":"undrain"');
  }, 30_000); // Source: #41287 allowance for standalone CLI test on loaded gate hosts.
});
