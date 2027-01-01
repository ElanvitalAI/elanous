import { afterEach, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { useState } from 'react';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { AttachmentMeta } from '@/lib/upload-attachment';
import { ChatInput } from './ChatInput';
import { assertTuiSeatAskRestartContract } from '../../../../../test/seat-ask-tui-restart-contract';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const attachment = (id: string): AttachmentMeta => ({ id, filename: `${id}.pdf`, size: 20,
  mediaType: 'application/pdf', downloadUrl: `/v1/attachments/${id}` });
const mounted: Array<ReturnType<typeof create>> = [];
afterEach(async () => { for (const tree of mounted.splice(0)) await act(async () => { tree.unmount(); }); });

type Post = { sessionId: string; recipientId: string; body: string; attachmentIds: string[] };

/** Since #46807 mail to a seat goes over the chat connection, and only to a seat picked from the «@» list. */
async function setup(initial: AttachmentMeta[], outcome: (post: Post) => Promise<unknown>) {
  const posts: Post[] = [];
  const chats: string[] = [];
  const client = { connectAcp: () => ({
    ready: Promise.resolve('chat'), close() {},
    async send(method: string, args: unknown) {
      if (method === 'elanous/mail/thread') return { seats: [{ id: 'MK', title: 'CMO' }, { id: 'TC', title: 'CTO' }], items: [] };
      posts.push(args as Post);
      return outcome(args as Post);
    },
  }) };
  const daemon = { client: client as never, config: { baseUrl: 'http://daemon', token: '', provider: '' },
    sessionId: 'chat', setSessionId: () => {}, setConfig: () => {} };
  function Composer() {
    const [queue, setQueue] = useState(initial);
    return <DaemonContext.Provider value={daemon}><ChatInput onSubmit={(text) => chats.push(text)}
      attachments={queue} onRemoveAttachment={(id) => setQueue((prev) => prev.filter((item) => item.id !== id))}
    /></DaemonContext.Provider>;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Composer />); });
  mounted.push(tree);
  const type = async (text: string) => { await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value: text } }); }); };
  const pick = async (typed: string) => {
    await type(typed);
    await act(async () => { tree.root.findByProps({ 'aria-label': '받는 자리' }).findByType('button').props.onClick(); });
  };
  const send = async () => { await act(async () => { tree.root.findByProps({ 'aria-label': 'Send' }).props.onClick(); }); };
  const chips = () => tree.root.findAllByType('button').filter((button) => /^Remove .*\.pdf$/.test(String(button.props['aria-label'] ?? '')));
  const error = () => tree.root.findAllByProps({ role: 'alert' }).map((node) => node.children.join('')).join('');
  const text = () => tree.root.findByType('textarea').props.value as string;
  return { tree, posts, chats, type, pick, send, chips, error, text };
}
const kept = async (post: Post) => ({ id: 42, seats: [], items: [{ id: 42, from: 'HUMAN-WEB', to: post.recipientId, body: post.body }] });
const UNCONFIRMED = '발송을 확인하지 못했습니다. 대화 내역을 확인해 주세요.';

test('TUI reconnect recovers CTO seat answers and overdue notices', assertTuiSeatAskRestartContract);

test('a picked seat gets the queued attachment id; the mail appears and success clears the chips', async () => {
  const ui = await setup([attachment('file-1')], kept);
  await ui.pick('@cmo'); await ui.type('draft'); await ui.send();
  expect(ui.posts).toEqual([{ sessionId: 'chat', recipientId: 'MK', body: 'draft', attachmentIds: ['file-1'] }]);
  expect(JSON.stringify(ui.tree.root.findByProps({ role: 'log' }).findAllByType('strong').map((node) => node.children))).toContain('MK');
  expect(ui.chips()).toHaveLength(0);
  expect([ui.text(), ui.error()]).toEqual(['', '']);
  expect(ui.chats).toEqual([]);
});

test('«@cto» typed but not picked is an ordinary chat message: nothing is mailed', async () => {
  const ui = await setup([attachment('file-2')], kept);
  await ui.type('@cto draft'); await ui.send();
  expect(ui.posts).toEqual([]);
  expect(ui.chats).toEqual(['@cto draft']);
});

for (const count of [4, 5]) {
  test(`${count} attachments go to the seat in one mail, in their order`, async () => {
    const ids = Array.from({ length: count }, (_, index) => `file-${index}`);
    const ui = await setup(ids.map(attachment), kept);
    await ui.pick('@cmo'); await ui.type('draft'); await ui.send();
    expect(ui.posts.map((post) => post.attachmentIds)).toEqual([ids]);
    expect(ui.chips()).toHaveLength(0);
  });
}

for (const [name, outcome] of [
  ['a refused mail', async () => { throw new Error('unknown attachment'); }],
  ['an answer without a receipt', async () => ({ items: [] })],
] as const) {
  test(`${name} keeps the attachment, the text and the seat, and says so`, async () => {
    const ui = await setup([attachment('file-1')], outcome);
    await ui.pick('@cmo'); await ui.type('draft'); await ui.send();
    expect(ui.error()).toBe(UNCONFIRMED);
    expect(ui.chips()).toHaveLength(1);
    expect(ui.text()).toBe('draft');
    expect(ui.tree.root.findAllByProps({ 'aria-label': 'MK 수신자 제거' }).length).toBeGreaterThan(0);
    expect(ui.chats).toEqual([]);
  });
}

test('a retry sends to the same seat what the box holds now, without an attachment taken out in between', async () => {
  const ui = await setup([attachment('a'), attachment('b')], async () => { throw new Error('lost response'); });
  await ui.pick('@cmo'); await ui.type('draft'); await ui.send();
  await ui.send();
  expect(ui.posts[1]).toEqual(ui.posts[0]!);
  expect(ui.chips()).toHaveLength(2);
  await act(async () => { ui.chips()[0]!.props.onClick(); });
  await ui.send();
  expect(ui.posts[2]).toEqual({ ...ui.posts[0]!, attachmentIds: ['b'] });
});
