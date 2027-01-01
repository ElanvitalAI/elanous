// FAILED-ANSWER-STAYS — a conversation read again after a restart: the failed answer stands under its question, with «다시 묻기».
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { restorableChatMessages } from '@/lib/session-restore';
import type { ChatMessage } from '@/lib/chat-runtime';
import { ChatHistory } from './ChatHistory';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

const stored = [
  { role: 'user', content: 'What is on today?', ts: '2026-12-29T03:08:06.000Z' },
  { role: 'assistant', content: 'The connected AI has no allowance left.', ts: '2026-12-29T03:08:07.000Z', replyFinal: false, replyFailure: true, answerFailure: 'spent' },
];
const asked: string[] = [];
const show = (messages: ChatMessage[], pending = false) => act(async () => {
  const page = <ChatHistory messages={messages} pending={pending} onAskAgain={(question) => { asked.push(question); }} />;
  if (tree) tree.update(page); else tree = create(page);
});
const button = () => tree!.root.findAll((node) => node.type === 'button' && node.props['data-elanous-ask-again'] !== undefined);

test('the failure and its reason are there after a restart, and «Ask again» sends the same question', async () => {
  const messages = restorableChatMessages(stored, 1);
  expect(messages.at(-1)).toMatchObject({ role: 'assistant', text: '', incomplete: true, meta: { failure: 'spent' } });
  await show(messages);
  expect(JSON.stringify(tree!.toJSON())).toContain('Answer failed');
  expect(tree!.root.findAll((node) => node.props['data-answer-failure'] === 'spent')).toHaveLength(1);
  asked.length = 0;
  await act(async () => { button()[0]!.props.onClick(); });
  expect(asked).toEqual(['What is on today?']);
});

test('no second «Ask again»: not while an answer is made, not once something was said after it, not for one the person stopped', async () => {
  const messages = restorableChatMessages(stored, 1);
  await show(messages, true);
  expect(button()).toHaveLength(0);
  await show([...messages, { id: 'u2', role: 'user', text: 'Another thing', timestamp: 3 }]);
  expect(button()).toHaveLength(0);
  await show([messages[0]!, { ...messages[1]!, meta: { stopReason: 'aborted' } }]);
  expect(button()).toHaveLength(0);
});

test('an ended sign-in shows the way to where the AI is connected, beside «Ask again»', async () => {
  await show(restorableChatMessages([stored[0]!, { ...stored[1]!, answerFailure: 'sign-in' }], 1));
  expect(tree!.root.findAll((node) => node.type === 'a' && node.props['data-el'] === 'chat.failure.connect').map((node) => node.props.href)).toEqual(['/settings#ai']);
  expect(button()).toHaveLength(1);
  await show(restorableChatMessages([stored[0]!, { ...stored[1]!, answerFailure: 'busy' }], 1));
  expect(tree!.root.findAll((node) => node.props['data-el'] === 'chat.failure.connect')).toHaveLength(0);
});
