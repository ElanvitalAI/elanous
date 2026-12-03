// ── turn-life trace ②: 합성 사건 jsonl → 리터럴 재구성 출력 검증 (TC P0) ──
import { describe, expect, test } from 'bun:test';
import { LogStore } from '../mss/logging/log-store.js';
import { parseSinceMs, percentile, rowMatchesTraceId, runTurnLifeTraceOnStores, TURN_LIFE_TRACE_ID_KEYS } from './turn-life-trace.js';

// 합성 원장 — 한 줄이 한 turn-life 사건. ① 보강 뒤 data 칸 모양(mergeIds 결과)을 그대로 묘사한다.
const SYNTHETIC_JSONL = [
  '{"ts":"2026-11-18T05:55:50.000Z","event":"turn-life:event-arrived","data":{"msgId":"m1","itemId":"e1","source":"mail"}}',
  '{"ts":"2026-11-18T05:55:51.000Z","event":"turn-life:event-queued","data":{"itemId":"e1","door":"mail"}}',
  '{"ts":"2026-11-18T05:55:52.000Z","event":"turn-life:turn-start","data":{"door":"mail","turnSessionId":"t1","turnId":"t1"}}',
  '{"ts":"2026-11-18T05:55:53.000Z","event":"turn-life:capsule-enter","data":{"tool":"Bash","callId":"c1","capsule":"bash","capsuleId":"c1"}}',
  '{"ts":"2026-11-18T05:55:54.000Z","event":"turn-life:capsule-exit","data":{"tool":"Bash","callId":"c1","durationMs":100,"success":true,"capsuleId":"c1"}}',
  '{"ts":"2026-11-18T05:55:55.000Z","event":"turn-life:turn-end","data":{"outcome":"completed","reason":"normal","elapsedMs":3000,"turnSessionId":"t1","turnId":"t1"}}',
];

function storeFromJsonl(lines: readonly string[]): LogStore {
  const store = new LogStore(':memory:');
  store.insertBatch(lines.map((line) => {
    const parsed = JSON.parse(line) as { ts: string; event: string; data?: Record<string, unknown> };
    return { rec: { ts: parsed.ts, category: 'turn-life', event: parsed.event, data: parsed.data ?? {} }, surface: 'tui' };
  }));
  return store;
}

const QUERY = { exactCategories: ['turn-life'] };

describe('eln logs --category turn-life --trace <id> (TC P0 ②)', () => {
  test('turnId 가 붙은 사건을 시간순 리터럴로 재구성한다', () => {
    const out: string[] = [];
    const code = runTurnLifeTraceOnStores('t1', QUERY, [storeFromJsonl(SYNTHETIC_JSONL)], { log: (line: string) => { out.push(line); } });
    expect(code).toBe(0);
    expect(out.join('\n')).toBe([
      'turn-life trace · id=t1 · 사건 2건',
      '  #1  2026-11-18T05:55:52.000Z  +0ms  turn-start  door=mail turnId=t1 turnSessionId=t1',
      '  #2  2026-11-18T05:55:55.000Z  +3000ms  turn-end  elapsedMs=3000 outcome=completed reason=normal turnId=t1 turnSessionId=t1',
    ].join('\n'));
  });

  test('capsuleId 로 캡슐 문 지점(진입·퇴장)만 잡는다', () => {
    const out: string[] = [];
    const code = runTurnLifeTraceOnStores('c1', QUERY, [storeFromJsonl(SYNTHETIC_JSONL)], { log: (line: string) => { out.push(line); } });
    expect(code).toBe(0);
    expect(out.join('\n')).toBe([
      'turn-life trace · id=c1 · 사건 2건',
      '  #1  2026-11-18T05:55:53.000Z  +0ms  capsule-enter  callId=c1 capsule=bash capsuleId=c1 tool=Bash',
      '  #2  2026-11-18T05:55:54.000Z  +1000ms  capsule-exit  callId=c1 capsuleId=c1 durationMs=100 success=true tool=Bash',
    ].join('\n'));
  });

  test('id 칸 표준: turnId·capsuleId 정식 칸 + 레거시 별칭까지 잡는다', () => {
    expect(TURN_LIFE_TRACE_ID_KEYS).toContain('turnId');
    expect(TURN_LIFE_TRACE_ID_KEYS).toContain('capsuleId');
    expect(rowMatchesTraceId({ data: JSON.stringify({ turnSessionId: 't9' }) }, 't9')).toBe(true);
    expect(rowMatchesTraceId({ data: JSON.stringify({ msgId: 'm9' }) }, 'm9')).toBe(true);
    expect(rowMatchesTraceId({ data: JSON.stringify({ callId: 'c9' }) }, 'c9')).toBe(true);
    expect(rowMatchesTraceId({ data: JSON.stringify({ callId: 'c9' }) }, 'c8')).toBe(false);
    expect(rowMatchesTraceId({ data: null }, 'c9')).toBe(false);
  });

  test('대상 id 없으면 0건 안내 + 종료 코드 1', () => {
    const out: string[] = [];
    const code = runTurnLifeTraceOnStores('zz', QUERY, [storeFromJsonl(SYNTHETIC_JSONL)], { log: (line: string) => { out.push(line); } });
    expect(code).toBe(1);
    expect(out.join('\n')).toBe('turn-life trace · id=zz · 사건 0건 — 이 id가 붙은 관측 행이 없다');
  });

  test('percentile(최접순위)·parseSinceMs 산술', () => {
    expect(percentile([], 50)).toBe(null);
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
    expect(percentile([3000, 10000], 95)).toBe(10000);
    expect(parseSinceMs('1h')).toBe(3_600_000);
    expect(parseSinceMs('30m')).toBe(1_800_000);
    expect(parseSinceMs('45s')).toBe(45_000);
    expect(parseSinceMs('얼마나')).toBe(null);
  });
});
