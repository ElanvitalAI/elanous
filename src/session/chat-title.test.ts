import { expect, test } from 'bun:test';
import { listedTitle, TELEGRAM_CHAT, toolRow } from './chat-title.js';
import { saidWith } from '../share/shared-thing.js';

const photo = (said: string) => saidWith(said, [{ kind: 'picture', title: 'IMG_1.JPG' }]);

test('a stored name without a mark stays, brackets of the person too', () => {
  for (const name of ['부산 여행 계획', '[할 일] 장보기', 'tg 봇 만들기', 'IMG 검사 결과']) expect(listedTitle(name, ['다른 말'])).toBe(name);
});

test('the mark of a tool, a chat number and a camera give way to what was asked', () => {
  expect(listedTitle('[tool_result] [tool_result]', ['[tool_result]', '여기 어디야'])).toBe('여기 어디야');
  expect(listedTitle('[image] 이 그림 설명', [])).toBe('이 그림 설명');
  expect(listedTitle('tg:-100123:7', ['안녕'])).toBe(TELEGRAM_CHAT);
  expect(listedTitle('IMG_1.JPG', [photo(''), '설명해 줘', '몇 년도 차야'])).toBe('몇 년도 차야');
  expect(listedTitle('스크린샷, 2026-12-29 오전 10.10.04.png', [photo('')])).toBe('스크린샷, 2026-12-29 오전 10.10.04.png');
  expect(listedTitle('[tool_result]', [photo('')])).toBe('IMG_1.JPG');
  expect(listedTitle('[tool_result]', [])).toBe('');
});

test('attachment paths never replace the person’s words', () => {
  expect(listedTitle('[attached] C:\\tmp\\report.pdf', ['[attached] C:\\tmp\\report.pdf\nSummarize this'])).toBe('Summarize this');
  expect(listedTitle('[attached] /tmp/report.pdf', ['[attached] /tmp/report.pdf'])).toBe('');
});

test('a row of a tool is told from words', () => {
  expect(toolRow('[tool_result]\n[tool_result]')).toBe(true);
  expect(toolRow('[tool_result] 뭐야?')).toBe(false);
  expect(toolRow('')).toBe(false);
});
