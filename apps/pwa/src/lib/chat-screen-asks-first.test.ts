// The chat answers its own second question («irreversible») with yes, because the person has already approved the exact
// steps on the start card and the daemon can do nothing else. This runs the page's gate against the real daemon service
// and counts every input of the hand. If the daemon ever learns to press a button, the first test turns red: ask then.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreenEntryService } from '../../../../src/rtcu/screen-entry';
import { createChatScreenEntry, type ScreenStartPrompt } from './chat-screen-entry';

const root = mkdtempSync(join(tmpdir(), 'chat-screen-asks-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function chat(answer: (prompt: ScreenStartPrompt) => Promise<boolean>) {
  const cards: ScreenStartPrompt[] = [], calls: string[] = [], inputs: string[] = [];
  const windows = { windowsInput: async (op: string, fields: Record<string, unknown>) => {
    if (!fields.peek) inputs.push(op);
    return fields.peek ? { hwnd: '1', pid: 7, startedAt: '2026-12-22T00:00:00Z', title: 'note.txt' } : { error: 'enough' };
  }, dispose: async () => {} };
  const service = createScreenEntryService({ platform: () => 'win32', stateRoot: () => root, stopHand: () => {}, scopeFor: async () => ({}) as never, spawnHelper: () => windows as never });
  const at = { sessionId: 's', isLocalDesktop: true, isOperator: true };
  const gate = createChatScreenEntry({
    sessionId: 's', isDesktop: true, consent: { granted: () => true, grant: () => {} }, providers: { screen: 'a', voice: 'b' },
    acp: { send: async (_method, params) => {
      calls.push(String(params.action));
      return params.action === 'prepare' ? service.prepare(at, params as never) : params.action === 'run' ? service.run(at, params as never) : service.stop(at);
    } },
    askStart: async (prompt) => { cards.push(prompt); return answer(prompt); },
    confirm: async () => true, onCard: () => {}, onMessage: () => {},
  });
  return { gate, cards, calls, inputs };
}

test('a request to send, buy or delete on the screen is refused before anything moves', async () => {
  for (const say of ['click Send', 'press Buy now', 'delete the file', 'pay the bill', 'submit the form', '결제 눌러 줘', '메일 보내 줘', '파일 삭제해 줘', 'type "hello" and send', 'type "hello" and press Enter']) {
    const { gate, cards, calls, inputs } = chat(async () => true);
    expect(await gate.submit({ text: `:screen Notepad: ${say}`, via: 'text' }), say).toEqual({ state: 'declined', runs: 0 });
    expect({ cards, calls, inputs }, say).toEqual({ cards: [], calls: ['prepare'], inputs: [] });
  }
});

test('what the screen hand can do is asked first, with the very words, and no means no input', async () => {
  const { gate, cards, calls, inputs } = chat(async () => false);
  expect(await gate.submit({ text: ':screen Notepad: type "send it, delete it" and save', via: 'text' })).toEqual({ state: 'declined', runs: 0 });
  expect(cards).toMatchObject([{ app: 'Notepad', window: 'note.txt', text: 'send it, delete it', save: true }]);
  expect({ calls, inputs }).toEqual({ calls: ['prepare'], inputs: [] });
});

test('an unanswered card moves nothing, and leaving the conversation ends it', async () => {
  const { gate, cards, calls, inputs } = chat(() => new Promise(() => {}));
  const waiting = gate.submit({ text: ':screen Notepad: type "send it"', via: 'text' });
  while (!cards.length) await Promise.resolve();
  expect({ calls: [...calls], inputs }).toEqual({ calls: ['prepare'], inputs: [] });
  gate.leave();
  expect(await waiting).toEqual({ state: 'declined', runs: 0 });
  expect(inputs).toEqual([]);
});

test('yes reaches the hand (the counter above does count)', async () => {
  const { gate, calls, inputs } = chat(async () => true);
  await gate.submit({ text: ':screen Notepad: type "send it"', via: 'text' });
  expect(calls).toEqual(['prepare', 'run']);
  expect(inputs.length).toBeGreaterThan(0);
});
