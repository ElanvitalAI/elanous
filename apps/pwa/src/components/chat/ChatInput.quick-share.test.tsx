import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { PhoneLook } from '@/lib/phone-look';
import { ChatInput } from './ChatInput';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('a quick text opens the native sheet with its plain text', async () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const sent: unknown[] = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', share: (item: unknown) => { sent.push(item); return Promise.resolve(); } } });
  const client = { fetchResponse: async () => Response.json({ texts: [{ word: 'hello', text: '# Greeting\n\n- Read [guide](https://example.com)' }] }) };
  const daemon = { client: client as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId() {}, setConfig() {} };
  let tree!: ReturnType<typeof create>;
  try {
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><PhoneLook value><ChatInput onSubmit={() => {}} /></PhoneLook></DaemonContext.Provider>); });
    const row = tree.root.findByProps({ 'data-quick-text': 'hello' });
    await act(async () => { row.findByProps({ 'data-el': 'hand-out' }).props.onClick(); expect(sent).toEqual([{ text: 'Greeting\n\n- Read guide (https://example.com)' }]); });
  } finally {
    if (tree) await act(async () => tree.unmount());
    if (old) Object.defineProperty(globalThis, 'navigator', old); else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
