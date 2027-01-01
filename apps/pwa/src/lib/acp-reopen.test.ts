import { expect, test } from 'bun:test';
import { catchUpMessages, putHistoryBefore } from './acp-reopen';
import type { ChatMessage } from './chat-runtime';

/** `q:` a question, `a:` an answer, `a~` cut off, `a…` being written; `#` gives it an id. */
const talk = (...lines: string[]): ChatMessage[] => lines.map((line, i) => {
  const [, who, how, text] = /^([qa])([:~…])(.*)$/.exec(line)!;
  return { id: `m${i}${text}`, role: who === 'q' ? 'user' : 'assistant', text: text!, timestamp: i, ...(how === '~' ? { incomplete: true } : {}), ...(how === '…' ? { streaming: true } : {}) };
});
const words = (messages: ChatMessage[]) => messages.map((m) => `${m.role === 'user' ? 'q' : 'a'}${m.streaming ? '…' : m.incomplete ? '~' : ':'}${m.text}`);
const back = (shown: ChatMessage[], stored: ChatMessage[], cutOff: string | null = shown.find((m) => m.incomplete)?.id ?? null) => words(catchUpMessages(shown, stored, cutOff));

test('the answer that was cut off is replaced by the whole one, once', () => {
  expect(back(talk('q:1', 'a:one', 'q:2', 'a~tw'), talk('q:1', 'a:one', 'q:2', 'a:two'))).toEqual(['q:1', 'a:one', 'q:2', 'a:two']);
});
test('what other devices said meanwhile is added; what is already there is not added again', () => {
  const stored = talk('q:1', 'a:one', 'q:2', 'a:two', 'q:3', 'a:three');
  expect(back(talk('q:1', 'a:one'), stored)).toEqual(words(stored));
  expect(back(talk('q:1', 'a~on'), stored)).toEqual(words(stored));
  const same = talk('q:1', 'a:one'); expect(catchUpMessages(same, talk('q:1', 'a:one'), null)).toBe(same);
});
test('an answer still being written stays last and takes what was missed before it', () => {
  expect(back(talk('q:1', 'a:one', 'a…thr'), talk('q:1', 'a:one', 'q:2', 'a:two', 'q:3'))).toEqual(['q:1', 'a:one', 'q:2', 'a:two', 'q:3', 'a…thr']);
});
test('a question the store does not have yet keeps its cut-off answer', () => {
  expect(back(talk('q:1', 'a:one', 'q:2', 'a~tw'), talk('q:1', 'a:one'))).toEqual(['q:1', 'a:one', 'q:2', 'a~tw']);
});
test('the same words asked twice are two questions', () => {
  expect(back(talk('q:go', 'a:one', 'q:go', 'a~tw'), talk('q:go', 'a:one'))).toEqual(['q:go', 'a:one', 'q:go', 'a~tw']);
  expect(back(talk('q:go', 'a:one'), talk('q:go', 'a:one', 'q:go', 'a:two'))).toEqual(['q:go', 'a:one', 'q:go', 'a:two']);
});
test('a page that shows nothing takes the whole conversation; one the store does not know is left alone', () => {
  expect(back([], talk('q:1', 'a:one'))).toEqual(['q:1', 'a:one']);
  expect(back(talk('q:9', 'a:nine'), talk('q:1', 'a:one'))).toEqual(['q:9', 'a:nine']);
});
test('a question with files, stored in other words, is not shown twice and gets its answer', () => {
  expect(back(talk('q:1', 'a:one', 'q:2', 'a~tw'), talk('q:1', 'a:one', 'q:[file] 2', 'a:two', 'q:3'))).toEqual(['q:1', 'a:one', 'q:2', 'a:two', 'q:3']);
  expect(back(talk('q:1', 'a~on'), talk('q:[file] 1', 'a:one'))).toEqual(['q:1', 'a:one']);
});
test('a half answer from the store takes the place of what the page has of it: cut off, stopped by the person, or shown before', () => {
  const half = talk('q:1', 'a~hal');
  expect(back(talk('q:1', 'a~half'), half)).toEqual(['q:1', 'a~hal']);
  expect(back(talk('q:1', 'a~half'), half, null)).toEqual(['q:1', 'a~hal']);
  expect(back(talk('q:1', 'a~half', 'q:2', 'a:two'), talk('q:1', 'a~half', 'q:2', 'a:two'), null)).toEqual(['q:1', 'a~half', 'q:2', 'a:two']);
});
test('an answer reached with Go on is not added again, and its half answer stays one', () => {
  const stored = talk('q:1', 'a~hal', 'q:Continue', 'a:half and whole');
  expect(back(stored, stored, null)).toEqual(words(stored));
  expect(back(talk('q:1', 'a~hal', 'q:Continue', 'a~half an'), stored)).toEqual(words(stored));
});
test('the page asked its own question again: its answer is not added a second time, what came after it is', () => {
  const shown = talk('q:1', 'a:one', 'q:2', 'a…tw'), stored = talk('q:1', 'a:one', 'q:2', 'a:two');
  expect(words(catchUpMessages(shown, stored, null, true))).toEqual(['q:1', 'a:one', 'q:2', 'a…tw']);
  expect(words(catchUpMessages(shown, [...stored, ...talk('q:3', 'a:three')], null, true))).toEqual(['q:1', 'a:one', 'q:2', 'a…tw', 'q:3', 'a:three']);
  expect(words(catchUpMessages(talk('q:1', 'a…on'), stored, null, false))).toEqual(['q:1', 'a:one', 'q:2', 'a:two', 'a…on']); // another window's answer
});

const opened = (id: string, line: string): ChatMessage => ({ ...talk(line)[0]!, id });
test('a chat opened while its answer is being written shows the history above that answer', () => {
  const stored = talk('q:old', 'a:before', 'q:the picture');
  for (const id of ['m-acp-1', 'm-obs-1']) {
    expect(words(putHistoryBefore([opened(id, 'a…wri')], stored))).toEqual(['q:old', 'a:before', 'q:the picture', 'a…wri']);
    expect(words(putHistoryBefore([opened(id, 'a:whole')], stored))).toEqual(['q:old', 'a:before', 'q:the picture', 'a:whole']); // done here, not stored yet
    expect(words(putHistoryBefore([opened(id, 'a:whole')], [...stored, ...talk('a:whole')]))).toEqual(['q:old', 'a:before', 'q:the picture', 'a:whole']); // both have it: once
  }
  expect(words(putHistoryBefore([opened('m-auto-1', 'q:the picture')], stored))).toEqual(words(stored));
});
test('a talk that began on this page is not touched, and nothing here means the history alone', () => {
  const own = [opened('m1', 'q:hello'), opened('m-stream-1', 'a…h')];
  expect(putHistoryBefore(own, talk('q:old', 'a:before'))).toBe(own);
  expect(words(putHistoryBefore([], talk('q:old', 'a:before')))).toEqual(['q:old', 'a:before']);
});
