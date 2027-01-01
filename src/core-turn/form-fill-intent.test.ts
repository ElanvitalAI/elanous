// FORM-FILL-ONE-TOUCH — «fill this form» reaches the fill tool: no goal card, no research, the tool in hand from the first call.
import { expect, test } from 'bun:test';
import { draftDoneWhen, noFolderWorld } from '../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../copilot/goal.js';
import { isFormFillRequest } from './form-fill-intent.js';
import { orchestrationSkipReason, personAskedBrowserTool, toolsHeldFor } from './orchestration-route.js';

const FILL = ['이 양식 채워 줘', '이 양식 채워 줘. 개인 정보로.', '옆에 열린 신청서 채워줘', '회사 정보로 이 폼 채워 주세요', 'fill this form', 'Fill in the form with my work details', 'please fill out this form'];
const OTHER = ['이 엑셀 양식 채워 줘', '신청서.docx 채워 줘', '신청서 양식 만들어 줘', '양식을 채우는 코드 고쳐 줘', '매일 이 양식 채워 줘', 'https://example.com/form 에 들어가서 양식 채워 줘', 'build a form', 'how do I fill this form?', '물 좀 채워 줘', '이 양식 설명해 줘', ''];

test('fill the open form, and nothing else', () => {
  for (const line of FILL) expect([line, isFormFillRequest(line)]).toEqual([line, true]);
  for (const line of OTHER) expect([line, isFormFillRequest(line)]).toEqual([line, false]);
});

test('the turn holds the fill tool and skips research, only when the desktop browser is there', () => {
  const pool = ['WebSearch', 'desktop_browser_open', 'desktop_browser_fill_form'], coord = new Set(['OP']);
  expect(personAskedBrowserTool('이 양식 채워 줘', pool)).toBe('desktop_browser_fill_form');
  expect(orchestrationSkipReason('이 양식 채워 줘', null, pool, coord)).toBe('form-fill-request');
  expect(personAskedBrowserTool('이 양식 채워 줘', ['WebSearch'])).toBeUndefined();
  expect(orchestrationSkipReason('이 양식 채워 줘', null, ['WebSearch'], coord)).toBeNull();
  expect(personAskedBrowserTool('apple.com 사이트 열어줘', pool)).toBe('desktop_browser_open');
  expect(personAskedBrowserTool('애플 신제품 찾아줘', pool)).toBeUndefined();
});

test('the first line of a new chat stays in the chat, with no goal card', async () => {
  let asked = 0;
  const deps = { policy: loadCopilotPolicy(), world: noFolderWorld(), llm: async () => { asked += 1; return '{}'; } };
  expect(await draftDoneWhen('이 양식 채워 줘. 개인 정보로.', deps)).toEqual({ kind: 'chat', why: 'fill the open form' });
  expect(asked).toBe(0);
  await draftDoneWhen('이 엑셀 양식 채워 줘', deps); // another kind of form still goes to the brain that writes the card
  expect(asked).toBe(1);
});

test('a form request also holds the ordinary way to fill, any other request only its own tool', () => {
  expect(toolsHeldFor('desktop_browser_fill_form')).toEqual(['desktop_browser_fill_form', 'desktop_browser_snapshot', 'desktop_browser_steps']);
  expect(toolsHeldFor('desktop_browser_open')).toEqual(['desktop_browser_open']);
  expect(toolsHeldFor(undefined)).toEqual([]);
});
