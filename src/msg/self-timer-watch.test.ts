// ── 셀프 타이머·감시 시험 — 가짜 시계·가짜 gh·가짜 우편 (ELN-SELF-TIMER-WATCH · I3) ──
// 발화·만료(시끄럽게)·중복 합침·원장 묶임 필수·지평·백오프·틱·탐침 오류. 벽시계 단언 0 · 숫자는 모듈 상수로(NUMGUARD).
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommitmentLedger } from '../commitment/ledger.js';
import {
  recordHostReadinessHeartbeat, recordWorldEvents, resetResourceLedgerCache, resourceLedgerPath,
} from '../resource-ledger/resource-ledger.js';
import {
  SELF_TIMER_BACKOFF_FACTOR, SELF_TIMER_EVENTS, SELF_TIMER_MAX_HORIZON_MS, SELF_TIMER_POLL_MAX_MS, SELF_TIMER_POLL_MIN_MS,
  armWaker, defaultWaitProbes, evaluateWaker, formatWaitCondition, listWakers, measurePredicate, nextBackoff,
  parseDuration, parseWaitCondition, retireStaleWaker, reviewResultFileArrived, tickWakers, watchWaker, parentAliveProbe,
  WakerBindingError, WakerHorizonError, type SelfTimerDeps, type WaitProbes,
} from './self-timer-watch.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const BASE = Date.parse('2026-11-17T09:00:00.000Z');

function harness(probeOverrides: Partial<WaitProbes> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'self-timer-'));
  roots.push(root);
  let nowMs = BASE;
  let wid = 0;
  let cid = 0;
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const notices: { seat: string; body: string }[] = [];
  const sleeps: number[] = [];
  const calls: string[] = [];
  const now = () => new Date(nowMs);
  const emit = (_c: string, event: string, data: Record<string, unknown>) => { events.push({ event, data }); };
  const ledger = new CommitmentLedger({ root: join(root, 'ledger'), now, newId: () => `c-${++cid}`, emit });
  const probes: WaitProbes = {
    prMerged: async (pr) => { calls.push(`pr:${pr}`); return false; },
    reviewArrived: async (pr) => { calls.push(`review:${pr}`); return false; },
    mailReplied: async (m) => { calls.push(`mail:${m}`); return false; },
    fileExists: async (p) => { calls.push(`file:${p}`); return false; },
    ...probeOverrides,
  };
  const deps: SelfTimerDeps = {
    root: join(root, 'wakers'), ledger, now, emit, probes,
    newId: () => `w-${++wid}`,
    sleep: async (ms) => { sleeps.push(ms); nowMs += ms; },
    postNotice: async (seat, body) => { notices.push({ seat, body }); return notices.length; },
    pid: 4242,
    isPidAlive: () => false,
  };
  const entry = ledger.add({ seat: 'TC', sessionId: 's1', text: '#38049 착지 확인 후 보고', evidence: '다음 스텝: #38049 착지 확인 후 보고.' }).entry;
  return { root, deps, ledger, entry, events, notices, sleeps, calls, advance: (ms: number) => { nowMs += ms; }, nowMs: () => nowMs };
}

describe('조건 문법', () => {
  test('다섯 꼴 해석 ⊕ 정규형', () => {
    expect(formatWaitCondition(parseWaitCondition('time:30m'))).toBe('time:30m');
    expect(formatWaitCondition(parseWaitCondition('time:2h'))).toBe('time:2h');
    expect(parseWaitCondition('pr-merged:#38049')).toEqual({ kind: 'pr-merged', pr: 38049 });
    expect(parseWaitCondition('review:38050')).toEqual({ kind: 'review', pr: 38050 });
    expect(parseWaitCondition('mail-reply:4123')).toEqual({ kind: 'mail-reply', message: 4123 });
    expect(parseWaitCondition('file:out/receipt.json', '/w')).toEqual({ kind: 'file', path: '/w/out/receipt.json' });
  });
  test('틀린 꼴은 거부', () => {
    for (const bad of ['30m', 'time:', 'time:0m', 'time:soon', 'pr-merged:abc', 'nope:1', 'file:']) expect(() => parseWaitCondition(bad)).toThrow();
    expect(() => parseDuration('-5m')).toThrow();
  });
});

describe('event-driven job conditions', () => {
  test('an atomic terminal update wakes the real watcher and closes only a successful commitment', async () => {
    for (const status of ['done', 'failed'] as const) {
      const h = harness();
      const jobRoot = join(h.root, 'desk');
      const dir = join(jobRoot, 'jobs'); mkdirSync(dir, { recursive: true });
      const path = join(dir, 'j.json');
      writeFileSync(path, JSON.stringify({ key: 'j', status: 'running' }));
      expect(formatWaitCondition(parseWaitCondition('job:j'))).toBe('job:j');
      expect(() => parseWaitCondition('job:../bad')).toThrow();
      const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'job:j', autoClose: true }, h.deps);
      const waiting = watchWaker('TC', waker.id, { ...h.deps, jobRoot });
      setTimeout(() => {
        const temp = join(dir, 'next');
        writeFileSync(temp, JSON.stringify({ key: 'j', status, result: { rc: status === 'done' ? 0 : 1 } }));
        renameSync(temp, path);
      }, 30);
      const result = await waiting;
      expect(result.outcome).toBe('fired');
      expect(h.notices.at(-1)?.body).toContain(`job j: ${status}`);
      expect(h.ledger.get('TC', h.entry.id)?.status === 'done').toBe(status === 'done');
    }
  }, 5000);

  test('job timeout expires rather than extending or reporting success', async () => {
    const h = harness();
    const jobRoot = join(h.root, 'desk');
    const dir = join(jobRoot, 'jobs'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'j.json'), JSON.stringify({ key: 'j', status: 'running' }));
    const deps = { ...h.deps, jobRoot, now: () => new Date() };
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'job:j', withinMs: 100, autoClose: true }, deps);
    const result = await watchWaker('TC', waker.id, deps);
    expect(result.outcome).toBe('expired');
    expect(h.ledger.get('TC', h.entry.id)?.status).not.toBe('done');
    expect(h.notices.at(-1)?.body).toContain('expired');
  }, 5000);
});

describe('원장 묶임 필수', () => {
  test('없는 원장 항목 = 거부', () => {
    const h = harness();
    expect(() => armWaker({ seat: 'TC', commitmentId: 'c-none', condition: 'time:10m' }, h.deps)).toThrow(WakerBindingError);
    expect(listWakers('TC', h.deps)).toEqual([]);
  });
  test('닫힌(done) 항목 = 거부', () => {
    const h = harness();
    h.ledger.markDone('TC', h.entry.id, 'receipt');
    expect(() => armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'time:10m' }, h.deps)).toThrow(WakerBindingError);
  });
  test('걸면 원장 항목에 깨우개 참조가 붙는다', () => {
    const h = harness();
    const { waker, merged } = armWaker({ seat: 'tc', commitmentId: h.entry.id, condition: 'pr-merged:38049' }, h.deps);
    expect(merged).toBe(false);
    expect(h.ledger.get('TC', h.entry.id)!.wakers.map(w => [w.wakerId, w.condition])).toEqual([[waker.id, 'pr-merged:38049']]);
    expect(h.events.map(e => e.event)).toContain(SELF_TIMER_EVENTS.armed);
  });
});

describe('최대 지평', () => {
  test('기본 지평 = 최대 지평', () => {
    const h = harness();
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:1' }, h.deps);
    expect(Date.parse(waker.deadlineAt) - Date.parse(waker.armedAt)).toBe(SELF_TIMER_MAX_HORIZON_MS);
  });
  test('--within 이 최대 지평보다 길면 거부 · time 이 지평 밖이면 거부', () => {
    const h = harness();
    expect(() => armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:1', withinMs: SELF_TIMER_MAX_HORIZON_MS + 1 }, h.deps)).toThrow(WakerHorizonError);
    expect(() => armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: `time:${SELF_TIMER_MAX_HORIZON_MS / 60_000 + 1}m` }, h.deps)).toThrow(WakerHorizonError);
  });
});

describe('중복 합침', () => {
  test('같은 항목·같은 조건 = 하나 · 다른 조건 = 따로', () => {
    const h = harness();
    const a = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:38049' }, h.deps);
    const b = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:#38049' }, h.deps);
    expect(b.merged).toBe(true);
    expect(b.waker.id).toBe(a.waker.id);
    expect(h.events.map(e => e.event)).toContain(SELF_TIMER_EVENTS.merged);
    const c = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'review:38049' }, h.deps);
    expect(c.waker.id).not.toBe(a.waker.id);
    expect(listWakers('TC', h.deps)).toHaveLength(2);
    expect(h.ledger.get('TC', h.entry.id)!.wakers).toHaveLength(2);
  });
  test('다른 살아 있는 프로세스가 지켜보는 깨우개는 두 번째 루프를 안 돈다', async () => {
    const h = harness();
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:7' }, h.deps);
    await watchWaker('TC', waker.id, { ...h.deps, probes: { ...h.deps.probes!, prMerged: async () => { throw new Error('stop-first-loop'); } }, sleep: async () => { throw new Error('halt'); } }).catch(() => undefined);
    const second = await watchWaker('TC', waker.id, { ...h.deps, pid: 9999, isPidAlive: (pid) => pid === 4242 });
    expect(second.outcome).toBe('watched-elsewhere');
    expect(h.notices).toEqual([]);
  });
});

describe('발화', () => {
  test('PR 머지 — 세 번째 점검에 발화 · notice 1통 · 원장은 열린 채(자동 닫기 0)', async () => {
    let n = 0;
    const h = harness({ prMerged: async () => ++n >= 3 });
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:38049' }, h.deps);
    const result = await watchWaker('TC', waker.id, h.deps);
    expect(result.outcome).toBe('fired');
    expect(result.waker).toMatchObject({ status: 'fired', checks: 3, noticeMessageId: 1 });
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]!.seat).toBe('TC');
    expect(h.notices[0]!.body).toContain('pr-merged:38049');
    expect(h.notices[0]!.body).toContain(h.entry.text);
    expect(h.ledger.get('TC', h.entry.id)!.status).toBe('open');
    expect(h.events.map(e => e.event)).toContain(SELF_TIMER_EVENTS.fired);
  });

  test('시간 — 탐침 없이 발화 시각에 발화 · 백오프가 발화 시각을 넘지 않는다', async () => {
    const h = harness();
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'time:10m' }, h.deps);
    const result = await watchWaker('TC', waker.id, h.deps);
    expect(result.outcome).toBe('fired');
    expect(h.nowMs()).toBe(Date.parse(waker.fireAt!));
    expect(h.calls).toEqual([]);
  });

  test('우편 회신 — 가짜 우편 저장소', async () => {
    const replies = new Map<number, number>([[4123, 0]]);
    const fakeStore = { listReplies: (id: number) => Array.from({ length: replies.get(id) ?? 0 }) };
    const h = harness({ mailReplied: async (id) => fakeStore.listReplies(id).length > 0 });
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'mail-reply:4123' }, h.deps);
    expect((await evaluateWaker('TC', waker.id, h.deps)).outcome).toBe('pending');
    replies.set(4123, 1);
    expect((await evaluateWaker('TC', waker.id, h.deps)).outcome).toBe('fired');
  });

  test('파일 생성 — 실제 파일 시스템', async () => {
    const h = harness({ fileExists: async (p) => (await import('node:fs')).existsSync(p) });
    const target = join(h.root, 'receipt.json');
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: `file:${target}` }, h.deps);
    expect((await evaluateWaker('TC', waker.id, h.deps)).outcome).toBe('pending');
    writeFileSync(target, '{}');
    expect((await evaluateWaker('TC', waker.id, h.deps)).outcome).toBe('fired');
  });

  test('닫힌 깨우개는 다시 재도 아무것도 안 한다', async () => {
    const h = harness({ prMerged: async () => true });
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:1' }, h.deps);
    await evaluateWaker('TC', waker.id, h.deps);
    expect((await evaluateWaker('TC', waker.id, h.deps)).outcome).toBe('closed');
    expect(h.notices).toHaveLength(1);
  });
});

describe('만료는 시끄럽게', () => {
  test.each([
    ['pr-merged:41990', 'pr:41990', 'no merge recorded for PR #41990'],
    ['file:/missing/receipt', 'file:/missing/receipt', `file not found /missing/receipt (host=${hostname()}, checkedAt=${new Date(BASE + 60_000).toISOString()})`],
  ])('expiry reports the single negative probe for %s', async (condition, call, facts) => {
    const h = harness();
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition, withinMs: 60_000 }, h.deps);
    h.advance(60_000);
    expect((await evaluateWaker('TC', waker.id, h.deps)).outcome).toBe('expired');
    expect(h.calls).toEqual([call]);
    expect(h.notices.map(n => n.body.match(/NOT MET · facts: (.*)/)?.[1])).toEqual([facts]);
  });

  test('지평 안에 안 차면 expired notice · 루프는 지평에서 끝난다', async () => {
    const h = harness();
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'review:38050', withinMs: parseDuration('30m') }, h.deps);
    const result = await watchWaker('TC', waker.id, h.deps);
    expect(result.outcome).toBe('expired');
    expect(h.nowMs()).toBe(Date.parse(waker.deadlineAt));
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]!.body).toContain('expired');
    expect(h.notices[0]!.body).toContain('review:38050');
    expect(h.events.map(e => e.event)).toContain(SELF_TIMER_EVENTS.expired);
    expect(h.ledger.get('TC', h.entry.id)!.status).toBe('open');
  });

  test('탐침 오류는 probe-error 로 남고 «아직»으로 본다', async () => {
    const h = harness({ prMerged: async () => { throw new Error('gh: network'); } });
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:1' }, h.deps);
    expect((await evaluateWaker('TC', waker.id, h.deps)).outcome).toBe('pending');
    expect(h.events.map(e => e.event)).toContain(SELF_TIMER_EVENTS.probeError);
  });
});

describe('백오프 · 틱', () => {
  test('간격은 최소에서 두 배씩 · 상한에서 멈춘다', async () => {
    const h = harness();
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:1' }, h.deps);
    await watchWaker('TC', waker.id, h.deps);
    expect(h.sleeps[0]).toBe(SELF_TIMER_POLL_MIN_MS);
    expect(h.sleeps[1]).toBe(SELF_TIMER_POLL_MIN_MS * SELF_TIMER_BACKOFF_FACTOR);
    expect(Math.max(...h.sleeps)).toBe(SELF_TIMER_POLL_MAX_MS);
    expect(h.sleeps.reduce((a, b) => a + b, 0)).toBe(SELF_TIMER_MAX_HORIZON_MS);
    expect(nextBackoff(SELF_TIMER_POLL_MAX_MS)).toBe(SELF_TIMER_POLL_MAX_MS);
  });

  test('tick = armed 만 한 번씩 · 루프 없음', async () => {
    const h = harness({ prMerged: async (pr) => pr === 2 });
    armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:1' }, h.deps);
    armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:2' }, h.deps);
    const first = await tickWakers('TC', h.deps);
    expect(first.map(t => t.outcome)).toEqual(['pending', 'fired']);
    expect(h.sleeps).toEqual([]);
    const all = await tickWakers(undefined, h.deps);
    expect(all.map(t => t.outcome)).toEqual(['pending']);
  });
});

describe('리뷰 결과 파일 저장소', () => {
  test('since 뒤 · 그 PR 번호 파일만 도착으로 본다', () => {
    const h = harness();
    const dir = join(h.root, 'review-results');
    mkdirSync(dir, { recursive: true });
    const since = new Date(BASE).toISOString();
    const parse = (text: string) => JSON.parse(text) as { pr?: number };
    const old = join(dir, 'card-38050-aaaaaaaaaaaa.json');
    writeFileSync(old, JSON.stringify({ pr: 38050 }));
    utimesSync(old, new Date(BASE - 1000), new Date(BASE - 1000));
    expect(reviewResultFileArrived(dir, 38050, since, parse)).toBe(false);
    const other = join(dir, 'card-38051-bbbbbbbbbbbb.json');
    writeFileSync(other, JSON.stringify({ pr: 38051 }));
    utimesSync(other, new Date(BASE + 1000), new Date(BASE + 1000));
    expect(reviewResultFileArrived(dir, 38050, since, parse)).toBe(false);
    const fresh = join(dir, 'card-38050-cccccccccccc.json');
    writeFileSync(fresh, JSON.stringify({ pr: 38050 }));
    utimesSync(fresh, new Date(BASE + 1000), new Date(BASE + 1000));
    expect(reviewResultFileArrived(dir, 38050, since, parse)).toBe(true);
  });
});

describe('RAIL30 ⑥ — a blocking watch follows its parent', () => {
  test('parent gone after the second slice → orphaned · the waker stays armed without a watcher pid', async () => {
    const h = harness();
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:38049' }, h.deps);
    let checks = 0;
    const result = await watchWaker('TC', waker.id, { ...h.deps, parentAlive: () => ++checks <= 2 });
    expect(result.outcome).toBe('orphaned');
    expect(result.waker.status).toBe('armed');
    expect(result.waker.watcherPid).toBeUndefined();
    expect(h.sleeps).toEqual([30_000, 30_000]);
    expect(h.events.map((e) => e.event)).toContain('self-timer.orphaned');
  });

  test('parent alive → slices of 30 s until the condition holds (fires as before)', async () => {
    let n = 0;
    const h = harness({ prMerged: async () => ++n >= 2 });
    const { waker } = armWaker({ seat: 'TC', commitmentId: h.entry.id, condition: 'pr-merged:38049' }, h.deps);
    const result = await watchWaker('TC', waker.id, { ...h.deps, parentAlive: () => true });
    expect(result.outcome).toBe('fired');
    expect(h.sleeps.every((ms) => ms <= 30_000)).toBe(true);
  });

  test('production probe: started under pid 1 = no probe · re-parented to 1 = gone', () => {
    expect(parentAliveProbe(1, () => 1)).toBeUndefined();
    let ppid = 7068;
    const probe = parentAliveProbe(7068, () => ppid)!;
    expect(probe()).toBe(true);
    ppid = 1;
    expect(probe()).toBe(false);
  });
});

test('WATCH-KPI-METRIC-COND parses and preserves the outcome threshold', () => {
  const condition = 'kpi:idle_hands_with_ready_cells<=0';
  const parsed = parseWaitCondition(condition);
  expect(parsed).toEqual({ kind: 'kpi', metric: 'idle_hands_with_ready_cells', maximum: 0 });
  expect(formatWaitCondition(parsed)).toBe(condition);
  expect(formatWaitCondition(parseWaitCondition('kpi:latency <= -1.5e-2'))).toBe('kpi:latency<=-0.015');
  for (const invalid of ['kpi:idle>0', 'kpi:idle<=', 'kpi:idle<=NaN', 'kpi:idle<=1e999']) {
    expect(() => parseWaitCondition(invalid)).toThrow('KPI condition must be');
  }
});

describe('WATCH-PREGATE-RECEIPT-STALE-HOST-FALSE-DONE-2: pregate-receipt freshness and host reachability', () => {
  const MIN_MS = 60_000;
  const HOUR_MS = 60 * MIN_MS;

  function writeReceipt(greenDir: string, pr: number, head12: string, host: string, finishedAtMs: number): string {
    const laneDir = join(greenDir, `${pr}-${head12}-${host}`);
    mkdirSync(laneDir, { recursive: true });
    const receiptPath = join(laneDir, 'receipt.json');
    writeFileSync(
      receiptPath,
      JSON.stringify({ pr, head: head12.repeat(3).slice(0, 40), host, finishedAt: new Date(finishedAtMs).toISOString() }),
    );
    const t = new Date(finishedAtMs);
    utimesSync(receiptPath, t, t);
    utimesSync(laneDir, t, t);
    return laneDir;
  }

  test('acceptance matrix: stale-receipt and host-unreachable stay open while fresh reachable satisfies', async () => {
    const root = mkdtempSync(join(tmpdir(), 'watch-pregate-matrix-'));
    roots.push(root);
    const greenDir = join(root, 'PREGATE-GREEN');
    mkdirSync(greenDir, { recursive: true });
    const prevGreenEnv = process.env.ELANOUS_PREGATE_GREEN_DIR;
    process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
    try {
      const armedAtMs = Date.parse('2026-12-08T12:00:00.000Z');
      let nowMs = armedAtMs;
      let seq = 0;
      const notices: { seat: string; body: string }[] = [];
      const ledger = new CommitmentLedger({ root: join(root, 'commitments'), now: () => new Date(nowMs), newId: () => `c-${++seq}` });
      const ledgerFile = resourceLedgerPath(root);
      recordWorldEvents([
        {
          event: 'world-sweep',
          at: new Date(armedAtMs - 10 * MIN_MS).toISOString(),
          by: 'loop:guardian',
          scope: 'sim-host-down',
          ok: false,
          error: 'ssh connect timeout',
          appeared: [],
          gone: [],
          beats: {},
          counts: {},
        },
        {
          event: 'world-actor',
          at: new Date(armedAtMs - 2 * MIN_MS).toISOString(),
          by: 'loop:guardian',
          actor: { id: 'host:sim-host-hb-down', kind: 'host', host: 'sim-host-hb-down', mode: 'owner',
            meta: { readiness: { verdict: 'not-ready', at: new Date(armedAtMs - 2 * MIN_MS).toISOString(), failed: ['ssh'] } } },
        },
        {
          event: 'world-sweep',
          at: new Date(armedAtMs - 5 * MIN_MS).toISOString(),
          by: 'loop:guardian',
          scope: 'sim-host-up',
          ok: true,
          appeared: [],
          gone: [],
          beats: {},
          counts: {},
        },
      ], ledgerFile);
      recordHostReadinessHeartbeat({
        host: 'sim-host-hb-down',
        at: new Date(armedAtMs - 2 * MIN_MS).toISOString(),
        sshAvailable: false,
        maintenance: false,
        gateProtected: false,
        tools: {},
      }, ledgerFile);
      resetResourceLedgerCache();

      const deps: SelfTimerDeps = {
        root: join(root, 'wakers'),
        ledger,
        now: () => new Date(nowMs),
        probes: defaultWaitProbes(root),
        newId: () => `w-${++seq}`,
        postNotice: async (seat, body) => { notices.push({ seat, body }); return notices.length; },
      };

      const staleEntry = ledger.add({ seat: 'TC', sessionId: 's-stale', text: 'stale receipt PR', evidence: 'req' }).entry;
      const unreachEntry = ledger.add({ seat: 'TC', sessionId: 's-unreach', text: 'unreachable sweep host PR', evidence: 'req' }).entry;
      const hbUnreachEntry = ledger.add({ seat: 'TC', sessionId: 's-hb', text: 'unreachable heartbeat host PR', evidence: 'req' }).entry;
      const exactEntry = ledger.add({ seat: 'TC', sessionId: 's-exact', text: 'exact armedAt reachable PR', evidence: 'req' }).entry;

      const staleWaker = armWaker({ seat: 'TC', commitmentId: staleEntry.id, condition: 'pregate-receipt:43001', autoClose: true }, deps).waker;
      const unreachWaker = armWaker({ seat: 'TC', commitmentId: unreachEntry.id, condition: 'pregate-receipt:43002', autoClose: true }, deps).waker;
      const hbUnreachWaker = armWaker({ seat: 'TC', commitmentId: hbUnreachEntry.id, condition: 'pregate-receipt:43003', autoClose: true }, deps).waker;
      const exactWaker = armWaker({ seat: 'TC', commitmentId: exactEntry.id, condition: 'pregate-receipt:43004', autoClose: true }, deps).waker;

      // 1) Receipt 1h older than watch creation (even on a reachable host) -> stale-receipt.
      writeReceipt(greenDir, 43001, 'aaaaaaaaaaaa', 'sim-host-up', armedAtMs - HOUR_MS);
      // 2) Fresh receipt on a host whose latest world-sweep failed -> host-unreachable.
      writeReceipt(greenDir, 43002, 'bbbbbbbbbbbb', 'sim-host-down', armedAtMs + MIN_MS);
      // 3) Fresh receipt on a host with world readiness not-ready and a diagnostic SSH-down heartbeat -> host-unreachable.
      writeReceipt(greenDir, 43003, 'cccccccccccc', 'sim-host-hb-down', armedAtMs + MIN_MS);
      // 4) Fresh receipt at watch creation (armedAt) on a reachable host -> satisfied.
      const exactLane = writeReceipt(greenDir, 43004, 'dddddddddddd', 'sim-host-up', armedAtMs);

      nowMs = armedAtMs + 2 * MIN_MS;
      // The default host readiness probe reads the system clock for heartbeat freshness.
      setSystemTime(new Date(nowMs));

      const stalePred = await measurePredicate('pregate-receipt:43001', { seat: 'TC', sinceIso: staleWaker.armedAt }, deps);
      expect(stalePred).toEqual({ kind: 'not-met', reason: 'stale-receipt', evidence: expect.stringContaining('stale-receipt') });

      const unreachPred = await measurePredicate('pregate-receipt:43002', { seat: 'TC', sinceIso: unreachWaker.armedAt }, deps);
      expect(unreachPred).toEqual({ kind: 'not-met', reason: 'host-unreachable', evidence: expect.stringContaining('host-unreachable') });

      const hbPred = await measurePredicate('pregate-receipt:43003', { seat: 'TC', sinceIso: hbUnreachWaker.armedAt }, deps);
      expect(hbPred).toEqual({ kind: 'not-met', reason: 'host-unreachable', evidence: expect.stringContaining('host-unreachable') });

      const exactPred = await measurePredicate('pregate-receipt:43004', { seat: 'TC', sinceIso: exactWaker.armedAt }, deps);
      expect(exactPred).toEqual({ kind: 'met', evidence: `receipt ${exactLane}` });

      expect((await evaluateWaker('TC', staleWaker.id, deps)).outcome).toBe('pending');
      expect((await evaluateWaker('TC', unreachWaker.id, deps)).outcome).toBe('pending');
      expect((await evaluateWaker('TC', hbUnreachWaker.id, deps)).outcome).toBe('pending');
      expect((await evaluateWaker('TC', exactWaker.id, deps)).outcome).toBe('fired');

      // Rejected commitments stay open; only exact/fresh reachable commitment closes done with 1 notice.
      expect(ledger.get('TC', staleEntry.id)!.status).toBe('open');
      expect(ledger.get('TC', unreachEntry.id)!.status).toBe('open');
      expect(ledger.get('TC', hbUnreachEntry.id)!.status).toBe('open');
      expect(ledger.get('TC', exactEntry.id)!.status).toBe('done');
      expect(notices).toHaveLength(1);
      expect(notices[0]!.body).toContain('43004');

      // Stale backlog retirement never falsely closes rejected commitments either.
      nowMs = Date.parse(staleWaker.deadlineAt) + HOUR_MS;
      const staleRetire = await retireStaleWaker('TC', staleWaker.id, deps);
      const unreachRetire = await retireStaleWaker('TC', unreachWaker.id, deps);
      expect(staleRetire.outcome).toBe('stale-cancelled');
      expect(staleRetire.waker.evidence).toContain('stale-receipt');
      expect(unreachRetire.outcome).toBe('stale-cancelled');
      expect(unreachRetire.waker.evidence).toContain('host-unreachable');
      expect(ledger.get('TC', staleEntry.id)!.status).toBe('open');
      expect(ledger.get('TC', unreachEntry.id)!.status).toBe('open');
    } finally {
      setSystemTime();
      resetResourceLedgerCache();
      if (prevGreenEnv === undefined) delete process.env.ELANOUS_PREGATE_GREEN_DIR;
      else process.env.ELANOUS_PREGATE_GREEN_DIR = prevGreenEnv;
    }
  });

  test('newer fresh reachable receipt satisfies watch even when an older or unreachable receipt exists', async () => {
    const root = mkdtempSync(join(tmpdir(), 'watch-pregate-multi-'));
    roots.push(root);
    const greenDir = join(root, 'PREGATE-GREEN');
    mkdirSync(greenDir, { recursive: true });
    const prevGreenEnv = process.env.ELANOUS_PREGATE_GREEN_DIR;
    process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
    try {
      const armedAtMs = Date.parse('2026-12-08T13:00:00.000Z');
      const nowMs = armedAtMs + 5 * MIN_MS;
      const ledgerFile = resourceLedgerPath(root);
      recordWorldEvents([
        {
          event: 'world-actor',
          at: new Date(armedAtMs - MIN_MS).toISOString(),
          by: 'loop:guardian',
          actor: { id: 'host:sim-host-off', kind: 'host', host: 'sim-host-off', registered: true, declaredState: 'off', mode: 'owner' },
        },
        {
          event: 'world-actor',
          at: new Date(armedAtMs - MIN_MS).toISOString(),
          by: 'loop:guardian',
          actor: { id: 'host:sim-host-live', kind: 'host', host: 'sim-host-live', registered: true, declaredState: 'live', mode: 'owner', meta: { health: 'healthy' } },
        },
      ], ledgerFile);
      resetResourceLedgerCache();

      // Write both an older receipt on a live host AND a fresh receipt on an off host AND a fresh receipt on a live host.
      writeReceipt(greenDir, 43010, '111111111111', 'sim-host-live', armedAtMs - HOUR_MS);
      writeReceipt(greenDir, 43010, 'ffffff111111', 'sim-host-off', armedAtMs + MIN_MS);
      const validLane = writeReceipt(greenDir, 43010, '222222222222', 'sim-host-live', armedAtMs + 2 * MIN_MS);

      const result = await measurePredicate(
        'pregate-receipt:43010',
        { seat: 'TC', sinceIso: new Date(armedAtMs).toISOString() },
        { now: () => new Date(nowMs), probes: defaultWaitProbes(root) },
      );
      expect(result).toEqual({ kind: 'met', evidence: `receipt ${validLane}` });
    } finally {
      resetResourceLedgerCache();
      if (prevGreenEnv === undefined) delete process.env.ELANOUS_PREGATE_GREEN_DIR;
      else process.env.ELANOUS_PREGATE_GREEN_DIR = prevGreenEnv;
    }
  });
});
