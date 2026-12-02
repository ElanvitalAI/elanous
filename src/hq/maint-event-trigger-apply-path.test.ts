import { describe, expect, test } from 'bun:test';
import { defaultHqMaintEventPorts } from './maint-event-trigger.js';
import { localPromoteRunner } from './promote.js';
import type { PromoteRunner } from './promote.js';

// HQ-MAINT-EVENT-TRIGGER (0.4.3 P0): apply 경로 세 결함의 실패-우선 회귀.
// 결함 ①: stopPrimarySeatTabs가 무조건 ok+stoppedCount 0 (관측 없음)
// 결함 ②: runMaintenance가 worktreesBefore/After를 0 고정 (측정 없음)
// 결함 ③: verifyZeroDataLoss가 홀더 비교만 (무손실 실측 없음)

const policy = {
  primaryHost: 'hq-primary',
  standbyHost: 'hq-standby',
  requireZeroDataLoss: true,
  standbyFederationUp: true,
  verifyPrimaryLease: true,
} as unknown as NonNullable<Parameters<typeof defaultHqMaintEventPorts>[0]>['policy'];

function makeRunner(script: Record<string, { status: number; stdout: string; stderr: string }>): PromoteRunner {
  return {
    run: (host: string, cmd: string) => {
      for (const key of Object.keys(script)) {
        if (cmd.includes(key)) return script[key];
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    lease: () => ({ holder: 'hq-primary', generation: 1, at: '2026-12-04T00:00:00.000Z' }),
  } as unknown as PromoteRunner;
}

describe('HQ-MAINT-EVENT-TRIGGER apply-path ports (defect regressions)', () => {
  test('defect ① stopPrimarySeatTabs: SSH 실패는 팬스 증거가 아니므로 fail-closed', () => {
    const ports = defaultHqMaintEventPorts({
      dryRun: false,
      policy,
      runner: makeRunner({ 'els ls': { status: 3, stdout: '', stderr: 'ssh connect timeout' } }),
    });
    const r = (ports.stopPrimarySeatTabs as (h: string) => { ok: boolean; stoppedCount: number; measurement: string })('hq-primary');
    expect(r.ok).toBe(false);
    expect(r.stoppedCount).toBe(0);
    expect(r.measurement).toContain('NOT MEASURED');
  });

  test('defect ① stopPrimarySeatTabs: 살아 있는 좌석 탭이 남아 있으면 실패로 관측한다', () => {
    const elsOut = JSON.stringify({
      panes: [
        { seat: 'HAND-03', state: 'working', tab: 'els-tab-1' },
        { seat: 'TC', state: 'idle', tab: 'els-tab-2' },
        { seat: null, state: 'idle', tab: 'els-tab-3' },
        { seat: 'HAND-03', state: 'exited', tab: 'els-tab-4' },
      ],
    });
    const ports = defaultHqMaintEventPorts({
      dryRun: false,
      policy,
      runner: makeRunner({ 'els ls': { status: 0, stdout: elsOut, stderr: '' } }),
    });
    const r = (ports.stopPrimarySeatTabs as (h: string) => { ok: boolean; stoppedCount: number; measurement: string })('hq-primary');
    expect(r.ok).toBe(false);
    expect(r.measurement).toContain('not fenced');
    expect(r.measurement).toContain('2 live seat tab(s)');
  });

  test('defect ① stopPrimarySeatTabs: 좌석 탭 전부 없으면 성공 관측 (0 live seat tabs)', () => {
    const elsOut = JSON.stringify({ panes: [{ seat: null, state: 'idle', tab: 't' }] });
    const ports = defaultHqMaintEventPorts({
      dryRun: false,
      policy,
      runner: makeRunner({ 'els ls': { status: 0, stdout: elsOut, stderr: '' } }),
    });
    const r = (ports.stopPrimarySeatTabs as (h: string) => { ok: boolean; stoppedCount: number; voice: string } & { measurement: string })('hq-primary');
    expect(r.ok).toBe(true);
    expect(r.measurement).toContain('0 live seat tabs');
  });

  test('defect ③ verifyZeroDataLoss: 홈-스탠바이 max_id가 같으면 ok+측정 문구를 반환한다', () => {
    const ports = defaultHqMaintEventPorts({
      dryRun: false,
      policy,
      runner: makeRunner({
        'sqlite3': { status: 0, stdout: 'max_id=257700', stderr: '' },
      }),
    });
    const r = (ports.verifyZeroDataLoss as () => boolean | { ok: boolean; measurement: string })();
    const zdl = typeof r === 'boolean' ? { ok: r, measurement: '' } : r;
    expect(zdl.ok).toBe(true);
    expect(zdl.measurement).toContain('home=257700');
    expect(zdl.measurement).toContain('standby=257700');
    expect(zdl.measurement).toContain('parity');
  });

  test('defect ③ verifyZeroDataLoss: max_id가 다르면 fail+MISMATCH', () => {
    let call = 0;
    const runner: PromoteRunner = {
      run: (_host: string, cmd: string) => {
        if (cmd.includes('sqlite3')) {
          call += 1;
          return { status: 0, stdout: call === 1 ? 'max_id=257700' : 'max_id=257699', stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      },
      lease: () => ({ holder: 'hq-primary', generation: 1, at: '2026-12-04T00:00:00.000Z' }),
    } as unknown as PromoteRunner;
    const ports = defaultHqMaintEventPorts({ dryRun: false, policy, runner });
    const r = (ports.verifyZeroDataLoss as () => boolean | { ok: boolean; measurement: string })();
    const zdl = typeof r === 'boolean' ? { ok: r, measurement: '' } : r;
    expect(zdl.ok).toBe(false);
    expect(zdl.measurement).toContain('MISMATCH');
  });

  test('defect ⑥ runMaintenance (TC #267097): 로컬 러너는 원격 정비를 실행할 수 없어 fail-closed', () => {
    // 결함: runMaintenance가 host 인자를 무시하고 로컬 파일시스템 repo를 정비한 뒤 원격 성공으로 보고했다.
    // 수리: 관측 러너가 local 이면(혹은 localPromoteRunner 면) 원격 정비를 보증할 수 없다 — NOT MEASURED.
    const ports = defaultHqMaintEventPorts({ dryRun: false, policy, runner: localPromoteRunner() });
    const r = (ports.runMaintenance as (h: string) => {
      ok: boolean; worktreesBefore: number; worktreesAfter: number; refsBefore: number; refsAfter: number; measurement: string;
    })('hq-primary');
    expect(r.ok).toBe(false);
    expect(r.measurement).toContain('NOT MEASURED');
    expect(r.measurement).toContain('fail-closed');
  });

  test('defect ⑥ runMaintenance: 원격 실패(비영 종료)는 성공으로 보고하지 않는다', () => {
    const runner: PromoteRunner = {
      run: (_host: string, cmd: string) => {
        if (cmd.includes('repo-maintenance')) return { status: 3, stdout: '', stderr: 'ssh connect timeout' };
        return { status: 0, stdout: '', stderr: '' };
      },
      lease: () => ({ holder: 'hq-primary', generation: 1, at: '2026-12-04T00:00:00.000Z' }),
    } as unknown as PromoteRunner;
    const ports = defaultHqMaintEventPorts({ dryRun: false, policy, runner });
    const r = (ports.runMaintenance as (h: string) => {
      ok: boolean; worktreesBefore: number; worktreesAfter: number; refsBefore: number; refsAfter: number; measurement: string;
    })('hq-primary');
    expect(r.ok).toBe(false);
    expect(r.measurement).toContain('repo-maintenance FAILED');
    expect(r.measurement).toContain('rc=3');
  });

  test('defect ⑥ runMaintenance: 계측값은 호스트 실행 출력에서 온다 — 로컬 repo 값으로 둔갑하지 않는다', () => {
    // 로컬에 성공하는 repo(hqRoot)를 넘겨도, apply 경로 계측은 원격 러너 출력을 쓴다.
    // 로컬 repo(refs=2)와 원격 JSON(refs=7→5, worktrees=1)이 다르므로 값 지정으로 구분한다.
    const remoteJson = (outcome: string, refs: [number, number], wts: [number, number]) =>
      JSON.stringify({
        outcome,
        repo: '/home/hq/elanous-hq/repo.git',
        before: { packs: 4, refs: refs[0], fetchMs: 17, worktrees: wts[0] },
        after: { packs: 2, refs: refs[1], fetchMs: 9, worktrees: wts[1] },
        refExpiryPlan: { candidates: [], protectedRefs: [], keptRefs: [], warnings: [], applied: false },
        capAlerts: [],
        maintenance: { applied: true, fetchAuto: 0, maintenanceAuto: false, refDeletion: false, deletedRefs: [], geometricRepack: 2, writeMidx: true, keepUnreachable: true, nice: 10 },
      });
    const runner: PromoteRunner = {
      run: (_host: string, cmd: string) => {
        if (cmd.includes('--apply')) return { status: 0, stdout: remoteJson('applied', [7, 5], [1, 1]), stderr: '' };
        if (cmd.includes('repo-maintenance')) return { status: 0, stdout: remoteJson('dry-run', [7, 7], [1, 1]), stderr: '' };
        return { status: 0, stdout: '', stderr: '' };
      },
      lease: () => ({ holder: 'hq-primary', generation: 1, at: '2026-12-04T00:00:00.000Z' }),
    } as unknown as PromoteRunner;
    const ports = defaultHqMaintEventPorts({ dryRun: false, policy, runner, hqRoot: '/tmp' });
    const r = (ports.runMaintenance as (h: string) => {
      ok: boolean; worktreesBefore: number; worktreesAfter: number; refsBefore: number; refsAfter: number; measurement: string;
    })('hq-primary');
    expect(r.ok).toBe(true);
    expect(r.measurement).toContain('applied');
    // 원격 실측값(7→5, worktrees 1) — 로컬 repo 값(2)이 아니다.
    expect(r.refsBefore).toBe(7);
    expect(r.refsAfter).toBe(5);
    expect(r.worktreesBefore).toBe(1);
    expect(r.worktreesAfter).toBe(1);
  });

  test('defect ⑥ runMaintenance: 원격 출력이 파싱 불가면 fail-closed', () => {
    const runner: PromoteRunner = {
      run: (_host: string, cmd: string) => {
        if (cmd.includes('repo-maintenance')) return { status: 0, stdout: 'not-json', stderr: '' };
        return { status: 0, stdout: '', stderr: '' };
      },
      lease: () => ({ holder: 'hq-primary', generation: 1, at: '2026-12-04T00:00:00.000Z' }),
    } as unknown as PromoteRunner;
    const ports = defaultHqMaintEventPorts({ dryRun: false, policy, runner });
    const r = (ports.runMaintenance as (h: string) => {
      ok: boolean; worktreesBefore: number; worktreesAfter: number; refsBefore: number; refsAfter: number; measurement: string;
    })('hq-primary');
    expect(r.ok).toBe(false);
    expect(r.measurement).toContain('repo-maintenance FAILED');
    expect(r.measurement).toContain('unparseable');
  });

  test('defect ④ federation up 관측: 로컬 관측 러너는 원격 federation 실측을 보증하지 못해 fail-closed', () => {
    const ports = defaultHqMaintEventPorts({
      dryRun: false,
      policy,
      // localPromoteRunner() 를 그대로 쓴다 — host 를 무시하는 실제 로컬 러너로 federation 관문이 fail-closed 되는지.
      runner: localPromoteRunner(),
    });
    const r = (ports.standbyFederationUp as (h: string) => { ok: boolean; measurement: string })('hq-standby');
    expect(r.ok).toBe(false);
    expect(r.measurement).toContain('NOT MEASURED');
  });

  test('defect ⑤ stopPrimarySeatTabs: ssh 러너 교체 관찰 — 로컬 관측 시도는 팬스 관측에 그대로 흘러가선 안 된다', () => {
    let seenHost = '';
    const runner: PromoteRunner = {
      run: (host: string, cmd: string) => {
        if (cmd.includes('els ls')) seenHost = host;
        return { status: 0, stdout: JSON.stringify({ panes: [] }), stderr: '' };
      },
      lease: () => ({ holder: 'hq-primary', generation: 1, at: '2026-12-04T00:00:00.000Z' }),
    } as unknown as PromoteRunner;
    const ports = defaultHqMaintEventPorts({ dryRun: false, policy, runner });
    const r = (ports.stopPrimarySeatTabs as (h: string) => { ok: boolean; stoppedCount: number; measurement: string })('hq-primary');
    // ssh 관측 러너가 명령을 받았고 호스트가 전달됐는지 확인 (로컬 무시 러너가 아니라면 관측 성립).
    expect(seenHost).toBe('hq-primary');
    expect(r.ok).toBe(true);
  });
});
