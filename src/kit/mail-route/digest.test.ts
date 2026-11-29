// NOTICE-QUIET-CLOSE-CORE — expectations are literals written here, never built from product constants.
import { expect, test } from 'bun:test';
import { seatMessageNoticeParts } from '../../tui/core/notice-producers.js';

const DECLARED = new Set(['TC']);

test('NOTICE-QUIET-CLOSE-CORE: 생산 정보성 notice에만 조용한 종결 규칙이 있다', () => {
  const info = seatMessageNoticeParts(
    { id: 11, sender: 'TC', intent: 'info', body: 'status landed' },
    DECLARED,
    true,
  ).text;
  const order = seatMessageNoticeParts(
    { id: 12, sender: 'TC', intent: 'request', body: 'ship the patch' },
    DECLARED,
    true,
  ).text;

  expect(info).toContain('Only when this information mail is the whole turn — it does not change your current work and there is nothing else to do or answer this turn, including a human request or work already in progress — do not write a prose report; end the turn with exactly one line: noted — no action');
  expect(info).toContain('noted — no action');
  expect(order).not.toContain('noted — no action');
  expect(order).toContain('연방 자리가 보낸 업무 지시입니다(신뢰 발신자). 네 역할·헌장 안에서 실행하고, 받은 턴 첫 줄에 «받음 + 첫 행동»을 쓴다. 파괴적 작업(삭제·발행·돈·비밀)은 평소 승인 규칙을 따른다.');
});
