import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { SideQuestion } from './SideQuestion';
import type { ChatRuntimeContext } from '@/lib/chat-runtime';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('failed and empty side answers remain errors and cannot be inserted', async () => {
  let mode = 0;
  const inserted: unknown[] = [];
  const context = { messages: [], sessionId: 'main', provider: 'test', client: { promptStream: async () => {
    if (mode++ === 0) throw new Error('network failed');
    return { text: '', stopReason: 'end_turn' };
  } } } as unknown as ChatRuntimeContext;
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<SideQuestion open context={context} onInsert={m => inserted.push(m)} />); });
  const button = (name: string) => view.root.findAllByType('button').find(b => b.children.includes(name))!;
  await act(async () => { view.root.findByType('textarea').props.onChange({ target: { value: 'Why?' } }); });
  await act(async () => { button('Ask side question').props.onClick(); });
  expect(view.root.findByProps({ role: 'alert' }).children).toEqual(['network failed']);
  await act(async () => { button('Ask side question').props.onClick(); });
  expect(view.root.findByProps({ role: 'alert' }).children).toEqual(['No complete answer came back.']);
  expect(inserted).toEqual([]);
  expect(button('Insert into conversation')).toBeUndefined();
  await act(async () => { view.unmount(); });
});
