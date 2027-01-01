import { expect, test } from 'bun:test';
import { PROPOSE_SCHEDULE_SPEC } from '../../domains/chat-schedule.js';
import { REMIND_ME_SPEC } from '../../domains/remind-me.js';
import { resolveTurnRoutePin } from './turn-route-pin.js';

const pin = (line: string, context = {}) => resolveTurnRoutePin(line, [PROPOSE_SCHEDULE_SPEC], undefined, context);

test('counting inventory before a reminder routes to scheduling', () => {
  const decision = resolveTurnRoutePin('매일 9시에 재고를 세고 주문하라고 알려 줘', [REMIND_ME_SPEC, PROPOSE_SCHEDULE_SPEC]);
  expect(decision).toMatchObject({ tool: { name: 'propose_schedule' }, mode: 'force', reason: 'schedule-ask' });
});

test('a full schedule line forces the schedule tool and skips web research', () => {
  expect(pin('매주 월요일 9시에 부스 준비 상황을 정리해 줘')).toMatchObject({ mode: 'force', skipsResearch: true, reason: 'schedule-ask' });
});

test('a line without a time stays an ordinary turn that is told to ask when; «응» then opens the card', () => {
  const asked = '매일 아침 할 일을 정리해 줘';
  const first = pin(asked);
  expect(first).toMatchObject({ mode: 'expose', skipsResearch: true });
  expect(first?.note).toContain('ONE short question');
  expect(pin('응', { before: { asked, answered: '매일 아침 9시로 할까요?' } })).toMatchObject({ mode: 'force', skipsResearch: true });
});

test('a seat line and a turn without the tool are left alone', () => {
  expect(pin('매주 월요일 9시에 점검해 줘', { seat: 'OP' })).toMatchObject({ mode: 'expose', skipsResearch: false });
  expect(resolveTurnRoutePin('매주 월요일 9시에 점검해 줘', [])).toBeUndefined();
  expect(pin('오늘 날씨 알려 줘')).toBeUndefined();
});
