import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadMaintCadencePolicy,
  parseMaintCadenceTsv,
  runDiskSteward,
  runMaintCadenceWeek,
  type HostRuntimeState,
} from './steward.js';
import { openMsgStoreReadOnly } from '../msg/msg-store.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmpDir = () => { const d = mkdtempSync(join(tmpdir(), 'maint-cadence-unit-')); dirs.push(d); return d; };

function synthHost(host: string, overrides: Partial<HostRuntimeState> = {}): HostRuntimeState {
  return {
    host,
    online: true,
    admissionAllowed: true,
    isCloud: false,
    failoverReady: true,
    diskUsedPct: 74,
    dailyDiskGrowthPct: 6,
    gcReclaimPct: 10,
    gcReclaimBytes: 8 * 1024 * 1024 * 1024,
    trainSlotsTotal: 4,
    trainSlotsUsed: 2,
    podPoolCapacity: 6,
    podPoolUsed: 2,
    inPodPool: true,
    newTabsAllowed: true,
    ...overrides,
  };
}

describe('HOST-MAINT-WINDOW-CADENCE unit contracts', () => {
  test('loadMaintCadencePolicy reads YAML SSOT and fails closed on invalid YAML', () => {
    const policy = loadMaintCadencePolicy();
    expect(policy.cadenceDays).toBe(7);
    expect(policy.windowDurationMin).toBe(120);
    expect(policy.diskAlertThresholdPct).toBe(90);
    expect(policy.worktreeGcAgeDays).toBe(3);
    expect(policy.registryKeepLatest).toBe(5);
    expect(policy.requiredGcSteps).toEqual(['worktrees-3d', 'registry-keep-5', 'docker-prune', 'tmp-clean', 'bun-cache']);
    expect(policy.requiredRepoSteps).toEqual(['ref-prune', 'repack', 'commit-graph']);

    const dir = tmpDir();
    const badPath = join(dir, 'bad.yaml');
    writeFileSync(badPath, 'version: 1\ncadence_days: -1\n', 'utf8');
    expect(() => loadMaintCadencePolicy(badPath)).toThrow();
  });

  test('parseMaintCadenceTsv parses dynamic N-row tables and rejects malformed/duplicate rows', () => {
    const tsv = [
      '# header comment',
      'alpha\t24h\t08:40\t120\tplanned\tgate host',
      'beta\t24h\t10:40\t120\tconditional\tfailover required',
      'gamma\t24h\t12:40\t120\tdisabled\tretired',
    ].join('\n');
    const rows = parseMaintCadenceTsv(tsv);
    expect(rows.map((r) => [r.host, r.startKst, r.durationMin, r.status])).toEqual([
      ['alpha', '08:40', 120, 'planned'],
      ['beta', '10:40', 120, 'conditional'],
      ['gamma', '12:40', 120, 'disabled'],
    ]);

    expect(() => parseMaintCadenceTsv('alpha\t24h\t08:40\t120\tplanned\nalpha\t24h\t10:40\t120\tplanned')).toThrow(/duplicate host/);
    expect(() => parseMaintCadenceTsv('alpha\t24h\t25:99\t120\tplanned')).toThrow(/invalid/);
    expect(() => parseMaintCadenceTsv('alpha\t24h\t08:40\t120\tunknown')).toThrow(/unsupported status/);
    expect(() => parseMaintCadenceTsv('# comments only')).toThrow(/zero host rows/);
  });

  test('release window overlap (04:00-06:30 KST) is blocked without draining', () => {
    const rows = parseMaintCadenceTsv([
      'alpha\t24h\t04:30\t120\tplanned\tinside release window',
      'beta\t24h\t08:40\t120\tplanned\toutside release window',
    ].join('\n'));
    const report = runMaintCadenceWeek(rows, [
      synthHost('alpha', { dailyDiskGrowthPct: 0 }),
      synthHost('beta'),
    ]);
    expect(report.releaseWindowBlockedCount).toBe(7);
    expect(report.executedCount).toBe(7);
    const alphaSummary = report.rowDiffTable.find((r) => r.host === 'alpha')!;
    expect(alphaSummary.drainCount).toBe(0);
  });

  test('destination eligibility excludes offline and admission-closed peers; cost cap defers safely with 0 interruptions', () => {
    const policy = loadMaintCadencePolicy();
    const tightCapPolicy = {
      ...policy,
      cadenceDays: 1,
      vmSupplement: { ...policy.vmSupplement, costCapUsdPerWeek: 1 }, // lower than 2h * 1.25 = 2.5 USD
    };
    const rows = parseMaintCadenceTsv([
      'alpha\t24h\t08:40\t120\tplanned\tneeds migration',
      'beta\t24h\t10:40\t120\tplanned\toffline peer',
      'gamma\t24h\t12:40\t120\tplanned\tadmission closed peer',
    ].join('\n'));
    const report = runMaintCadenceWeek(
      rows,
      [
        synthHost('alpha', { trainSlotsUsed: 2, podPoolUsed: 2 }),
        synthHost('beta', { online: false, dailyDiskGrowthPct: 0 }),
        synthHost('gamma', { admissionAllowed: false, dailyDiskGrowthPct: 0 }),
      ],
      { policy: tightCapPolicy },
    );
    const alphaWin = report.windows.find((w) => w.host === 'alpha')!;
    expect(alphaWin.outcome).toBe('capacity-deferred');
    expect(alphaWin.drained).toBe(false);
    expect(alphaWin.interruptions).toBe(0);
    expect(report.vmSupplementCount).toBe(0);
    expect(report.offlineDeferredCount).toBe(1);
    expect(report.admissionDeferredCount).toBe(1);
  });

  test('stage failure writes real alert row to isolated SQLite MsgStore and guarantees undrain', () => {
    const dir = tmpDir();
    const msgDbPath = join(dir, 'msg.db');
    const debugLogPath = join(dir, 'debug.log');
    const rows = parseMaintCadenceTsv([
      'alpha\t24h\t08:40\t120\tplanned\tprimary',
      'beta\t24h\t10:40\t120\tplanned\tpeer',
    ].join('\n'));
    const policy = { ...loadMaintCadencePolicy(), cadenceDays: 1 };
    const report = runMaintCadenceWeek(rows, [synthHost('alpha'), synthHost('beta')], {
      policy,
      msgDbPath,
      debugLogPath,
      injectFor: (_day, row) => (row.host === 'alpha' ? { failStage: 'repo-maint', failError: 'pack corrupt' } : undefined),
    });

    expect(report.failedCount).toBe(1);
    expect(report.executedCount).toBe(1);
    const alphaWin = report.windows.find((w) => w.host === 'alpha')!;
    expect(alphaWin.outcome).toBe('failed-undrained');
    expect(alphaWin.undrained).toBe(true);
    expect(alphaWin.opMail?.ok).toBe(true);

    const store = openMsgStoreReadOnly(msgDbPath);
    try {
      const msgs = store.db.query('SELECT sender, recipient, kind, body FROM msg_messages').all() as Array<{
        sender: string; recipient: string; kind: string; body: string;
      }>;
      expect(msgs).toHaveLength(1);
      expect(msgs[0]!.sender).toBe('DISK-STEWARD');
      expect(msgs[0]!.recipient).toBe('OP');
      expect(msgs[0]!.body).toContain('pack corrupt');
    } finally {
      store.close();
    }

    const lines = readFileSync(debugLogPath, 'utf8').trim().split('\n');
    expect(lines.some((l) => l.includes('"event":"stage-failed"') && l.includes('"stage":"repo-maint"'))).toBe(true);
    expect(lines.some((l) => l.includes('"stage":"undrain"') && l.includes('"afterFailure":true'))).toBe(true);
  });

  test('runDiskSteward invokes optional onFailureMail hook on fail-closed pr-list-unavailable', async () => {
    const dir = tmpDir();
    const target = join(dir, 'stale-wt');
    writeFileSync(target, 'x', 'utf8');
    const alerts: Array<{ outcome: string; error?: string }> = [];
    const res = await runDiskSteward(
      { apply: false, targets: [{ path: target, kind: 'tmp' }] },
      {
        stateDir: join(dir, 'state'),
        ledgerPath: join(dir, 'requests.jsonl'),
        listOpenPrs: () => ({ ok: false, error: 'gh unavailable' }),
        onFailureMail: (s) => { alerts.push({ outcome: s.outcome, error: s.error }); },
      },
    );
    expect(res.outcome).toBe('pr-list-unavailable');
    expect(alerts).toEqual([{ outcome: 'pr-list-unavailable', error: 'gh unavailable' }]);
  });
});
