// ── turn diag ③: 합성 사건 jsonl → 관측 요약 숫자·리터럴 검증 (TC P0) ──
import { describe, expect, test } from 'bun:test';
import { LogStore, type LogQuery } from '../mss/logging/log-store.js';
import { computeTurnLifeDiag, formatMs, runTurnDiagOnStores } from './turn-diag-cli.js';

// 합성 원장 — 한 줄이 한 turn-life 사건(① 보강 뒤 data 칸 모양). 10사건으로 손계산 값을 검증한다.
// 기대치: 턴 3 · elapsedMs 3.0s/10.0s · 캡슐 1(ok 1) · 도착→시작 p95 2.0s · 깨움 버림 1 · 이중 턴 1 · 상한 1 · 공급자 1 · 단계 idle.
const SYNTHETIC_JSONL = [
  '{"ts":"2026-11-18T06:00:00.000Z","event":"turn-life:event-arrived","data":{"seat":"TC-H-POOL-1","source":"seat-mail","msgId":"m1","itemId":"e1","eventId":"e1"}}',
  '{"ts":"2026-11-18T06:00:02.000Z","event":"turn-life:turn-start","data":{"seat":"TC-H-POOL-1","door":"provider","turnSessionId":"t1","turnId":"t1"}}',
  '{"ts":"2026-11-18T06:00:04.000Z","event":"turn-life:capsule-exit","data":{"seat":"TC-H-POOL-1","tool":"Bash","callId":"c1","capsuleId":"c1","durationMs":1500,"success":true,"turnId":"t1"}}',
  '{"ts":"2026-11-18T06:00:05.000Z","event":"turn-life:turn-end","data":{"seat":"TC-H-POOL-1","outcome":"responded","reason":"completed","elapsedMs":3000,"responded":true,"queued":0,"turnId":"t1"}}',
  '{"ts":"2026-11-18T06:00:06.000Z","event":"turn-life:turn-start","data":{"seat":"TC-H-POOL-1","door":"internal","turnSessionId":"t2","turnId":"t2"}}',
  '{"ts":"2026-11-18T06:00:07.000Z","event":"turn-life:event-while-busy","data":{"seat":"TC-H-POOL-1","source":"scheduled","action":"drop","wakeupId":"w1","eventId":"w1"}}',
  '{"ts":"2026-11-18T06:00:08.000Z","event":"turn-life:turn-start","data":{"seat":"TC-H-POOL-1","door":"internal","turnSessionId":"t3","turnId":"t3"}}',
  '{"ts":"2026-11-18T06:00:09.000Z","event":"turn-life:turn-end","data":{"seat":"TC-H-POOL-1","outcome":"stopped","reason":"stalled","elapsedMs":3000,"responded":false,"queued":0,"turnId":"t2"}}',
  '{"ts":"2026-11-18T06:00:16.000Z","event":"turn-life:turn-end","data":{"seat":"TC-H-POOL-1","outcome":"responded","reason":"completed","elapsedMs":10000,"responded":true,"queued":0,"turnId":"t3"}}',
  '{"ts":"2026-11-18T06:00:17.000Z","event":"turn-life:idle","data":{"seat":"TC-H-POOL-1","queued":0,"nextDoor":"none"}}',
];

function storeFromJsonl(lines: readonly string[]): LogStore {
  const store = new LogStore(':memory:');
  store.insertBatch(lines.map((line) => {
    const parsed = JSON.parse(line) as { ts: string; event: string; data?: Record<string, unknown> };
    return { rec: { ts: parsed.ts, category: 'turn-life', event: parsed.event, data: parsed.data ?? {} }, surface: 'tui' };
  }));
  return store;
}

const QUERY: LogQuery = { exactCategories: ['turn-life'] };

describe('eln turn diag (TC P0 ③)', () => {
  test('합성 10사건 요약 숫자 — 손계산값 그대로', () => {
    const summary = computeTurnLifeDiag(storeFromJsonl(SYNTHETIC_JSONL).queryAll(QUERY));
    expect(summary.eventCount).toBe(10);
    expect(summary.turnCount).toBe(3);
    expect(summary.elapsedP50Ms).toBe(3000);
    expect(summary.elapsedP95Ms).toBe(10000);
    expect(summary.capsuleCount).toBe(1);
    expect(summary.capsuleOk).toBe(1);
    expect(summary.capsuleFail).toBe(0);
    expect(summary.capsuleOpen).toBe(0);
    expect(summary.arrivalToStartP95Ms).toBe(2000);
    expect(summary.wakeupDrops).toBe(1);
    expect(summary.overlappedStarts).toBe(1);
    expect(summary.cappedEnds).toBe(1);
    expect(summary.providerDoors).toBe(1);
    expect(summary.lastFlag).toBe('idle');
    expect(summary.outcomeCounts).toEqual({ responded: 2, stopped: 1 });
  });

  test('요약 리터럴 — 머리줄 + 키: 값 9줄', () => {
    const out: string[] = [];
    const code = runTurnDiagOnStores(QUERY, [storeFromJsonl(SYNTHETIC_JSONL)], { seat: 'TC-H-POOL-1', since: '1h' }, { log: (line: string) => { out.push(line); } });
    expect(code).toBe(0);
    expect(out.join('\n')).toBe([
      'turn diag · seat=TC-H-POOL-1 · since=1h · 사건 10건',
      '턴: 3',
      'elapsedMs: p50 3.0s / p95 10.0s',
      '캡슐: 1 (ok 1 · fail 0 · 미종료 0)',
      '도착→시작 p95: 2.0s',
      '깨움 버림: 1',
      '이중 턴: 1',
      '상한(stalled·max_turns): 1',
      '공급자(door=provider): 1',
      '마지막 단계: idle',
    ].join('\n'));
  });

  test('--seat 좁힘 — 다른 자리 행은 0건 안내로 빠진다', () => {
    const out: string[] = [];
    const code = runTurnDiagOnStores(QUERY, [storeFromJsonl(SYNTHETIC_JSONL)], { seat: 'TC-H-CC-2', since: '1h' }, { log: (line: string) => { out.push(line); } });
    expect(code).toBe(1);
    expect(out.join('\n')).toBe('turn diag · seat=TC-H-CC-2 · since=1h · 사건 0건 — 이 창에 turn-life 관측 행이 없다');
  });

  test('빈 원장 — 0건 안내 + 종료 코드 1', () => {
    const out: string[] = [];
    const code = runTurnDiagOnStores(QUERY, [storeFromJsonl([])], { since: '1h' }, { log: (line: string) => { out.push(line); } });
    expect(code).toBe(1);
    expect(out.join('\n')).toBe('turn diag · seat=all · since=1h · 사건 0건 — 이 창에 turn-life 관측 행이 없다');
  });

  test('formatMs — 1000ms 임계', () => {
    expect(formatMs(0)).toBe('0ms');
    expect(formatMs(999)).toBe('999ms');
    expect(formatMs(1000)).toBe('1.0s');
    expect(formatMs(null)).toBe('—');
  });
});
