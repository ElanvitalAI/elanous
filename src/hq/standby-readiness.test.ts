// HQ-STANDBY-READINESS-GRAPH — the pure readiness judgement · lag alert · drill parse (literal expectations · no ssh).
import { describe, expect, test } from 'bun:test';
import { judgeReadiness, runReadinessTick, lagAlertDecision, lastMirrorFragment, lastOkDrillMs, ledgerStamp, parseDrillOutput, parseLedgerStamp } from './standby-readiness.js';
import { liveReadinessIo, liveStandbyPeer, pickStandbyPeer, readHqReady } from './standby-readiness-live.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHqReadinessPolicy, parseHqStandbyPolicy } from './standby-policy.js';

const POLICY = { lagWarnMin: 30, lagRealertMin: 60, drillFreshDays: 7 };
const NOW = new Date(2026, 11, 10, 9, 0, 0).getTime();
const GREEN = { peer: 'standby-host', lagMin: 9, mirror: 'mirror=applied dbs=13/13 lint=1(same-as-mirror)', remoteProbe: 'agy✓ claude✓ codex✓|✓|promote --partial',
  lastDrillOkMs: new Date(2026, 11, 10, 8, 0, 0).getTime(), nowMs: NOW };

describe('policy', () => {
  test('graphs/policies/hq-standby.yaml readiness carries the thresholds', () => {
    expect(loadHqReadinessPolicy()).toEqual({ lagWarnMin: 30, lagRealertMin: 60, drillFreshDays: 7, incidentOwner: 'GUARDIAN', incidentSeverity: 'P1' });
  });
  test('a bad readiness number is refused', () => {
    const text = `version: 1
silence_threshold_sec: 300
rpo_target_sec: 600
rto_target_sec: 300
auto_promote: { enabled: false, require_approval_from: [OP], approval_ttl_sec: 600, tier2_auto_promote: false }
replication: { artifacts: [msg/messages.db], secrets_mirror_mode: keykeeper-host-to-host, same_build_required: true, standby_services: [els] }
tiers: { tier1_warm_standby: { kind: warm-standby, verify_before_promote: true }, tier2_cloud_vm: { kind: cloud-vm, require_golden_image_pin: true, same_procedure: true } }
failback: { reverse_replicate_before_cutover: true, fence_demoted_host: true, verify_zero_loss: true }
remote_hands: { hq_address_source: federation.yaml, auto_reconnect: true, reconnect_backoff_sec: 5 }
readiness: { lag_warn_min: 0, lag_realert_min: 60, drill_fresh_days: 7, incident_owner: GUARDIAN, incident_severity: P1 }
`;
    expect(() => parseHqStandbyPolicy(text)).toThrow('readiness.lag_warn_min');
  });
});

describe('judgeReadiness (the shell `ready` six parts)', () => {
  test('all green → 준비됨 (the READY.txt line format)', () => {
    const r = judgeReadiness(GREEN, POLICY);
    expect(r.red).toEqual([]);
    expect(r.line).toBe('대기 본부 standby-host: 거울 지연 9분 · 무결성 13/13 · lint 1(same-as-mirror) · 자격 agy✓ claude✓ codex✓ · 승격 도구 ✓(promote --partial) · 마지막 연습 0일 전 → 준비됨');
  });
  test('lag 31 → 지연 · lag 30 is still green (> threshold, not ≥)', () => {
    expect(judgeReadiness({ ...GREEN, lagMin: 31 }, POLICY).red).toEqual(['지연']);
    expect(judgeReadiness({ ...GREEN, lagMin: 30 }, POLICY).red).toEqual([]);
  });
  test('everything unknown → all six red, named in order', () => {
    const r = judgeReadiness({ peer: null, lagMin: null, mirror: null, remoteProbe: null, lastDrillOkMs: null, nowMs: NOW }, POLICY);
    expect(r.red).toEqual(['지연', '무결성', 'lint', '자격', '도구', '연습']);
    expect(r.line).toBe('대기 본부 ?: 거울 지연 ?분 · 무결성 ? · lint ? · 자격 ? · 승격 도구 ?(?) · 마지막 연습 없음 → 안 됨(지연 무결성 lint 자격 도구 연습)');
  });
  test('refused mirror with a short db count → 무결성 ⊕ lint · one ✗ credential → 자격', () => {
    const r = judgeReadiness({ ...GREEN, mirror: 'mirror=REFUSED dbs=12/13 lint=1', remoteProbe: 'agy✓ claude✗ codex✓|✓|수동' }, POLICY);
    expect(r.red).toEqual(['무결성', 'lint', '자격']);
    expect(r.verdictText).toBe('안 됨(무결성 lint 자격)');
  });
  test('drill 8 days old → 연습', () => {
    expect(judgeReadiness({ ...GREEN, lastDrillOkMs: new Date(2026, 11, 2, 9, 0, 0).getTime() }, POLICY).red).toEqual(['연습']);
    expect(judgeReadiness({ ...GREEN, lastDrillOkMs: new Date(2026, 11, 3, 9, 0, 0).getTime() }, POLICY).red).toEqual([]);
  });
});

describe('lagAlertDecision (the shell `lag_alert`)', () => {
  test('alert → quiet inside 60 m → alert again at 60 m → recover once → none', () => {
    const t0 = 1_000_000_000_000;
    const a = lagAlertDecision(45, { lagAlertedAtMs: 0 }, t0, POLICY);
    expect(a).toEqual({ action: 'alert', state: { lagAlertedAtMs: t0 } });
    expect(lagAlertDecision(50, a.state, t0 + 59 * 60_000, POLICY).action).toBe('quiet');
    expect(lagAlertDecision(null, a.state, t0 + 60 * 60_000, POLICY)).toEqual({ action: 'alert', state: { lagAlertedAtMs: t0 + 60 * 60_000 } });
    const rec = lagAlertDecision(4, a.state, t0 + 61 * 60_000, POLICY);
    expect(rec).toEqual({ action: 'recover', state: { lagAlertedAtMs: 0 } });
    expect(lagAlertDecision(4, rec.state, t0 + 62 * 60_000, POLICY).action).toBe('none');
  });
});

describe('ledger parsing', () => {
  test('the newest t1 mirror fragment wins · other commands are ignored', () => {
    const text = ['ts\tcmd\tmode\tresult', '20261201-103010\tt1\tt1\tOK\t40\t1\t1\t5/5\tx mirror=applied dbs=13/13 lint=0 offsite=skipped',
      '20261201-104008\tt1\tt1\tOK\t48\t1\t1\t5/5\tx mirror=REFUSED dbs=12/13 lint=1 offsite=skipped', '20261201-104100\tready\tready\tOK\t0\t-\t-\t-\tmirror=applied dbs=1/1 lint=0'].join('\n');
    expect(lastMirrorFragment(text)).toBe('mirror=REFUSED dbs=12/13 lint=1');
    expect(lastMirrorFragment('ts\tcmd\n')).toBeNull();
  });
  test('the last OK drill row · stamps round-trip in local time', () => {
    const text = 'ts\tresult\tpromote_s\treturn_s\tdetail\n20261201-084149\tFAIL\t21\t27\tx\n20261201-084430\tOK\t18\t25\tx\n20261202-090000\tFAIL\t1\t1\tx\n';
    expect(lastOkDrillMs(text)).toBe(new Date(2026, 11, 1, 8, 44, 30).getTime());
    expect(ledgerStamp(new Date(2026, 11, 1, 8, 44, 30).getTime())).toBe('20261201-084430');
    expect(parseLedgerStamp('2026-12-01')).toBeNull();
  });
  test('the switch sim output → universe · write · lease lines · checklist · mirror age', () => {
    const out = 'universe=/tmp/hqsim-Ab12\nlease holder standby-host\n3 msg post+readback  rc=0 found=1\n4 checklist status 0.4.2 items=162\nmirror_age=3m\n';
    expect(parseDrillOutput(out, 'standby-host')).toEqual({ universe: '/tmp/hqsim-Ab12', write: '0 1', leaseLines: 1, checklist: '0.4.2 items=162', mirrorAge: '3' });
    expect(parseDrillOutput('nothing', 'standby-host')).toEqual({ universe: null, write: null, leaseLines: 0, checklist: null, mirrorAge: null });
  });
});

describe('HQ-STANDBY-MIRROR-STALE', () => {
  test('the standby peer falls back to the federation.yaml declaration (12-12: user config had none → peer null · lag «?» for 8 days)', () => {
    expect(pickStandbyPeer(undefined, undefined, 'warm-host')).toBe('warm-host');
    expect(pickStandbyPeer(' ', '', 'warm-host')).toBe('warm-host');
    expect(pickStandbyPeer('env-host', 'cfg-host', 'warm-host')).toBe('env-host');
    expect(pickStandbyPeer(undefined, 'cfg-host', 'warm-host')).toBe('cfg-host');
    expect(pickStandbyPeer(undefined, undefined, null)).toBeNull();
  });
  test('the mirror gate\'s information-only lint fragment reads green; a refused mirror stays red', () => {
    const ok = judgeReadiness({ ...GREEN, mirror: 'mirror=applied dbs=13/13 lint=ok(info:15-error)' }, POLICY);
    expect(ok.red).toEqual([]);
    const refused = judgeReadiness({ ...GREEN, mirror: 'mirror=REFUSED dbs=13/13 lint=declaration-fail' }, POLICY);
    expect(refused.red).toContain('lint');
  });
});

describe('HQ-STANDBY-MIRROR-STALE · live entry (isolated config · ssh mocked)', () => {
  const fed = 'hq:\n  authorityLocation: hq-host\n  standby:\n    warm: warm-host\n';
  test('no env · no user config → liveStandbyPeer reads the federation.yaml declaration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-peer-'));
    try {
      writeFileSync(join(dir, 'federation.yaml'), fed);
      expect(liveStandbyPeer({ env: {}, configDir: dir, userConfigStandby: () => undefined })).toBe('warm-host');
      // an override short-circuits: the user config loader is never called
      let loaded = false;
      expect(liveStandbyPeer({ env: { HQ_BACKUP_PEER: 'env-host' }, configDir: dir, userConfigStandby: () => { loaded = true; return 'cfg'; } })).toBe('env-host');
      expect(loaded).toBe(false);
      expect(liveStandbyPeer({ env: {}, configDir: join(dir, 'none'), userConfigStandby: () => undefined })).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('the readiness tick probes the declared peer and writes a numeric stale lag, red, into ready.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-ready-'));
    try {
      writeFileSync(join(dir, 'federation.yaml'), fed);
      const now = new Date(2026, 11, 12, 6, 30, 0);
      const appliedSec = Math.floor(now.getTime() / 1000) - 11807 * 60;
      const probed: string[] = [];
      const ssh = (peer: string, script: string, _o: { input?: string; timeoutMs: number }): { status: number | null; stdout: string } => {
        probed.push(peer);
        return script.includes('.mirror-applied') ? { status: 0, stdout: `${appliedSec} 20261202-215024\n` } : { status: 0, stdout: 'agy✓ claude✓ codex✓|✓|promote --partial\n' };
      };
      const policy = loadHqReadinessPolicy();
      const io = liveReadinessIo({ stateRoot: dir, ledgerDir: dir }, policy, now,
        { dryRun: true, peerSources: { env: {}, configDir: dir, userConfigStandby: () => undefined }, ssh });
      runReadinessTick(io, policy, now);
      const rec = readHqReady(dir);
      expect(probed.length).toBeGreaterThan(0);
      expect(new Set(probed)).toEqual(new Set(['warm-host']));
      expect(rec?.peer).toBe('warm-host');
      expect(rec?.lagMin).toBe(11807);
      expect(rec?.red).toContain('지연');
      expect(rec?.verdict).toBe('not-ready');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
