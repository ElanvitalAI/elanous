import { expect, test } from 'bun:test';
import { parseDaemonPromptBody } from '../boot/daemon-prompt-request.js';
import { composeDaemonSystemPrompt } from '../boot/daemon-runtime.js';
import { draftDoneWhen, isDrawnHere } from '../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../copilot/goal.js';
import { CHAT_SHOWS_PROMPT, CHAT_SINGLE_MAP_GUIDE, CHAT_SPOKEN_PROMPT, CHAT_STEPS_ON_PHONE } from './chat-shows.js';

test('the AI is told what the chat draws only when the page says it draws it', () => {
  expect(composeDaemonSystemPrompt(undefined, { elanous: { chatWidgets: true } })).toContain(CHAT_SHOWS_PROMPT);
  for (const meta of [undefined, {}, { elanous: {} }, { elanous: { chatWidgets: 'true' } }, { elanous: [] }])
    expect(composeDaemonSystemPrompt(undefined, meta as never)).not.toContain('[What this chat can draw]');
});

test('single-location maps are offered only to chat surfaces that draw them', () => {
  expect(CHAT_SHOWS_PROMPT).toContain(CHAT_SINGLE_MAP_GUIDE);
  // source: #65185 — keep the map guidance within its prompt budget.
  expect(CHAT_SINGLE_MAP_GUIDE.length).toBeLessThanOrEqual(700);
  expect(CHAT_SINGLE_MAP_GUIDE).toMatch(/private address/);
  expect(CHAT_SINGLE_MAP_GUIDE).toMatch(/coordinates, travel times or distances/);
  expect(composeDaemonSystemPrompt(undefined, { elanous: { chatWidgets: true } })).toContain(CHAT_SINGLE_MAP_GUIDE);
  expect(composeDaemonSystemPrompt(undefined, {})).not.toContain(CHAT_SINGLE_MAP_GUIDE);
  const parsed = parseDaemonPromptBody({ userText: 'A place', chatWidgets: true } as never, undefined);
  expect(parsed.ok && parsed.value.effectiveSystemPrompt).toContain(CHAT_SINGLE_MAP_GUIDE);
});

test('the second road (SSE) carries the same word of the page; without it nothing is told', () => {
  const prompt = (body: object) => { const parsed = parseDaemonPromptBody({ userText: '매출 표', ...body } as never, undefined); return parsed.ok ? parsed.value.effectiveSystemPrompt ?? '' : 'not read'; };
  expect(prompt({ chatWidgets: true })).toContain(CHAT_SHOWS_PROMPT);
  expect(prompt({ chatWidgets: true, source: { kind: 'pwa' } })).toContain(CHAT_SHOWS_PROMPT);
  for (const body of [{}, { chatWidgets: 'true' }, { source: { kind: 'telegram' } }]) expect(prompt(body)).not.toContain('[What this chat can draw]');
});

test('the list of steps is asked for only on a phone, on both roads; a wide page is told what it was told before', () => {
  expect(CHAT_SHOWS_PROMPT).not.toContain('- [x]');
  const told = (elanous: object) => composeDaemonSystemPrompt(undefined, { elanous });
  expect(told({ chatWidgets: true, chatPhone: true })).toContain(CHAT_STEPS_ON_PHONE);
  for (const elanous of [{ chatWidgets: true }, { chatPhone: true }, { chatWidgets: true, chatPhone: 'true' }]) expect(told(elanous)).not.toContain(CHAT_STEPS_ON_PHONE);
  const sent = (body: object) => { const parsed = parseDaemonPromptBody({ userText: '할 일', ...body } as never, undefined); return parsed.ok ? parsed.value : null; };
  expect(sent({ chatWidgets: true, chatPhone: true })?.effectiveSystemPrompt).toContain(CHAT_STEPS_ON_PHONE);
  expect(sent({ chatWidgets: true, chatPhone: true })?.chatPhone).toBe(true);
  expect(sent({ chatWidgets: true })?.effectiveSystemPrompt).not.toContain(CHAT_STEPS_ON_PHONE);
});

test('only a spoken message asks for an opening that can be said aloud', () => {
  const told = (elanous: object) => composeDaemonSystemPrompt(undefined, { elanous });
  expect(told({ chatWidgets: true, spoken: true })).toContain(CHAT_SPOKEN_PROMPT);
  for (const elanous of [{ chatWidgets: true }, { spoken: true }, { chatWidgets: true, spoken: 'true' }]) expect(told(elanous)).not.toContain('[This message was spoken]');
});

test('a first line that asks for a table or a chart is answered in the chat, without asking the AI for a goal card', async () => {
  const policy = loadCopilotPolicy();
  for (const line of ['이번 주 매출 표를 만들어 줘(요일, 건수, 금액, 합계)', '매출 그래프가 있는 HTML 보고서를 만들어 보여 줘', '시간표 만들어 줘', '대출 이자 계산기 만들어 줘', 'Make a table of weekly sales'.replace('weekly ', '')])
    expect([line, isDrawnHere(line, policy)]).toEqual([line, true]);
  for (const line of ['동네 빵집 홈페이지 만들어 줘', '매출 표를 엑셀 파일로 저장해 줘', '올해 목표를 정리해 줘', '발표 자료 만들어 줘', '표가 있는 사이트 만들어 줘', '계산기 앱 만들어 줘', '매주 월요일에 매출 표를 만들어 줘', `${'긴 설명 '.repeat(20)}표를 만들어 줘`])
    expect([line, isDrawnHere(line, policy)]).toEqual([line, false]);
  let asked = 0;
  const answer = await draftDoneWhen('이번 주 매출 표를 만들어 줘', { policy, llm: async () => { asked += 1; return ''; }, world: {} as never });
  expect([answer.kind, asked]).toEqual(['chat', 0]);
});
