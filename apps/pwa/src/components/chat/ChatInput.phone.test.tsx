// PHONE-APP-B — the message box at phone width is one row: +, the words, @, the microphone, send.
import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { PhoneLook } from '@/lib/phone-look';
import { ChatInput } from './ChatInput';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };

test('one row at phone width, with the other tools behind +; two rows elsewhere', async () => {
  const sent: string[] = [];
  let tree!: ReturnType<typeof create>;
  const draw = (phone: boolean) => <DaemonContext.Provider value={daemon}><PhoneLook value={phone}><ChatInput onSubmit={(text) => { sent.push(text); }} tools={<i data-tool="side" />} /></PhoneLook></DaemonContext.Provider>;
  await act(async () => { tree = create(draw(true)); });
  try {
    const row = tree.root.findByProps({ 'data-elanous-composer-row': true });
    const order = row.findAll((node) => typeof node.type === 'string' && (node.type === 'textarea' || (node.type === 'button' && !!node.props['aria-label'])));
    expect(order.map((node) => node.type === 'textarea' ? 'words' : node.props['aria-label'])).toEqual(['More', 'words', 'Call a bot', 'Dictate in Korean', 'Send', 'attach files']);
    const more = () => tree.root.findByProps({ 'data-elanous-composer-more': true });
    expect(more().props.hidden).toBe(true);
    expect(more().findAllByProps({ 'data-tool': 'side' })).toHaveLength(1);
    await act(async () => { row.findByProps({ 'aria-label': 'More' }).props.onClick(); });
    expect(more().props.hidden).toBe(false);
    const words = () => tree.root.findByType('textarea').props.value;
    await act(async () => { row.findByProps({ 'aria-label': 'Call a bot' }).props.onClick(); });
    expect(words()).toBe('@');
    await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value: '안녕' } }); });
    await act(async () => { row.findByProps({ 'aria-label': 'Call a bot' }).props.onClick(); });
    expect(words()).toBe('안녕 @');
    await act(async () => { tree.update(draw(false)); });
    expect(tree.root.findAllByProps({ 'data-elanous-composer-row': true })).toHaveLength(0);
    expect(tree.root.findAllByProps({ 'data-elanous-composer-tools': true })).toHaveLength(1);
    expect(words()).toBe('안녕 @');
  } finally { await act(async () => { tree.unmount(); }); }
});
