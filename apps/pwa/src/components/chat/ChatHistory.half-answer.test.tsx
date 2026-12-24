import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { ChatMessage } from '@/lib/chat-runtime';
import { ChatHistory } from './ChatHistory';
import { ChatMessageView } from './ChatMessage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

const half: ChatMessage = { id: 'h', role: 'assistant', text: 'half answer', timestamp: 1, incomplete: true, halfAnswer: { turnId: 't', tools: [] } };
const goOn = () => tree!.root.findAll((node) => node.type === 'button' && node.children.includes('Go on')).length;

test('«Go on» is under the half answer until something is said after it', async () => {
  await act(async () => { tree = create(<ChatHistory messages={[half]} pending={false} mobileSimple onContinue={() => {}} />); });
  expect(goOn()).toBe(1);
  const later: ChatMessage[] = [half, { id: 'u', role: 'user', text: 'Go on from where your last answer stopped.', timestamp: 2 }, { id: 'a', role: 'assistant', text: 'the rest', timestamp: 3 }];
  await act(async () => { tree!.update(<ChatHistory messages={later} pending={false} mobileSimple onContinue={() => {}} />); });
  expect(goOn()).toBe(0);
});

// In the real Windows app «The answer could not be made» stood under a half answer that had only been cut off by closing the app.
test('a half answer says it stopped here, and never that it could not be made', async () => {
  await act(async () => { tree = create(<ChatHistory messages={[half]} pending={false} mobileSimple onContinue={() => {}} />); });
  expect(JSON.stringify(tree!.toJSON())).toContain('Stopped here');
  expect(tree!.root.findAll((node) => node.props['data-answer-failure'] !== undefined)).toHaveLength(0);
  await act(async () => { tree!.update(<ChatHistory messages={[{ ...half, meta: { failure: 'spent' } }]} pending={false} mobileSimple onContinue={() => {}} />); });
  expect(tree!.root.findAll((node) => node.props['data-answer-failure'] === 'spent')).toHaveLength(1);
});

test('the full view of a half answer does not call it failed either', async () => {
  await act(async () => { tree = create(<ChatMessageView message={half} />); });
  expect(JSON.stringify(tree!.toJSON())).toContain('Stopped here');
  expect(JSON.stringify(tree!.toJSON())).not.toContain('Answer failed');
  expect(tree!.root.findAll((node) => node.props['data-answer-failure'] !== undefined)).toHaveLength(0);
});

test('a turn that stopped before its first word says so in Korean on a Korean screen', async () => {
  const own = Object.getOwnPropertyDescriptor(navigator, 'language');
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'ko-KR' });
  try {
    await act(async () => { tree = create(<ChatMessageView message={{ ...half, text: 'Try again' }} minimal mobileSimple />); });
    const shown = JSON.stringify(tree!.toJSON());
    expect(shown).toContain('다시 시도');
    expect(shown).not.toContain('Try again');
  } finally { if (own) Object.defineProperty(navigator, 'language', own); else Reflect.deleteProperty(navigator, 'language'); }
});
