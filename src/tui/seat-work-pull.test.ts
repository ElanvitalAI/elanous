import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ── SEAT-WORK-PULL 배선층 (OP #139787) — RED 먼저: 모듈이 없으면 이 시험은 실패한다. ──
// 계약: 자리가 IDLE(≠busy)이고 맡은 일이 없으면 eln work next(workNext) 로 다음 칸을 당겨
//       칸 본문(turnOpensWith)을 큐 노티스(source 'work-pull')로 넣고 queueWake 를 inject
//       해 턴을 연다. 큐가 비었으면 노티스·inject 없이 «일감 0» 근거 줄만 돌려준다.

import { createSeatWorkPull, liveIsCoordinatorSeat, mountSeatWorkPull } from './seat-work-pull.js';
import { legacySeatRoles, loadSeatRoles as saLoadSeatRoles } from '../kit/seat-area/index.js';
import type { KnockPullResult as WorkPullResult } from './seat-work-pull.js';

function fakeDeps(pull: WorkPullResult, opts: { busy?: boolean } = {}) {
  const calls: { notices: Array<{ text: string; source: string }>; injects: number } = { notices: [], injects: 0 };
  const deps = {
    seat: 'SEAT-A',
    busy: () => opts.busy ?? false,
    pull: (_seat: string) => pull,
    enqueueNotice: (text: string, source: string) => { calls.notices.push({ text, source }); },
    injectKey: () => { calls.injects += 1; },
    queueWake: { marker: 'queue-wake' },
  };
  return { deps, calls };
}

describe('SEAT-WORK-PULL 배선 — idle 자리가 일을 당겨 턴을 연다', () => {
  test('busy 자리는 당기지 않는다 — notice·inject 0회', () => {
    const { deps, calls } = fakeDeps(
      { kind: 'claimed', cell: { id: 'cell-1' }, turnOpensWith: '[work-pull] 칸1' },
      { busy: true },
    );
    const pull = createSeatWorkPull(deps as never);
    const out = pull();
    expect(calls.notices).toEqual([]);
    expect(calls.injects).toBe(0);
    expect(out).toBeNull();
  });

  test('idle + claimed → 칸 본문을 source work-pull 노티스로 넣고 queueWake 1회 inject', () => {
    const { deps, calls } = fakeDeps(
      { kind: 'claimed', cell: { id: 'cell-1' }, turnOpensWith: '[work-pull] 칸1 본문' },
    );
    const pull = createSeatWorkPull(deps as never);
    const out = pull();
    expect(calls.notices).toEqual([{ text: '[work-pull] 칸1 본문', source: 'work-pull' }]);
    expect(calls.injects).toBe(1);
    expect(out).toEqual({ claimed: 'cell-1' });
  });

  test('idle + no-work → notice·inject 0회, «일감 0» 근거 줄만 돌려준다', () => {
    const { deps, calls } = fakeDeps({ kind: 'no-work', evidence: '일감 0 — 큐 조회 결과: 현재 판 1칸 · 대상 1칸 중 미claim 0칸 · 완료 0 · 막힘 0 · 타 자리 소유 0' });
    const pull = createSeatWorkPull(deps as never);
    const out = pull();
    expect(calls.notices).toEqual([]);
    expect(calls.injects).toBe(0);
    expect(out).toEqual({ noWork: '일감 0 — 큐 조회 결과: 현재 판 1칸 · 대상 1칸 중 미claim 0칸 · 완료 0 · 막힘 0 · 타 자리 소유 0' });
  });
});

describe('mountSeatWorkPull — entry 탑재 조립(OP #139787 part 4)', () => {
  const SENTINEL = { sentinel: 'queueWake' };
  const harness = (over: {
    seat?: string | null;
    busy?: () => boolean;
    personTurnStarted?: () => boolean;
    pull?: () => { kind: 'claimed'; claim: { db: string; cellId: string; seat: string; token: string }; cell: { id: string; title: string; status: string; owner: string | null; priority: string }; turnOpensWith: string } | { kind: 'no-work'; evidence: string };
  }): { mount: null | (() => void); fire: () => void; notices: string[]; injects: unknown[]; scheduleCalls: number; cancelled: () => boolean; pullCalls: () => number } => {
    const notices: string[] = [];
    const injects: unknown[] = [];
    let scheduleCalls = 0;
    let stopped = false;
    let fire: () => void = () => {};
    let pullCalls = 0;
    const pull = over.pull ?? (() => { pullCalls += 1; return { kind: 'no-work', evidence: '일감 0 — 큐 조회 결과: 0칸' }; });
    const wrappedPull = () => { pullCalls += 1; return pull(); };
    const deps = over.pull ? wrappedPull : pull;
    const mount = mountSeatWorkPull({
      seat: over.seat === undefined ? 'SEAT-A' : over.seat,
      busy: over.busy ?? (() => false),
      personTurnStarted: over.personTurnStarted ?? (() => true),
      enqueueNotice: (text) => { notices.push(text); },
      injectKey: (key) => { injects.push(key); },
      queueWake: SENTINEL,
      pullDeps: { pull: deps as never },
      schedule: (fn) => { scheduleCalls += 1; fire = fn; return () => { stopped = true; }; },
      intervalMs: 60_000,
      log: () => {},
    });
    return { mount, fire, notices, injects, scheduleCalls, cancelled: () => stopped, pullCalls: () => pullCalls };
  };

  test('자리 아님(seat null) → 마운트 자체를 안 한다(스케줄 0회)', () => {
    const h = harness({ seat: null });
    expect(h.mount).toBe(null);
    expect(h.scheduleCalls).toBe(0);
  });

  test('SEAT-NOTICE-BOOT-RACE — 사람 첫 턴 전엔 pull 조차 부르지 않는다', () => {
    const h = harness({ personTurnStarted: () => false });
    expect(h.mount).not.toBe(null);
    h.fire();
    expect(h.pullCalls()).toBe(0);
    expect(h.notices).toEqual([]);
    expect(h.injects).toEqual([]);
  });

  test('idle + claimed → 칸 본문 노티스 1회 + queueWake 센티널 1회 inject(조립 전체)', () => {
    const h = harness({
      pull: () => ({ kind: 'claimed', claim: { db: ':memory:', cellId: 'cell-7', seat: 'SEAT-A', token: 't1' }, cell: { id: 'cell-7', title: '칸7', status: 'yellow', owner: null, priority: 'P0' }, turnOpensWith: '[work-pull] 칸7 본문' }),
    });
    h.fire();
    expect(h.notices).toEqual(['[work-pull] 칸7 본문']);
    expect(h.injects).toEqual([SENTINEL]);
  });

  test('busy → 조립돼도 pull 을 부르지 않는다', () => {
    const h = harness({ busy: () => true });
    h.fire();
    expect(h.pullCalls()).toBe(0);
    expect(h.notices).toEqual([]);
  });

  test('stop() → 스케줄 취소(재입 없음)', () => {
    const h = harness({});
    expect(h.mount).not.toBe(null);
    expect(typeof h.mount === 'function' && h.mount());
    expect(h.cancelled()).toBe(true);
  });

  test('SEAT-WORK-PULL-SKIP-COORDINATOR — seat-roles.yaml kind=coordinator(pool=false) 자리는 null + work-pull.skipped(reason=coordinator-seat) 반환, 읽기 실패 주입 시 work-pull.coordinator-check-failed 관측, 재기동 동일 입력 시 동일 skip receipt', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'seat-roles-coord-'));
    try {
      const validRolesPath = join(tmpDir, 'valid-seat-roles.yaml');
      writeFileSync(validRolesPath, [
        'version: 1',
        'fallback: { kind: hand, pool: true }',
        'seats:',
        '  TC: { kind: coordinator, pool: false }',
        '  OP: { kind: coordinator, pool: false }',
        '  MK: { kind: coordinator, pool: true }',
        '  SEAT-A: { kind: hand, pool: true }',
        '',
      ].join('\n'));
      const loadFromPath = (path: string) => () => {
        try { return { policy: saLoadSeatRoles(path), source: 'yaml' as const }; }
        catch (error) { return { policy: legacySeatRoles(), source: 'legacy' as const, error: String(error).slice(0, 200) }; }
      };
      const loadValid = loadFromPath(validRolesPath);

      expect(liveIsCoordinatorSeat('TC', { loadSeatRoles: loadValid })).toBe(true);
      expect(liveIsCoordinatorSeat('OP', { loadSeatRoles: loadValid })).toBe(true);
      expect(liveIsCoordinatorSeat('MK', { loadSeatRoles: loadValid })).toBe(true);
      expect(liveIsCoordinatorSeat('SEAT-A', { loadSeatRoles: loadValid })).toBe(false);

      for (const coordSeat of ['TC', 'OP']) {
        const logs: Array<{ event: string; data?: Record<string, unknown> }> = [];
        let scheduled = 0;
        const mounted = mountSeatWorkPull({
          seat: coordSeat,
          loadSeatRoles: loadValid,
          busy: () => false,
          personTurnStarted: () => true,
          enqueueNotice: () => {},
          injectKey: () => {},
          queueWake: SENTINEL,
          pullDeps: { pull: () => ({ kind: 'no-work', evidence: 'none' }) },
          schedule: () => { scheduled += 1; return () => {}; },
          log: (event, data) => { logs.push({ event, data }); },
        });
        expect(mounted).toBeNull();
        expect(scheduled).toBe(0);
        expect(logs).toEqual([{ event: 'work-pull.skipped', data: { seat: coordSeat, reason: 'coordinator-seat' } }]);
      }

      // kind=hand seat still mounts and schedules normally.
      const handLogs: Array<{ event: string; data?: Record<string, unknown> }> = [];
      let handScheduled = 0;
      const handMounted = mountSeatWorkPull({
        seat: 'SEAT-A',
        loadSeatRoles: loadValid,
        busy: () => false,
        personTurnStarted: () => true,
        enqueueNotice: () => {},
        injectKey: () => {},
        queueWake: SENTINEL,
        pullDeps: { pull: () => ({ kind: 'no-work', evidence: 'none' }) },
        schedule: () => { handScheduled += 1; return () => {}; },
        log: (event, data) => { handLogs.push({ event, data }); },
      });
      expect(handMounted).not.toBeNull();
      expect(handScheduled).toBe(1);
      expect(handLogs).toEqual([]);

      // Real missing seat-roles.yaml hits legacy fallback with error -> liveIsCoordinatorSeat emits onReadError and mount logs work-pull.coordinator-check-failed.
      const missingRolesPath = join(tmpDir, 'missing-seat-roles.yaml');
      const loadMissing = loadFromPath(missingRolesPath);
      let observedMissingError: unknown;
      expect(liveIsCoordinatorSeat('TC', {
        loadSeatRoles: loadMissing,
        onReadError: (error) => { observedMissingError = error; },
      })).toBe(false);
      expect(String(observedMissingError)).toContain('seat-roles policy missing:');

      const missingLogs: Array<{ event: string; data?: Record<string, unknown> }> = [];
      let missingScheduled = 0;
      const mountedOnMissing = mountSeatWorkPull({
        seat: 'TC',
        loadSeatRoles: loadMissing,
        busy: () => false,
        personTurnStarted: () => true,
        enqueueNotice: () => {},
        injectKey: () => {},
        queueWake: SENTINEL,
        pullDeps: { pull: () => ({ kind: 'no-work', evidence: 'none' }) },
        schedule: () => { missingScheduled += 1; return () => {}; },
        log: (event, data) => { missingLogs.push({ event, data }); },
      });
      expect(mountedOnMissing).not.toBeNull();
      expect(missingScheduled).toBe(1);
      expect(missingLogs).toHaveLength(1);
      expect(missingLogs[0]?.event).toBe('work-pull.coordinator-check-failed');
      expect(missingLogs[0]?.data?.seat).toBe('TC');
      expect(String(missingLogs[0]?.data?.error)).toContain('seat-roles policy missing:');

      // Real malformed YAML seat-roles.yaml also emits work-pull.coordinator-check-failed through legacy fallback error.
      const brokenRolesPath = join(tmpDir, 'broken-seat-roles.yaml');
      writeFileSync(brokenRolesPath, 'version: [unclosed\n');
      const brokenLogs: Array<{ event: string; data?: Record<string, unknown> }> = [];
      const mountedOnBroken = mountSeatWorkPull({
        seat: 'OP',
        loadSeatRoles: loadFromPath(brokenRolesPath),
        busy: () => false,
        personTurnStarted: () => true,
        enqueueNotice: () => {},
        injectKey: () => {},
        queueWake: SENTINEL,
        pullDeps: { pull: () => ({ kind: 'no-work', evidence: 'none' }) },
        schedule: () => () => {},
        log: (event, data) => { brokenLogs.push({ event, data }); },
      });
      expect(mountedOnBroken).not.toBeNull();
      expect(brokenLogs).toHaveLength(1);
      expect(brokenLogs[0]?.event).toBe('work-pull.coordinator-check-failed');
      expect(brokenLogs[0]?.data?.seat).toBe('OP');
      expect(String(brokenLogs[0]?.data?.error ?? '').trim()).not.toBe('');

      // Direct loader throw is also caught and logged as work-pull.coordinator-check-failed.
      const throwLogs: Array<{ event: string; data?: Record<string, unknown> }> = [];
      let observedThrowError: unknown;
      expect(liveIsCoordinatorSeat('TC', {
        loadSeatRoles: () => { throw new Error('boom-roles-io'); },
        onReadError: (error) => { observedThrowError = error; },
      })).toBe(false);
      expect((observedThrowError as Error).message).toBe('boom-roles-io');
      const mountedOnThrow = mountSeatWorkPull({
        seat: 'TC',
        loadSeatRoles: () => { throw new Error('boom-roles-io'); },
        busy: () => false,
        personTurnStarted: () => true,
        enqueueNotice: () => {},
        injectKey: () => {},
        queueWake: SENTINEL,
        pullDeps: { pull: () => ({ kind: 'no-work', evidence: 'none' }) },
        schedule: () => () => {},
        log: (event, data) => { throwLogs.push({ event, data }); },
      });
      expect(mountedOnThrow).not.toBeNull();
      expect(throwLogs).toEqual([{ event: 'work-pull.coordinator-check-failed', data: { seat: 'TC', error: 'boom-roles-io' } }]);

      // Default un-injected path uses liveSeatRoles() against shipped seat-roles.yaml and emits identical skip receipts across mounts.
      expect(liveIsCoordinatorSeat('TC')).toBe(true);
      expect(liveIsCoordinatorSeat('OP')).toBe(true);
      expect(liveIsCoordinatorSeat('MK')).toBe(true);

      const defaultLogsFirst: Array<{ event: string; data?: Record<string, unknown> }> = [];
      const mountedDefaultFirst = mountSeatWorkPull({
        seat: 'TC',
        busy: () => false,
        personTurnStarted: () => true,
        enqueueNotice: () => {},
        injectKey: () => {},
        queueWake: SENTINEL,
        pullDeps: { pull: () => ({ kind: 'no-work', evidence: 'none' }) },
        schedule: () => () => {},
        log: (event, data) => { defaultLogsFirst.push({ event, data }); },
      });
      expect(mountedDefaultFirst).toBeNull();
      expect(defaultLogsFirst).toEqual([{ event: 'work-pull.skipped', data: { seat: 'TC', reason: 'coordinator-seat' } }]);

      const defaultLogsAfterRestart: Array<{ event: string; data?: Record<string, unknown> }> = [];
      const mountedDefaultRestart = mountSeatWorkPull({
        seat: 'TC',
        busy: () => false,
        personTurnStarted: () => true,
        enqueueNotice: () => {},
        injectKey: () => {},
        queueWake: SENTINEL,
        pullDeps: { pull: () => ({ kind: 'no-work', evidence: 'none' }) },
        schedule: () => () => {},
        log: (event, data) => { defaultLogsAfterRestart.push({ event, data }); },
      });
      expect(mountedDefaultRestart).toBeNull();
      expect(defaultLogsAfterRestart).toEqual(defaultLogsFirst);

      // Default-path MK (coordinator with pool=true) is skipped as coordinator-seat.
      const mkLogs: Array<{ event: string; data?: Record<string, unknown> }> = [];
      let mkScheduled = 0;
      const mountedMk = mountSeatWorkPull({
        seat: 'MK',
        busy: () => false,
        personTurnStarted: () => true,
        enqueueNotice: () => {},
        injectKey: () => {},
        queueWake: SENTINEL,
        pullDeps: { pull: () => ({ kind: 'no-work', evidence: 'none' }) },
        schedule: () => { mkScheduled += 1; return () => {}; },
        log: (event, data) => { mkLogs.push({ event, data }); },
      });
      expect(mountedMk).toBeNull();
      expect(mkScheduled).toBe(0);
      expect(mkLogs).toEqual([{ event: 'work-pull.skipped', data: { seat: 'MK', reason: 'coordinator-seat' } }]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
