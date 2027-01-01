// HQ-STANDBY-READINESS-GRAPH — the pure readiness judgement · lag alert · drill parse (literal expectations · no ssh).
import { describe, expect, test } from 'bun:test';
import { judgeReadiness, runReadinessTick, lagAlertDecision, lastMirrorFragment, lastOkDrillMs, ledgerStamp, parseDrillOutput, parseLedgerStamp, runDrill, selectStandby, type HqDrillIo, type HqReadinessIo } from './standby-readiness.js';
import { liveDrillIo, liveReadinessIo, liveStandbyPeer, liveStandbyPeers, pickStandbyPeer, pickStandbyPeers, readHqReady, type StandbyPeerSources } from './standby-readiness-live.js';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
    expect(r.line).toBe('대기 본부 standby-host: 거울 지연 9분 · 무결성 13/13 · lint 1(same-as-mirror) · 본부 없이 되는 두뇌 agy 예 · claude 예 · codex 예 · 승격 도구 ✓(promote --partial) · 마지막 연습 0일 전 → 준비됨');
  });
  test('lag 31 → 지연 · lag 30 is still green (> threshold, not ≥)', () => {
    expect(judgeReadiness({ ...GREEN, lagMin: 31 }, POLICY).red).toEqual(['지연']);
    expect(judgeReadiness({ ...GREEN, lagMin: 30 }, POLICY).red).toEqual([]);
  });
  test('everything unknown → all six red, named in order', () => {
    const r = judgeReadiness({ peer: null, lagMin: null, mirror: null, remoteProbe: null, lastDrillOkMs: null, nowMs: NOW }, POLICY);
    expect(r.red).toEqual(['지연', '무결성', 'lint', '자격', '도구', '연습']);
    expect(r.line).toBe('대기 본부 ?: 거울 지연 ?분 · 무결성 ? · lint ? · 본부 없이 되는 두뇌 ? · 승격 도구 ?(?) · 마지막 연습 없음 → 안 됨(지연 무결성 lint 자격 도구 연습)');
  });
  test('refused mirror with a short db count → 무결성 ⊕ lint · no brain left → 자격', () => {
    const r = judgeReadiness({ ...GREEN, mirror: 'mirror=REFUSED dbs=12/13 lint=1', remoteProbe: 'agy✗ claude✗ codex✗|✓|수동' }, POLICY);
    expect(r.red).toEqual(['무결성', 'lint', '자격']);
    expect(r.verdictText).toBe('안 됨(무결성 lint 자격)');
  });
  test('one brain that works without HQ is enough · a loan counts to its end · every brain is named', () => {
    const until = new Date(2026, 11, 14, 9, 36).getTime();
    const at = (nowMs: number, cred: string) => judgeReadiness({ ...GREEN, nowMs, lastDrillOkMs: nowMs, remoteProbe: `${cred}|✓|promote --partial` }, POLICY);
    const loan = at(NOW, `agy=no claude=no codex=until:${until} grok=no`);
    expect(loan.red).toEqual([]);
    expect(loan.line).toContain('본부 없이 되는 두뇌 agy 아니오 · claude 아니오 · codex 12/14 09시까지 · grok 아니오 · 승격');
    expect(at(until, `agy=no claude=no codex=until:${until} grok=no`).red).toEqual(['자격']);
    expect(at(NOW, 'agy=yes claude=no codex=no grok=no').red).toEqual([]);
    expect(at(NOW, '').red).toEqual(['자격']);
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
  test('a row without a name is the peer\'s only by the peer\'s own marker', () => {
    const row = (ts: string, tail: string) => `${ts}\tt1\tt1\tOK\t143\t5\t12\t5/5\tevent=- ${tail} offsite=skipped`;
    const applied = 'mirror=applied dbs=13/13 lint=ok(info:19-error)', text = [row('20261231-161416', applied), row('20261231-162032', applied)].join('\n');
    expect(lastMirrorFragment(text, 'warm')).toBeNull();                       // nothing says whose copy it was
    expect(lastMirrorFragment(text, 'warm', '20261231-162032')).toBe(applied);
    expect(lastMirrorFragment(text, 'warm', '20261231-162640')).toBe(applied); // the next run has reached the peer, its row is not written yet
    expect(lastMirrorFragment(text, 'warm', '20261231-161900')).toBeNull();    // a run this ledger does not know
    const refused = `${text}\n${row('20261231-163000', 'mirror=REFUSED dbs=12/13 lint=1')}`;
    expect(lastMirrorFragment(refused, 'warm', '20261231-162032')).toBe('mirror=REFUSED dbs=12/13 lint=1');
    expect(lastMirrorFragment(row('20261231-162032', `${applied} standby=other`), 'warm', '20261231-162032')).toBeNull();
    expect(lastMirrorFragment(row('20261231-162032', `peer=other ${applied}`), 'warm', '20261231-162032')).toBeNull();
  });
  test('the last OK drill row · stamps round-trip in local time', () => {
    const text = 'ts\tresult\tpromote_s\treturn_s\tdetail\n20261201-084149\tFAIL\t21\t27\tx\n20261201-084430\tOK\t18\t25\tx\n20261202-090000\tFAIL\t1\t1\tx\n';
    expect(lastOkDrillMs(text)).toBe(new Date(2026, 11, 1, 8, 44, 30).getTime());
    expect(ledgerStamp(new Date(2026, 11, 1, 8, 44, 30).getTime())).toBe('20261201-084430');
    expect(parseLedgerStamp('2026-12-01')).toBeNull();
  });
  test('the switch sim output → universe · write · lease lines · checklist · mirror age', () => {
    // The lines as OP/tools/hq-switch-sim.sh prints them (12-31: the folder was read together with «mirror_age=…», and no way back started).
    const out = '   0s  0 start                            universe=/tmp/hqsim-Ab12 mirror_age=3m\n  61s  3 msg post+readback                rc=0 found=1\n  88s  4 checklist status                 0.4.2 items=162\n  95s  6 lease acquire(local arbiter)      holder standby-host generation 1\n';
    expect(parseDrillOutput(out, 'standby-host')).toEqual({ universe: '/tmp/hqsim-Ab12', write: '0 1', leaseLines: 1, checklist: '0.4.2 items=162', mirrorAge: '3' });
    expect(parseDrillOutput('nothing', 'standby-host')).toEqual({ universe: null, write: null, leaseLines: 0, checklist: null, mirrorAge: null });
  });
});

describe('the way back of a drill says why it did not start', () => {
  const run = (back: HqDrillIo['back'], out = '   0s  0 start   universe=/tmp/hqsim-Ab12 mirror_age=3m\n') => {
    const drill: string[] = [], ledger: string[] = [], mails: string[] = [];
    const r = runDrill({ peer: 'warm', promote: () => out, back, clockMs: () => 0, appendDrill: x => { drill.push(x); }, appendLedger: x => { ledger.push(x); }, mail: (_k, b) => { mails.push(b); } }, new Date(2026, 11, 31, 11, 5));
    return { result: r.result, all: [drill[0], ledger[0], mails[0]] };
  };
  test('a refused folder, a failed copy, a missing mail and no folder each stand in the row, the ledger and the mail', () => {
    for (const [got, words] of [[run(() => 'not started: «x y» is not the folder of a drill'), 'not started: «x y» is not the folder of a drill'],
      [run(() => null), 'no count came back'], [run(() => 0), 'the mail written there is not in the copy'],
      [run(() => 1, 'nothing'), 'not started: the takeover named no test world']] as const) {
      expect(got.result).toBe('FAIL');
      for (const text of got.all) expect(text).toContain(words);
    }
  });
  test('the live way back touches nothing outside a drill folder', () => {
    const asked: string[] = [], dir = mkdtempSync(join(tmpdir(), 'hq-way-back-'));
    try {
      const io = liveDrillIo({ stateRoot: dir, ledgerDir: dir, simScript: join(dir, 'none') }, loadHqReadinessPolicy(), { peer: 'warm', ssh: (_p, script) => { asked.push(script); return { status: 0, stdout: '' }; } });
      for (const folder of ['/tmp/hqsim-Ab12 mirror_age=1m', '/', '/home/op', 'hqsim-Ab12']) expect(io.back(folder, 'warm')).toContain('not started');
      expect(asked).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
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
  test('an empty environment source satisfies the live peer contract', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-peer-contract-'));
    try {
      writeFileSync(join(dir, 'federation.yaml'), fed);
      const sources: StandbyPeerSources = { env: {}, configDir: dir, userConfigStandby: () => undefined };
      expect(liveStandbyPeer(sources)).toBe('warm-host');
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

describe('standby selection', () => {
  test('readonly declared peers and string overrides keep their source priority', () => {
    const declared: readonly string[] = [' cloud-host ', 'warm-host', 'cloud-host'];
    expect(pickStandbyPeers(undefined, undefined, declared)).toEqual(['cloud-host', 'warm-host']);
    expect(pickStandbyPeers('override-a,override-b', undefined, declared)).toEqual(['override-a', 'override-b']);
    expect(pickStandbyPeers(undefined, undefined, ' cloud-host, warm-host ')).toEqual(['cloud-host', 'warm-host']);
    expect(pickStandbyPeers(undefined, undefined, null)).toEqual([]);
  });

  test('readiness and drill share the single remote mirror marker command', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-mirror-command-'));
    try {
      const calls: { peer: string; script: string; timeoutMs: number }[] = [];
      const ssh = (peer: string, script: string, options: { timeoutMs: number }) => {
        calls.push({ peer, script, timeoutMs: options.timeoutMs });
        return { status: 0, stdout: '1798286400 applied' };
      };
      const paths = { stateRoot: dir, ledgerDir: dir, simScript: join(dir, 'switch.sh') };
      const policy = loadHqReadinessPolicy();
      const ready = liveReadinessIo(paths, policy, new Date('2026-12-26T12:00:00Z'), { peer: 'warm-host', dryRun: true, ssh });
      const drill = liveDrillIo(paths, policy, { peers: ['warm-host'], ssh });
      expect(ready.probeMirrorAppliedSec('warm-host')).toBe(1798286400);
      expect(drill.probeMirrorAppliedSec?.('warm-host')).toBe(1798286400);
      expect(calls).toEqual([
        { peer: 'warm-host', script: 'cat ~/.elanous-hqstate-mirror/.mirror-applied 2>/dev/null', timeoutMs: 30_000 },
        { peer: 'warm-host', script: 'cat ~/.elanous-hqstate-mirror/.mirror-applied 2>/dev/null', timeoutMs: 30_000 },
      ]);
      const source = readFileSync(join(import.meta.dir, 'standby-readiness-live.ts'), 'utf8');
      expect(source.split('~/.elanous-hqstate-mirror/.mirror-applied').length - 1).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('the probe says yes, until and no per brain, and nothing of a login', () => {
    const home = mkdtempSync(join(tmpdir(), 'hq-brains-')), bin = join(home, '.local/bin'), end = Date.now() + 86_400_000;
    try {
      mkdirSync(bin, { recursive: true });
      for (const name of ['codex', 'claude', 'eln']) { writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, name), 0o755); }
      symlinkSync(process.execPath, join(bin, 'bun'));
      const put = (p: string, v: unknown) => { mkdirSync(join(home, p, '..'), { recursive: true }); writeFileSync(join(home, p), JSON.stringify(v)); };
      const ssh = (_peer: string, script: string) => {
        const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 30_000, env: { PATH: '/usr/bin:/bin', HOME: home } });
        return { status: r.status, stdout: `${r.stdout}${r.stderr}` };
      };
      const probe = () => liveReadinessIo({ stateRoot: home, ledgerDir: home }, loadHqReadinessPolicy(), new Date(), { peer: 'warm', dryRun: true, ssh }).probeRemote('warm');
      expect(probe()).toBe('agy=no claude=no codex=no grok=no|✗|수동');
      put('.gemini/antigravity-cli/antigravity-oauth-token', 'made-up-word');
      put('.elanous/remote-parent-credentials/cli-mirror/auth.json', { providers: { 'openai-codex:a': { source: 'mirror', tokens: { accessToken: 'made-up-word', expiresAt: end } }, 'openai-codex:b': { source: 'mirror', tokens: { accessToken: 'made-up-word', expiresAt: 5 } } } });
      put('.grok/auth.json', { x: { source: 'mirror', key: 'made-up-word', expires_at: new Date(5).toISOString(), refresh_token: '' } });
      expect(probe()).toBe(`agy=yes claude=no codex=until:${end} grok=no|✗|수동`);
      put('.grok/auth.json', { x: { key: 'made-up-word', refresh_token: 'made-up-word' } });
      writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 0\n');
      expect(probe()).toBe('agy=yes claude=no codex=yes grok=yes|✗|수동');
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test('remote probe resolves the mirror directory from the remote home', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-remote-probe-home-'));
    try {
      let script = '';
      const ssh = (_peer: string, command: string, _options: { timeoutMs: number }) => {
        script = command;
        return { status: 0, stdout: 'agy✓ claude✓ codex✓|✓|promote --partial\n' };
      };
      const io = liveReadinessIo({ stateRoot: dir, ledgerDir: dir }, loadHqReadinessPolicy(), new Date('2026-12-26T12:00:00Z'), { peer: 'warm-host', dryRun: true, ssh });
      expect(io.probeRemote('warm-host')).toBe('agy✓ claude✓ codex✓|✓|promote --partial');
      expect(script).toContain('[ -d "$HOME"/.elanous-hqstate-mirror ]');
      expect(script).not.toContain('[ -d ~/.elanous-hqstate-mirror ]');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('skips a silent first standby and selects the second with an applied mirror', () => {
    const selected = selectStandby(['standby-first', 'standby-second'], peer => peer === 'standby-first' ? null : 'agy✓ claude✓ codex✓|✓|promote --partial', peer => peer === 'standby-first' ? null : 1_700_000_000);
    expect(selected.peer).toBe('standby-second');
    expect(selected.rejected).toEqual([{ peer: 'standby-first', reason: 'no response' }]);
    expect(selected.summary).toBe('standby-first (rejected: no response); standby-second (selected: applied mirror)');
  });

  test('rejects an answering standby without an applied mirror and records every rejection', () => {
    const selected = selectStandby(['standby-first', 'standby-second'], () => 'agy✓ claude✓ codex✓|✓|promote --partial', () => null);
    expect(selected.peer).toBeNull();
    expect(selected.summary).toBe('standby-first (rejected: no applied mirror); standby-second (rejected: no applied mirror)');
  });

  test('liveReadinessIo falls back to warm standby when cloud has no applied mirror and returns null for empty target', () => {
    const fed = 'hq:\n  authority: home-hq\n  standby:\n    warm: warm-host\n    cloud: cloud-host\n';
    const dir = mkdtempSync(join(tmpdir(), 'hq-ready-multi-'));
    try {
      writeFileSync(join(dir, 'federation.yaml'), fed);
      const now = new Date(2026, 11, 12, 6, 30, 0);
      const appliedSec = Math.floor(now.getTime() / 1000) - 5 * 60;
      const calls: { peer: string; script: string }[] = [];
      const ssh = (peer: string, script: string, _o: { input?: string; timeoutMs: number }): { status: number | null; stdout: string } => {
        calls.push({ peer, script });
        if (peer === 'cloud-host' && script.includes('.mirror-applied')) return { status: 1, stdout: '' };
        if (script.includes('.mirror-applied')) return { status: 0, stdout: `${appliedSec} 20261212-062500\n` };
        return { status: 0, stdout: 'agy✓ claude✓ codex✓|✓|promote --partial\n' };
      };
      const policy = loadHqReadinessPolicy();
      const io = liveReadinessIo({ stateRoot: dir, ledgerDir: dir }, policy, now,
        { dryRun: true, peerSources: { env: {}, configDir: dir, userConfigStandby: () => undefined }, ssh });
      expect(io.probeMirrorAppliedSec('')).toBeNull();
      expect(calls).toEqual([]);
      runReadinessTick(io, policy, now);
      const rec = readHqReady(dir);
      expect(rec?.peer).toBe('warm-host');
      expect(rec?.lagMin).toBe(5);
      expect(calls.some(c => c.peer === 'cloud-host' && c.script.includes('.mirror-applied'))).toBe(true);
      expect(calls.some(c => c.peer === 'warm-host' && c.script.includes('.mirror-applied'))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('pickStandbyPeers and liveStandbyPeers deduplicate overrides and follow policy standby order', () => {
    expect(pickStandbyPeers('peer-a, peer-b peer-a', undefined, ['peer-c'])).toEqual(['peer-a', 'peer-b']);
    expect(pickStandbyPeers(undefined, undefined, ['cloud-host', 'warm-host'])).toEqual(['cloud-host', 'warm-host']);
    const dir = mkdtempSync(join(tmpdir(), 'hq-peers-order-'));
    try {
      writeFileSync(join(dir, 'federation.yaml'), 'hq:\n  authority: home-hq\n  standby:\n    warm: warm-host\n    cloud: cloud-host\n');
      expect(liveStandbyPeers({ env: {}, configDir: dir, userConfigStandby: () => undefined })).toEqual(['cloud-host', 'warm-host']);
      expect(liveStandbyPeers({ env: { HQ_BACKUP_PEER: 'peer-a, peer-b peer-a' }, configDir: dir, userConfigStandby: () => undefined })).toEqual(['peer-a', 'peer-b']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR', () => {
  const twoStandbyFed = 'hq:\n  authorityLocation: hq-host\n  standby:\n    cloud: cloud-sb\n    warm: warm-sb\n';

  test('selectStandby skips no-answer and no-mirror and picks the first with an applied mirror', () => {
    const probed: string[] = [];
    const sel = selectStandby(['cloud-sb', 'mid-sb', 'warm-sb'], (p) => {
      probed.push(p);
      if (p === 'cloud-sb') return { status: 'no-answer' };
      if (p === 'mid-sb') return { status: 'no-mirror' };
      return { status: 'ok', appliedSec: 1_765_500_000 };
    });
    expect(probed).toEqual(['cloud-sb', 'mid-sb', 'warm-sb']);
    expect(sel).toEqual({
      selected: 'warm-sb',
      appliedSec: 1_765_500_000,
      rejected: [
        { peer: 'cloud-sb', reason: 'no-answer' },
        { peer: 'mid-sb', reason: 'no-mirror' },
      ],
    });
  });

  test('runReadinessTick rejects first peer ledgers when first is unreachable and second is selected', () => {
    const io: HqReadinessIo = {
      peer: 'warm-sb',
      probeMirrorAppliedSec: () => Math.floor(new Date(2026, 11, 13, 5, 30).getTime() / 1000) - 3 * 60,
      probeRemote: () => GREEN.remoteProbe,
      readLedger: () => '20261213-052700\\tt1\\tt1\\tOK\\t1\\t1\\t1\\t1/1\\tpeer=cloud-sb mirror=applied dbs=13/13 lint=0',
      readDrillLedger: () => '20261213-052700\\tOK\\t1\\t1\\tstandby=cloud-sb mirror_age=3m',
      readState: () => ({ lagAlertedAtMs: 0 }), writeState: () => {}, writeReady: () => {}, appendLedger: () => {}, mail: () => {},
      raiseIncident: () => 'opened', resolveIncident: () => 'none',
    };
    const tick = runReadinessTick(io, { ...POLICY, incidentOwner: 'OP', incidentSeverity: 'P1' }, new Date(2026, 11, 13, 5, 30));
    expect(tick.readiness.verdict).toBe('not-ready');
    expect(tick.readiness.red).toEqual(['무결성', 'lint', '연습']);
  });

  test('when first standby does not answer and second has mirror, readiness and drill both use and name the second (and drill names both)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-standby-mirror-'));
    try {
      writeFileSync(join(dir, 'federation.yaml'), twoStandbyFed);
      const simScript = join(dir, 'switch-sim.sh');
      writeFileSync(simScript, '#!/bin/bash\necho sim\n');
      const now = new Date(2026, 11, 13, 5, 30, 0);
      const appliedSec = Math.floor(now.getTime() / 1000) - 3 * 60;
      const drillPromotes: string[] = [];
      const drillBacks: string[] = [];
      const drillRows: string[] = [];

      const ssh = (peer: string, script: string, _o: { input?: string; timeoutMs: number }): { status: number | null; stdout: string } => {
        if (peer === 'cloud-sb') return { status: 255, stdout: '' };
        if (script.includes('.mirror-applied')) return { status: 0, stdout: `${appliedSec} 20261213-052700\n` };
        if (script.includes('KEEP=1 bash -s')) {
          drillPromotes.push(peer);
          return {
            status: 0,
            stdout: `   0s  0 start                            universe=/tmp/hqsim-Ab12 mirror_age=3m\n  61s  3 msg post+readback                rc=0 found=1\n  88s  4 checklist status                 0.4.30 items=2 green=2\n  95s  6 lease acquire(local arbiter)      holder ${peer} generation 1\n`,
          };
        }
        if (script.includes('.backup')) {
          drillBacks.push(peer);
          return { status: 0, stdout: '' };
        }
        return { status: 0, stdout: 'agy✓ claude✓ codex✓|✓|promote --partial\n' };
      };

      expect(liveStandbyPeers({ env: {}, configDir: dir, userConfigStandby: () => undefined })).toEqual(['cloud-sb', 'warm-sb']);
      const policy = loadHqReadinessPolicy();
      const readyIo = liveReadinessIo({ stateRoot: dir, ledgerDir: dir }, policy, now,
        { dryRun: true, peerSources: { env: {}, configDir: dir, userConfigStandby: () => undefined }, ssh });
      const tick = runReadinessTick(readyIo, policy, now);
      expect(tick.readiness.line.startsWith('대기 본부 warm-sb: ')).toBe(true);
      expect(readHqReady(dir)?.peer).toBe('warm-sb');

      const baseDrillIo = liveDrillIo({ stateRoot: dir, ledgerDir: dir, simScript }, policy,
        {
          peerSources: { env: {}, configDir: dir, userConfigStandby: () => undefined },
          ssh,
          fetchReturnDb: (_p, _u, localDb) => {
            const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
            const db = new Database(localDb);
            db.exec("CREATE TABLE msg_messages (body TEXT); INSERT INTO msg_messages (body) VALUES ('[HQ-SIM] ok');");
            db.close();
            return true;
          },
        });
      const drill = runDrill({
        ...baseDrillIo,
        appendDrill: (row) => { drillRows.push(row); baseDrillIo.appendDrill(row); },
      }, now);

      expect(drill.result).toBe('OK');
      expect(drillPromotes).toEqual(['warm-sb']);
      expect(drillBacks).toEqual(['warm-sb']);
      expect(drillRows).toHaveLength(1);
      expect(drillRows[0]).toContain('standby=warm-sb');
      expect(drillRows[0]).toContain('skipped=cloud-sb:no-answer');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('when no standby is usable, drill row is FAIL and says why for each candidate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-standby-none-'));
    try {
      writeFileSync(join(dir, 'federation.yaml'), twoStandbyFed);
      const simScript = join(dir, 'switch-sim.sh');
      writeFileSync(simScript, '#!/bin/bash\necho sim\n');
      const now = new Date(2026, 11, 13, 5, 30, 0);
      let promotes = 0;
      const mails: string[] = [];
      const ssh = (peer: string, script: string, _o: { input?: string; timeoutMs: number }): { status: number | null; stdout: string } => {
        if (script.includes('KEEP=1 bash -s')) promotes++;
        if (peer === 'cloud-sb') return { status: 255, stdout: '' };
        return { status: 0, stdout: '__NO_MIRROR__\n' };
      };
      const policy = loadHqReadinessPolicy();
      const baseDrillIo = liveDrillIo({ stateRoot: dir, ledgerDir: dir, simScript }, policy,
        { peerSources: { env: {}, configDir: dir, userConfigStandby: () => undefined }, ssh });
      const drill = runDrill({
        ...baseDrillIo,
        mail: (_k, b) => { mails.push(b); },
      }, now);
      expect(promotes).toBe(0);
      expect(drill.result).toBe('FAIL');
      expect(drill.row).toContain('\tFAIL\t0\t0\tno_usable_standby candidates=cloud-sb:no-answer,warm-sb:no-mirror');
      expect(mails).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('liveReadinessIo falls back from HQ_BACKUP_PEER to userConfigStandby and runDrill fails closed on null peer', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-standby-cfg-'));
    try {
      writeFileSync(join(dir, 'federation.yaml'), twoStandbyFed);
      const now = new Date(2026, 11, 13, 5, 30, 0);
      const appliedSec = Math.floor(now.getTime() / 1000) - 3 * 60;
      const ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
        if (peer === 'env-sb') return { status: 255, stdout: '' };
        if (script.includes('.mirror-applied')) {
          return peer === 'cfg-sb' ? { status: 0, stdout: `${appliedSec} 20261213-052700\n` } : { status: 0, stdout: '__NO_MIRROR__\n' };
        }
        return { status: 0, stdout: 'agy✓ claude✓ codex✓|✓|promote --partial\n' };
      };
      const io = liveReadinessIo({ stateRoot: dir, ledgerDir: dir }, loadHqReadinessPolicy(), now, {
        dryRun: true,
        peerSources: { env: { HQ_BACKUP_PEER: 'env-sb' }, configDir: dir, userConfigStandby: () => 'cfg-sb' },
        ssh,
      });
      expect(io.peer).toBe('cfg-sb');

      let promotes = 0;
      const nullDrill = runDrill({
        peer: null,
        promote: () => { promotes++; return ''; },
        back: () => 0,
        clockMs: () => now.getTime(),
        appendDrill: () => {},
        appendLedger: () => {},
        mail: () => {},
      }, now);
      expect(nullDrill.result).toBe('FAIL');
      expect(promotes).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('non-255 ssh failure on mirror probe is classified as no-answer rather than no-mirror', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-standby-non255-'));
    try {
      const simScript = join(dir, 'switch-sim.sh');
      writeFileSync(simScript, '#!/bin/bash\necho sim\n');
      const now = new Date(2026, 11, 13, 5, 30, 0);
      const appliedSec = Math.floor(now.getTime() / 1000) - 3 * 60;
      const ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
        if (script.includes('.mirror-applied')) {
          if (peer === 'cloud-sb') return { status: 1, stdout: '' };
          if (peer === 'mid-sb') return { status: 0, stdout: '__NO_MIRROR__\n' };
          return { status: 0, stdout: `${appliedSec} 20261213-052700\n` };
        }
        return { status: 0, stdout: '' };
      };
      const io = liveDrillIo({ stateRoot: dir, ledgerDir: dir, simScript }, loadHqReadinessPolicy(), {
        peers: ['cloud-sb', 'mid-sb', 'warm-sb'],
        ssh,
        now,
      });
      const sel = io.selectStandby?.();
      expect(sel?.selected).toBe('warm-sb');
      expect(sel?.rejected).toEqual([
        { peer: 'cloud-sb', reason: 'no-answer' },
        { peer: 'mid-sb', reason: 'no-mirror' },
      ]);
      expect(io.selectionDetail).toBe('cloud-sb=unreachable,mid-sb=no-applied-mirror,warm-sb=mirror-applied');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
