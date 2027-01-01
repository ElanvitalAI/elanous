import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ChatPanel } from './ChatPanel';
import { ChatInput } from './ChatInput';
import { createSession, appendMessage, forkSessionById, listSessions, loadSession } from '../../../../../src/session/index';
import { handleSessionsStoreFork } from '../../../../../src/nexus/api/sessions-store';
import type { MetaApiOpts } from '../../../../../src/nexus/api/meta-api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
let tree: ReactTestRenderer | undefined;
let root = '';
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
  if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete (globalThis as { window?: Window }).window;
  if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else delete (globalThis as { document?: Document }).document;
});

test('selecting an earlier message switches to a fork and replaces the input with its text', async () => {
  root = mkdtempSync(join(tmpdir(), 'chat-back-ui-'));
  const source = createSession({ title: 'original' }, root);
  for (const [role, content] of [['user', 'first'], ['assistant', 'answer'], ['user', 'edit me'], ['assistant', 'later']] as const) {
    appendMessage(source.id, { role, content, ts: '2026-01-01T00:00:00.000Z' }, root);
  }
  const values = new Map<string, string>();
  let confirmed = false;
  let forkCalls = 0;
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { sessionStorage: storage, localStorage: storage, location: { search: '' }, confirm: () => confirmed }) });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible' }) });
  let active = source.id;
  const client = {
    voiceWsUrl: () => '', voiceCost: async () => ({}), connectAcp: () => { throw new Error('no ACP'); },
    subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
    promptStream: () => new Promise(() => {}),
    fetchResponse: async () => Response.json({ items: [], decisions: [], seats: [], messages: [] }),
    fetchJson: async (path: string, init?: RequestInit) => {
      const match = /^\/v1\/sessions\/store\/([^/?]+)(\/fork)?/.exec(path);
      if (!match) return { messages: [] };
      const id = decodeURIComponent(match[1]!);
      if (match[2]) {
        forkCalls++;
        const response = await handleSessionsStoreFork(new Request('http://localhost/fork', init), id, { noAuth: true } as MetaApiOpts, { fork: (sid, opts) => forkSessionById(sid, opts, root) });
        return response.json();
      }
      return { messages: loadSession(id, root)?.messages ?? [] };
    },
  };
  function Host() {
    const [sessionId, setSession] = useState(source.id);
    return <DaemonContext.Provider value={{ client: client as never, config: { baseUrl: 'http://localhost', token: '', provider: 'test' }, sessionId, setSessionId: id => { active = id; setSession(id); }, setConfig: () => {} }}><ChatPanel /></DaemonContext.Provider>;
  }
  await act(async () => { tree = create(<Host />); });
  const textarea = () => tree!.root.findByType('textarea');
  await act(async () => { textarea().props.onChange({ target: { value: 'old draft' } }); });
  const buttons = tree!.root.findAll(node => node.type === 'button' && node.props['aria-label'] === 'Edit and restart from here');
  expect(buttons).toHaveLength(2);
  // Beside the bubble: a row of its own under the message would leave a gap above the answer.
  expect(buttons.map(button => button.parent!.props['data-elanous-message'])).toEqual(['user', 'user']);
  const before = listSessions({}, root);
  await act(async () => { buttons[0]!.props.onClick(); await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(forkCalls).toBe(0);
  expect(listSessions({}, root)).toEqual(before);
  expect(active).toBe(source.id);
  expect(textarea().props.value).toBe('old draft');
  confirmed = true;
  await act(async () => { buttons[1]!.props.onClick(); await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(forkCalls).toBe(1);
  expect(active).not.toBe(source.id);
  expect(textarea().props.value).toBe('edit me');
  expect(loadSession(active, root)?.messages.map(m => m.content)).toEqual(['first', 'answer']);
  expect(loadSession(source.id, root)?.messages.map(m => m.content)).toEqual(['first', 'answer', 'edit me', 'later']);
  await act(async () => { tree!.root.findByType(ChatInput).props.onSubmit('a new question'); });
  const restartWhileAnswering = tree!.root.findAll(node => node.type === 'button' && node.props['aria-label'] === 'Edit and restart from here');
  expect(restartWhileAnswering).not.toEqual([]);
  expect(restartWhileAnswering.every(button => button.props.disabled)).toBe(true);
  expect(forkCalls).toBe(1);
});
