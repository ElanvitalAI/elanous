// WORKER-UNIFY-E2E-ONE-REGISTRY — 테스트 우주 시나리오:
// 1. 작업자 4종(eln·shell·pod·mission) 등록 → Nexus WorkerRegistryStore 단일 투영(독자 상태 0) →
//    els 탭 한 목록 조회 → 같은 stop 문으로 중지 → 완료 이벤트 한 형식 수신.
// 2. els core pane 생성·상태 변화 → els-report → Nexus /v1/workers 등록·갱신 + watch 사건 1건 + 하이브리드 자리 배지.
// 3. 실패 경로 3종 필수 검증: 레지스트리 읽기 실패 주입 · 등록/갱신 쓰기 실패 주입 · 4종 동시 상태 변경 주입.
import { describe, expect, test } from 'bun:test';
import { createRouteElsWorkerReporter, createStoreElsWorkerReporter } from '../nexus/worker-registry/els-report.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createElsCore, type ElsPty } from './core.js';
import { emptyJournal, type SpaceJournal } from './space.js';
import {
  createUnifiedWorkerRegistry,
  WORKER_COMPLETION_OUTCOMES,
  WORKER_SOURCE_KINDS,
  type UnifiedWorker,
  type WorkerCompletionEvent,
  type WorkerCompletionOutcome,
  type WorkerSourceKind,
} from './worker-registry.js';

const FIXED = new Date('2026-11-24T00:00:00.000Z');

/** 4종 fake — 장치별 어댑터 자리(els 원장·ShellRegistry·Pod Job·agent-mission)를 대신한다. */
const makeFake = (kind: WorkerSourceKind, suffix = ''): {
  worker: UnifiedWorker;
  stops: string[];
  complete: (outcome: WorkerCompletionOutcome, reason?: string | null) => void;
} => {
  const stops: string[] = [];
  let emit: ((outcome: WorkerCompletionOutcome, reason: string | null) => void) | undefined;
  const worker: UnifiedWorker = {
    id: `${kind}-f${suffix || 1}`,
    kind,
    title: `${kind} fake`,
    host: kind === 'pod' || kind === 'mission' ? 'sim-host-a' : null,
    ...(kind === 'pod' ? { place: { runtime: 'pod' as const } } : {}),
    state: 'working',
    stop: (reason?: string) => { stops.push(reason ?? ''); },
    onCompletion: (cb) => {
      emit = cb;
      return { dispose: () => { emit = undefined; } };
    },
  };
  return { worker, stops, complete: (outcome, reason = null) => emit?.(outcome, reason) };
};

function makeTestPty(id: string, exitInfo?: { code: number | null; reason: string }) {
  let alive = true;
  const exits: Array<() => void> = [];
  const pty: ElsPty = {
    id,
    isAlive: () => alive,
    write: () => {},
    writeAll: async () => {},
    bracketedPasteEnabled: () => true,
    renderScreen: async () => `${id} ready\n`,
    onExit: (cb) => { exits.push(cb); },
    ...(exitInfo ? { exitInfo: () => exitInfo } : {}),
    kill: () => { alive = false; },
  };
  return {
    pty,
    triggerExit: () => { alive = false; for (const cb of exits) cb(); },
  };
}

describe('WORKER-UNIFY 0.3.35 — 한 레지스트리 (eln·shell·pod·mission)', () => {
  test('어휘: 장치 6종(browser 포함) + 완료 결과 3종', () => {
    expect(WORKER_SOURCE_KINDS).toEqual(['eln', 'shell', 'pod', 'mission', 'script', 'browser']);
    expect(WORKER_COMPLETION_OUTCOMES).toEqual(['done', 'failed', 'stopped']);
  });

  test('한 목록: 6종 fake 등록 → list() 한 배열 (els 탭)', () => {
    const reg = createUnifiedWorkerRegistry({ now: () => FIXED });
    for (const kind of WORKER_SOURCE_KINDS) reg.register(makeFake(kind).worker);
    const rows = reg.list();
    expect(rows).toHaveLength(6);
    expect(rows.map((row) => row.kind).sort()).toEqual(['browser', 'eln', 'mission', 'pod', 'script', 'shell']);
    expect(rows.map((row) => row.id).sort()).toEqual(['browser-f1', 'eln-f1', 'mission-f1', 'pod-f1', 'script-f1', 'shell-f1']);
    const podRow = rows.find((row) => row.id === 'pod-f1');
    expect(podRow).toEqual({ id: 'pod-f1', kind: 'pod', title: 'pod fake', host: 'sim-host-a', place: { runtime: 'pod' }, state: 'working' });
    expect(reg.size()).toBe(6);
  });

  test('등록 계약: 빈 id·어휘 밖 kind·같은 id 재등록 거부 (fail closed)', () => {
    const reg = createUnifiedWorkerRegistry();
    const shell = makeFake('shell');
    expect(() => reg.register({ ...shell.worker, id: '' })).toThrow();
    reg.register(shell.worker);
    expect(() => reg.register(makeFake('shell', '2').worker)).not.toThrow();
    expect(() => reg.register(makeFake('pod', '3').worker)).not.toThrow();
    expect(() => reg.register({ ...shell.worker, id: 'again', kind: 'daemon' as WorkerSourceKind })).toThrow();
    expect(() => reg.register({ ...shell.worker, id: shell.worker.id })).toThrow();
  });

  test('stop 한 문: 4종 어느 것이든 같은 stop(id, reason) 문으로', () => {
    const reg = createUnifiedWorkerRegistry({ now: () => FIXED });
    const fakes = WORKER_SOURCE_KINDS.map((kind) => makeFake(kind));
    for (const fake of fakes) reg.register(fake.worker);
    const events: WorkerCompletionEvent[] = [];
    reg.onCompletion((event) => events.push(event));
    expect(reg.stop('shell-f1', 'OP 지시')).toBe(true);
    expect(reg.stop('pod-f1', '예산 초과')).toBe(true);
    expect(fakes[1]!.stops).toEqual(['OP 지시']);
    expect(fakes[2]!.stops).toEqual(['예산 초과']);
    expect(fakes[0]!.stops).toEqual([]);
    expect(reg.stop('없는-아이디')).toBe(false);
    expect(events.map((event) => [event.workerId, event.outcome, event.reason])).toEqual([
      ['shell-f1', 'stopped', 'OP 지시'],
      ['pod-f1', 'stopped', '예산 초과'],
    ]);
  });

  test('완료 이벤트 한 형식: eln done · mission failed · stop stopped 모두 같은 꼴', () => {
    const reg = createUnifiedWorkerRegistry({ now: () => FIXED });
    const fakes = WORKER_SOURCE_KINDS.map((kind) => makeFake(kind));
    for (const fake of fakes) reg.register(fake.worker);
    const events: WorkerCompletionEvent[] = [];
    const unsub = reg.onCompletion((event) => events.push(event));
    fakes[0]!.complete('done');
    fakes[3]!.complete('failed', 'engine fault');
    reg.stop('shell-f1', 'OP 멈춤');
    fakes[2]!.complete('stopped');
    const keysOf = (event: WorkerCompletionEvent) => Object.keys(event).sort().join(',');
    expect(new Set(events.map(keysOf))).toEqual(new Set([['at', 'kind', 'outcome', 'reason', 'workerId'].join(',')]));
    expect(events).toEqual([
      { workerId: 'eln-f1', kind: 'eln', outcome: 'done', reason: null, at: FIXED.toISOString() },
      { workerId: 'mission-f1', kind: 'mission', outcome: 'failed', reason: 'engine fault', at: FIXED.toISOString() },
      { workerId: 'shell-f1', kind: 'shell', outcome: 'stopped', reason: 'OP 멈춤', at: FIXED.toISOString() },
      { workerId: 'pod-f1', kind: 'pod', outcome: 'stopped', reason: null, at: FIXED.toISOString() },
    ]);
    unsub.dispose();
    fakes[0]!.complete('done');
    expect(events).toHaveLength(4);
  });

  test('shared row without a local stop handle is not reported stopped', () => {
    const store = new WorkerRegistryStore(':memory:');
    const reg = createUnifiedWorkerRegistry({ store });
    try {
      store.registerWorker({ id: 'remote-child', kind: 'pane-agent', desiredState: 'working' });
      expect(reg.stop('remote-child')).toBe(false);
      expect(store.getWorker('remote-child')?.actualState).toBe('working');
    } finally {
      reg.dispose();
      store.close();
    }
  });

  test('dispose: 정리 뒤 목록 비움 · stop 거짓', () => {
    const reg = createUnifiedWorkerRegistry();
    const fake = makeFake('mission');
    reg.register(fake.worker);
    reg.dispose();
    expect(reg.list()).toEqual([]);
    expect(reg.size()).toBe(0);
    expect(reg.stop('mission-f1')).toBe(false);
    expect(fake.stops).toEqual([]);
  });
});

describe('WORKER-UNIFY-E2E-ONE-REGISTRY — Nexus 단일 원장 결선 · els-report · 배지 · 실패 경로 3종', () => {
  test('els pane 생성 → Nexus /v1/workers 등록 + watch 사건 1건 + 상태 변화 + 하이브리드 자리 배지 + 독자 상태 0', () => {
    const store = new WorkerRegistryStore(':memory:', () => FIXED);
    try {
      let journal: SpaceJournal = emptyJournal();
      const spawnedPtys: Array<ReturnType<typeof makeTestPty>> = [];
      const core = createElsCore({
        load: () => journal,
        save: (next) => { journal = next; },
        spawn: () => {
          const p = makeTestPty(`pty-${spawnedPtys.length + 1}`, { code: 0, reason: 'exit code 0' });
          spawnedPtys.push(p);
          return p.pty;
        },
        workerReporter: createRouteElsWorkerReporter(store, { identity: 'hq-control', ownerIdentity: 'HAND-HYBRID' }),
        isCwdDirectory: async () => true,
      });

      const created = core.newPane({ ws: 'FED', cwd: '/tmp', command: ['eln'], title: 'HAND-HYBRID', ownerSeat: 'HAND-HYBRID' });
      expect(created.exitCode).toBe(0);
      const { pane: paneId } = JSON.parse(created.message) as { pane: string };

      // 1) Nexus 원장 등록 + watch 'registered' 사건 1건 확인
      const workerId = `worker-${paneId}`;
      const watchAfterSpawn = store.eventsSince(0);
      expect(watchAfterSpawn).toHaveLength(1);
      expect(watchAfterSpawn[0]).toMatchObject({ workerId, type: 'registered', paneId });

      // 2) UnifiedWorkerRegistry 가 독자 상태 없이 Nexus 원장을 그대로 투영
      const reg = createUnifiedWorkerRegistry({ store, now: () => FIXED });
      expect(reg.list()).toHaveLength(1);
      expect(reg.list()[0]).toMatchObject({ id: workerId, kind: 'eln', title: 'HAND-HYBRID', state: 'working' });
      expect(reg.badgeFor?.(workerId)).toEqual({ state: 'working', stalled: false, needsApproval: false, label: '[▶ working]' });

      // 3) agentEvent 로 승인 대기 전이 → Nexus 원장 갱신 + 하이브리드 자리 배지 표시
      const evRes = core.agentEvent(paneId, {
        op: 'event', v: 1, ws: 'FED', pane: paneId, sid: `sid-${paneId}`, seq: 1, at: FIXED.getTime(),
        event: { kind: 'state', state: 'blocked', message: 'approval required' },
      });
      expect(evRes.exitCode).toBe(0);
      expect(store.getWorker(workerId)?.actualState).toBe('needs-approval');
      expect(reg.list()[0]?.state).toBe('needs-approval');
      expect(reg.badgeFor?.(workerId)).toEqual({ state: 'needs-approval', stalled: false, needsApproval: true, label: '[? needs-approval]' });

      // 4) PTY 종료 → Nexus 원장 done 갱신 + watch 사건 기록
      spawnedPtys[0]!.triggerExit();
      expect(store.getWorker(workerId)?.actualState).toBe('done');
      const stateEvents = store.eventsSince(0).filter((e) => e.type === 'state');
      expect(stateEvents.map((e) => `${e.fromState}->${e.toState}`)).toEqual(['working->needs-approval', 'needs-approval->done']);
    } finally {
      store.close();
    }
  });

  test('실패 경로 1: 레지스트리 읽기 실패 주입 → 조회 실패가 출력(예외)으로 관측 (독자 캐시 0)', () => {
    const store = new WorkerRegistryStore(':memory:', () => FIXED);
    const reg = createUnifiedWorkerRegistry({ store, now: () => FIXED, autoRegisterHosts: true });
    reg.register(makeFake('eln').worker);
    expect(reg.list()).toHaveLength(1);
    store.close();
    expect(() => reg.list()).toThrow();
  });

  test('실패 경로 2: 등록·갱신 쓰기 실패 주입 → els-report 오류 훅과 레지스트리 쓰기 예외가 관측', () => {
    const reportErrors: Array<{ op: 'spawn' | 'state'; paneId: string; message: string }> = [];
    let journal: SpaceJournal = emptyJournal();
    const core = createElsCore({
      load: () => journal,
      save: (next) => { journal = next; },
      spawn: () => makeTestPty('pty-fail').pty,
      workerReporter: {
        reportSpawn: () => { throw new Error('injected-nexus-spawn-write-failure'); },
        reportState: () => { throw new Error('injected-nexus-state-write-failure'); },
      },
      onWorkerReportError: (op, paneId, error) => {
        reportErrors.push({ op, paneId, message: error.message });
      },
      isCwdDirectory: async () => true,
    });
    const created = core.newPane({ ws: 'FED', cwd: '/tmp', command: ['eln'], title: 'FAIL-WRITE' });
    expect(created.exitCode).toBe(0);
    const { pane: paneId } = JSON.parse(created.message) as { pane: string };
    core.agentEvent(paneId, {
      op: 'event', v: 1, ws: 'FED', pane: paneId, sid: `sid-${paneId}`, seq: 1, at: FIXED.getTime(),
      event: { kind: 'state', state: 'idle' },
    });
    expect(reportErrors).toEqual([
      { op: 'spawn', paneId, message: 'injected-nexus-spawn-write-failure' },
      { op: 'state', paneId, message: 'injected-nexus-state-write-failure' },
    ]);

    const closedStore = new WorkerRegistryStore(':memory:', () => FIXED);
    const reg = createUnifiedWorkerRegistry({ store: closedStore, now: () => FIXED, autoRegisterHosts: true });
    closedStore.close();
    expect(() => reg.register(makeFake('shell').worker)).toThrow();
  });

  test('실패 경로 3: 4종 동시 상태 변경 주입 → 각 등록·갱신 watch 사건과 완료 이벤트 모두 관측', async () => {
    const store = new WorkerRegistryStore(':memory:', () => FIXED);
    try {
      const reg = createUnifiedWorkerRegistry({ store, now: () => FIXED, autoRegisterHosts: true });
      const reporter = createStoreElsWorkerReporter(store);
      expect(typeof reporter.reportSpawn).toBe('function');

      const fakes = WORKER_SOURCE_KINDS.map((kind) => makeFake(kind, 'c'));
      for (const fake of fakes) reg.register(fake.worker);

      const completions: WorkerCompletionEvent[] = [];
      reg.onCompletion((ev) => completions.push(ev));

      await Promise.all([
        Promise.resolve().then(() => { reg.updateState?.('eln-fc', 'needs-approval'); fakes[0]!.complete('done', 'eln ok'); }),
        Promise.resolve().then(() => { reg.updateState?.('shell-fc', 'idle'); reg.stop('shell-fc', 'concurrent stop'); }),
        Promise.resolve().then(() => { reg.updateState?.('pod-fc', 'stalled'); fakes[2]!.complete('failed', 'pod oom'); }),
        Promise.resolve().then(() => { reg.updateState?.('mission-fc', 'idle'); fakes[3]!.complete('done', 'mission ok'); }),
        Promise.resolve().then(() => { reg.updateState?.('script-fc', 'idle'); fakes[4]!.complete('done', 'script ok'); }),
        Promise.resolve().then(() => { reg.updateState?.('browser-fc', 'idle'); fakes[5]!.complete('done', 'browser ok'); }),
      ]);

      const watch = reg.watchEvents?.(0) ?? [];
      const registeredIds = new Set(watch.filter((e) => e.type === 'registered').map((e) => e.workerId));
      const updatedIds = new Set(watch.filter((e) => e.type === 'state').map((e) => e.workerId));
      expect([...registeredIds].sort()).toEqual(['browser-fc', 'eln-fc', 'mission-fc', 'pod-fc', 'script-fc', 'shell-fc']);
      expect([...updatedIds].sort()).toEqual(['browser-fc', 'eln-fc', 'mission-fc', 'pod-fc', 'script-fc', 'shell-fc']);
      expect(completions).toHaveLength(6);
      expect(completions.map((c) => `${c.kind}:${c.outcome}`).sort()).toEqual([
        'browser:done',
        'eln:done',
        'mission:done',
        'pod:failed',
        'script:done',
        'shell:stopped',
      ]);
      expect(reg.list().map((r) => `${r.id}:${r.state}`).sort()).toEqual([
        'browser-fc:done',
        'eln-fc:done',
        'mission-fc:done',
        'pod-fc:failed',
        'script-fc:done',
        'shell-fc:failed',
      ]);
    } finally {
      store.close();
    }
  });
});
