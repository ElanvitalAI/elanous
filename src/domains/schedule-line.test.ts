import { expect, test } from 'bun:test';
import { remindsAsk, scheduleAsk, scheduleAskInChat } from './schedule-line.js';

test('counting first is work, not a reminder to count', () => {
  expect(remindsAsk('매일 9시에 재고를 세고 주문하라고 알려 줘')).toBe(false);
  expect(remindsAsk('매일 9시에 재고를 세라고 알려 줘')).toBe(true);
  expect(remindsAsk('매일 9시에 재고를 세고라고 알려 줘')).toBe(true);
});

test('a repeat with its day and a clock time is a schedule', () => {
  for (const line of ['매주 월요일 9시에 이 일을 해줘: 부스 준비 상황 정리', '매일 아침 9시에 할 일을 정리해 줘', '매일 09:30에 뉴스 요약해서 알려 주세요', '매주 금요일 오후 네 시에 홈페이지 방문자 수를 알려 줘',
    'Every Monday at 9am, list the open tasks', 'Every day at 08:30 summarize the news', 'Can you send me the sales report every Friday at 4 pm?']) expect([line, scheduleAsk(line)]).toEqual([line, 'set']);
});

test('a repeat or a later time without a clock time asks when', () => {
  for (const line of ['매일 아침 할 일을 정리해 줘', '매주 9시에 보고해 줘', '가끔 부스 준비 상황을 알려 줘', '나중에 다시 알려 줘', '매달 1일 9시에 정산해 줘', 'Every morning summarize the news', 'Remind me sometimes to drink water']) expect([line, scheduleAsk(line)]).toEqual([line, 'when']);
});

test('work, questions and talk that only mention a time are not schedules', () => {
  for (const line of ['매일 9시에 울리는 앱 만들어 줘', '매주 월요일 9시에 하는 회의 안내문 써 줘', '나는 매일 9시에 출근해', '매주 월요일은 왜 피곤할까?', '나중에 볼 수 있게 요약해 줘', '내일 9시까지 보고서 만들어 줘', '홈페이지 만들어 줘',
    'Build me a small app that rings every day at 9am', 'I wake up every day at 7am', 'Make a landing page', '"매일 9시에 와 줘" 를 영어로 번역해 줘']) expect([line, scheduleAsk(line)]).toEqual([line, undefined]);
});

test('a question about doing something at that time is answered, not scheduled', () => {
  for (const line of ['매일 9시에 약을 먹어도 되는지 알려줘', '매일 아침 7시에 운동하는 게 좋은지 알려 줘', '매일 9시에 물을 마셔야 하는지 설명해 줘', 'Can you tell me, is it safe to take this every day at 9am?', 'Tell me if I should or should I not run every day at 7am'])
    expect([line, scheduleAsk(line)]).toEqual([line, undefined]);
  for (const line of ['매일 9시에 날씨가 어떤지 알려 줘', '매일 9시에 재고가 되는지 확인해 줘']) expect([line, scheduleAsk(line)]).toEqual([line, 'set']);
});

test('a short answer goes on with the question «when?»', () => {
  const before = { asked: '매일 아침 할 일을 정리해 줘', answered: '매일 아침 9시로 할까요?' };
  for (const line of ['응', '네.', '좋아요!', '10시', '오전 8시 반으로']) expect([line, scheduleAskInChat(line, before)]).toEqual([line, 'set']);
  expect(scheduleAskInChat('yes', { asked: 'Every morning summarize the news', answered: 'Shall I do it every day at 9:00?' })).toBe('set');
  // «응» to a question that named no time settles nothing
  expect(scheduleAskInChat('응', { ...before, answered: '알림도 드릴까요?' })).toBeUndefined();
  expect(scheduleAskInChat('화요일', { asked: '매주 보고해 줘', answered: '무슨 요일로 할까요?' })).toBe('when');
  expect(scheduleAskInChat('응', { asked: '안녕', answered: '9시에 볼까요?' })).toBeUndefined();
  expect(scheduleAskInChat('아니야, 홈페이지 색을 바꿔 줘', before)).toBeUndefined();
});
