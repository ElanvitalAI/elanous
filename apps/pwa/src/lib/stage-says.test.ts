import { expect, test } from 'bun:test';
import { screenWords } from './screen-words';
import { answerSays, factSays, lastSays, openSays, passedSays, stateSays, timeSays } from './stage-says';
import type { StageTile } from '../../../../src/work-canvas/elan-stage';

const ko = (text: string, values?: Readonly<Record<string, string | number>>): string => screenWords(text, true, values);
const tiles = { a: { id: 'a', name: '가람' } as StageTile, b: { id: 'b', name: '나래' } as StageTile };
const passed = (kind: 'fly' | 'wait', to: string | null, what: string) => passedSays({ tiles }, { seq: 1, kind, from: 'a', to, what }, ko);

test('the stage speaks the language of the screen, and leaves the words of a member as they are', () => {
  expect(['running', 'needs-you', 'rework', 'failed', 'stopped', 'done', 'down', 'joining', 'idle'].map((one) => stateSays(one as never, ko)).filter((one) => /[a-z]/iu.test(one))).toEqual([]);
  expect(stateSays('stopped', ko)).toBe('멈춤');
  expect(passed('fly', 'b', '비용 비교 assigned')).toBe('가람 → 나래: 비용 비교 맡음');
  expect(passed('fly', 'b', '3 tasks assigned')).toBe('가람 → 나래: 일 3개 맡음');
  expect(passed('wait', 'b', 'waits for 비용 비교')).toBe('가람 ⋯ 나래: 비용 비교 기다리는 중');
  expect(passed('fly', null, '모이세요')).toBe('가람 → 모두: 모이세요');
  for (const what of ['sent back — 값', 'asks «값»', 'answers «값»', '값 handed over', '값 → its next step', 'keeps 값']) expect(factSays(what, ko)).not.toMatch(/[a-z]/iu);
  expect(lastSays('assigned 숙소 확인', ko)).toBe('맡은 일: 숙소 확인');
  expect(lastSays('강릉은 두 시간 걸립니다.', ko)).toBe('강릉은 두 시간 걸립니다.');
  expect([20_000, 61_000, 3_720_000].map((ms) => timeSays(ms, ko))).toEqual(['20초', '1분', '1시간 2분']);
});

test('the card of a stopped team names what was not finished, and shows an answer without its wrapping', () => {
  expect(openSays('끝까지 살펴보지 않았습니다.\nTask not completed: 비용 비교', ko)).toBe('끝까지 살펴보지 않았습니다.\n끝까지 못 봄: 비용 비교');
  expect(answerSays('{"answer": "강릉입니다.", "shared": []}')).toBe('강릉입니다.');
  expect(['{not json', 'plain words'].map(answerSays)).toEqual(['{not json', 'plain words']);
});
