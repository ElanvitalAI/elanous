import { expect, test } from 'bun:test';
import { parseDaemonPromptBody } from '../boot/daemon-prompt-request.js';
import { composeDaemonSystemPrompt } from '../boot/daemon-runtime.js';
import { draftDoneWhen, isDrawnHere } from '../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../copilot/goal.js';
import { CHAT_SHOWS_PROMPT } from './chat-shows.js';

test('the AI is told what the chat draws only when the page says it draws it', () => {
  expect(composeDaemonSystemPrompt(undefined, { elanous: { chatWidgets: true } })).toContain(CHAT_SHOWS_PROMPT);
  for (const meta of [undefined, {}, { elanous: {} }, { elanous: { chatWidgets: 'true' } }, { elanous: [] }])
    expect(composeDaemonSystemPrompt(undefined, meta as never)).not.toContain('[What this chat can draw]');
});

test('the second road (SSE) carries the same word of the page; without it nothing is told', () => {
  const prompt = (body: object) => { const parsed = parseDaemonPromptBody({ userText: '매출 표', ...body } as never, undefined); return parsed.ok ? parsed.value.effectiveSystemPrompt ?? '' : 'not read'; };
  expect(prompt({ chatWidgets: true })).toContain(CHAT_SHOWS_PROMPT);
  expect(prompt({ chatWidgets: true, source: { kind: 'pwa' } })).toContain(CHAT_SHOWS_PROMPT);
  for (const body of [{}, { chatWidgets: 'true' }, { source: { kind: 'telegram' } }]) expect(prompt(body)).not.toContain('[What this chat can draw]');
});

test('a first line that asks for a table or a chart is answered in the chat, without asking the AI for a goal card', async () => {
  const policy = loadCopilotPolicy();
  for (const line of ['이번 주 매출 표를 만들어 줘(요일, 건수, 금액, 합계)', '매출 그래프가 있는 HTML 보고서를 만들어 보여 줘', '시간표 만들어 줘', 'Make a table of weekly sales'.replace('weekly ', '')])
    expect([line, isDrawnHere(line, policy)]).toEqual([line, true]);
  for (const line of ['동네 빵집 홈페이지 만들어 줘', '매출 표를 엑셀 파일로 저장해 줘', '올해 목표를 정리해 줘', '발표 자료 만들어 줘', '표가 있는 사이트 만들어 줘', '매주 월요일에 매출 표를 만들어 줘', `${'긴 설명 '.repeat(20)}표를 만들어 줘`])
    expect([line, isDrawnHere(line, policy)]).toEqual([line, false]);
  let asked = 0;
  const answer = await draftDoneWhen('이번 주 매출 표를 만들어 줘', { policy, llm: async () => { asked += 1; return ''; }, world: {} as never });
  expect([answer.kind, asked]).toEqual(['chat', 0]);
});
