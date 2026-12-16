// REPAIR-PLACEMENT-NEEDS-PR-READ — one repair launch read from its batch.log (the 12-16 00:1x shapes, verbatim prose trimmed).
import { describe, expect, test } from 'bun:test';
import { batchLogDoc, repairAttemptOf, stampOf } from './repair-attempt.js';

const doc = (placement: object, state: string, summary: string) => JSON.stringify({ plan: { kind: 'child-harness', placement }, envelopes: [{ id: 'LAND-REPAIR-1', state, summary }], summary: 'batch …' }, null, 2);
const B = 'rro-46081-09f9c9c9-20261215044925';

describe('repair-attempt', () => {
  test('stamp → ISO (UTC) · no stamp → null', () => {
    expect(stampOf(B)).toBe('2026-12-15T04:49:25Z');
    expect(stampOf('rro-1-x')).toBeNull();
  });
  test('a spot spawn refusal (the PR could not be read) → refused on that host', () => {
    const a = repairAttemptOf(B, doc({ mode: 'placed', host: 'spot-aws-1' }, 'refused', 'spot-aws-1: child-harness spawn: repair target #45769: the PR could not be read'));
    expect(a).toMatchObject({ kind: 'refused', host: 'spot-aws-1', at: '2026-12-15T04:49:25Z' });
  });
  test('a placement wait (no capable host with room) → refused, nowhere', () => {
    const a = repairAttemptOf(B, doc({ mode: 'refused', reason: 'waiting for room: hq is the HQ host · spot-1: preemptible' }, 'refused', 'waiting for room: hq is the HQ host · spot-1: preemptible'));
    expect(a).toMatchObject({ kind: 'refused', host: null });
  });
  test('a stranded repair → host · branch · commit · gate (behind a non-JSON line, as the 12-16 logs)', () => {
    const text = `이전 실행의 치명 오류 기록이 있으나 오류 보고가 꺼져 있어 전송하지 않았습니다.\n${doc({ mode: 'placed', host: 'msb1' }, 'failed',
      'msb1: incomplete blocked · repair: stranded self-impl/this-capsule-repairs-open-pr-46081-on-it-69796968-r38d630 92247781ed8f — not on op/elan-sim-pack-run-doctor · the run did not end done — not pushed (run: terminal gate-failed (failed)) · turns 1')}\n`;
    expect(repairAttemptOf(B, text)).toMatchObject({ kind: 'stranded', host: 'msb1',
      stranded: { host: 'msb1', branch: 'self-impl/this-capsule-repairs-open-pr-46081-on-it-69796968-r38d630', commit: '92247781ed8f', gate: 'gate-failed' } });
  });
  test('timeout · done · a plain failure · no result yet (running) · a one-line launch refusal', () => {
    expect(repairAttemptOf(B, doc({ mode: 'placed', host: 'msb1' }, 'timeout', 'msb1: wallclock-cap: 90 min')).kind).toBe('timeout');
    expect(repairAttemptOf(B, doc({ mode: 'placed', host: 'msb1' }, 'done', 'msb1: repair pushed to x')).kind).toBe('done');
    expect(repairAttemptOf(B, doc({ mode: 'placed', host: 'msb1' }, 'failed', 'msb1: incomplete blocked · no change')).kind).toBe('failed');
    expect(repairAttemptOf(B, '').kind).toBe('running');
    expect(repairAttemptOf(B, '[brain-supply] r-1 · code\n{\n  "plan": {').kind).toBe('running');
    expect(repairAttemptOf(B, `${JSON.stringify({ envelopes: [{ id: 'g', state: 'refused', summary: 'brain supply: none' }] })}\n`).kind).toBe('refused');
  });
  test('batchLogDoc takes the last whole result', () => {
    const text = `${doc({ mode: 'placed', host: 'a' }, 'refused', 'a: x')}\nnoise\n${doc({ mode: 'placed', host: 'b' }, 'done', 'b: y')}\n`;
    expect(batchLogDoc(text)?.plan?.placement?.host).toBe('b');
  });
});
