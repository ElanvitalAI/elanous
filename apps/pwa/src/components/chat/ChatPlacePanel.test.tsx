// CHAT-PLACE-PANEL — one closed line in the language of the screen, nothing for a chat without a folder.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { ChatPlacePanel } from './ChatPlacePanel';
import type { ChatPlaceView } from '@/lib/sessions-store-api';
import type { DaemonClient } from '@/lib/daemon-client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const speak = (language: string) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => { tree!.unmount(); });
  tree = undefined;
  if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore);
});

const place: ChatPlaceView = { instance: 'prod', origin: 'pwa', folder: 'C:\\work\\3월 부스', instructions: 'AGENTS.md, CLAUDE.md', memory: 'context', results: 3, running: true };
const answers = (...rows: unknown[]) => { const calls: string[] = []; return { calls, client: { fetchJson: async (path: string) => { calls.push(path); const row = rows[Math.min(calls.length, rows.length) - 1]; if (row instanceof Error) throw row; return row; } } as unknown as DaemonClient }; };
const text = () => JSON.stringify(tree!.toJSON());

test('one closed line names the folder; opened, it has the address and the messages and no inner words', async () => {
  speak('ko-KR');
  let opened = 0;
  const { client, calls } = answers({ ok: true, place });
  await act(async () => { tree = create(<ChatPlacePanel sessionId="s1" client={client} projectId="p1" onOpenFolder={() => { opened++; }} />); });
  expect(calls).toEqual(['/v1/sessions/store/s1/place']);
  expect(tree!.root.findByType('details').props.open).toBeUndefined();
  expect(tree!.root.findByType('summary').children.join('')).toBe('이 대화의 폴더 · 3월 부스');
  expect(tree!.root.findByProps({ 'data-place-line': 'messages' }).children.join('')).toBe('메시지 3개');
  for (const inner of ['prod', 'pwa', 'AGENTS.md', 'context', '—']) expect(text()).not.toContain(inner);
  await act(async () => { tree!.root.findByProps({ 'data-place-line': 'folder' }).props.onClick(); });
  expect(opened).toBe(1);
});

test('on an English screen every word is English', async () => {
  speak('en-US');
  const { client } = answers({ ok: true, place: { ...place, folder: '/work/booth', results: 0 } });
  await act(async () => { tree = create(<ChatPlacePanel sessionId="s1" client={client} />); });
  expect(tree!.root.findByType('summary').children.join('')).toBe('Folder of this chat · booth');
  expect(tree!.root.findByProps({ 'data-place-line': 'messages' }).children.join('')).toBe('0 messages');
  expect(text()).not.toMatch(/[가-힣]/u);
});

test('a new chat finds its folder after the first message, and the panel never says that something runs', async () => {
  speak('ko-KR');
  const { client, calls } = answers({ ok: false, error: 'not_found' }, { ok: true, place }, { ok: true, place });
  const at = (turn: boolean) => <ChatPlacePanel sessionId="s1" client={client} turn={turn} />;
  await act(async () => { tree = create(at(false)); });
  expect(tree!.toJSON()).toBeNull();
  for (const turn of [true, false]) {
    await act(async () => { tree!.update(at(turn)); });
    expect(text()).toContain('3월 부스');
    // The record says `running: true` for ten minutes after the last change.
    expect(text()).not.toMatch(/중"/u);
  }
  expect(calls).toHaveLength(3);
});

test('no folder, or no answer from the service, shows nothing', async () => {
  for (const row of [{ ok: true, place: { ...place, folder: '' } }, new Error('gone')]) {
    const { client } = answers(row);
    await act(async () => { tree = create(<ChatPlacePanel sessionId="s2" client={client} />); });
    expect(tree!.toJSON()).toBeNull();
    await act(async () => { tree!.unmount(); });
    tree = undefined;
  }
});

test('another chat never shows the folder of the one before it', async () => {
  speak('ko-KR');
  const { client } = answers({ ok: true, place }, new Promise(() => undefined));
  await act(async () => { tree = create(<ChatPlacePanel sessionId="s1" client={client} />); });
  await act(async () => { tree!.update(<ChatPlacePanel sessionId="s2" client={client} />); });
  expect(tree!.toJSON()).toBeNull();
});
