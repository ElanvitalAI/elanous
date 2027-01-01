import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useState } from 'react';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DaemonClient } from '@/lib/daemon-client';
import { ChatLayout } from './ChatLayout';
import { ChatInput } from './ChatInput';
import { ChatHistory } from './ChatHistory';
import { DaemonSessionHistory } from '../../../../../src/boot/daemon-runtime';
import * as core from '../../../../../src/core-turn/run-core-turn';
import { routeRequest } from '../../../../../src/nexus/api/http-server';
import { createDevProxyRuntimeRef } from '../../../../../src/nexus/api/admin-dev-proxy';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test.each([
  { initial: 'page-stop', early: false },
  { initial: 'early-stop', early: true },
  { initial: '', early: true },
])('the page stops its fallback answer and sends again: $initial early=$early', async ({ initial, early }) => {
  const root = mkdtempSync(join(tmpdir(), 'page-stream-stop-'));
  const oldRoot = process.env.ELANOUS_SESSION_ROOT;
  process.env.ELANOUS_SESSION_ROOT = root;
  const oldFetch = globalThis.fetch;
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { sessionStorage: storage, localStorage: storage, location: { search: '' } }) });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible' }) });
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  let firstSignal: AbortSignal | undefined;
  let releaseRequest!: () => void;
  const requestGate = new Promise<void>(resolve => { releaseRequest = resolve; });
  let requestStarted!: () => void;
  const started = new Promise<void>(resolve => { requestStarted = resolve; });
  let stopped!: () => void;
  const stopCompleted = new Promise<void>(resolve => { stopped = resolve; });
  let calls = 0;
  let stopRequests = 0;
  let stoppedSession: string | undefined;
  let firstRequest = true;
  const sentSessions: Array<string | undefined> = [];
  const brain = spyOn(core, 'runCoreTurn').mockImplementation(async ctx => {
    calls++;
    if (calls === 1) {
      firstSignal = ctx.signal;
      entered();
      await new Promise<void>(resolve => {
        if (ctx.signal?.aborted) resolve();
        else ctx.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      return { stopReason: 'aborted', finalText: '' };
    }
    ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: 'second answer' }]);
    return { stopReason: 'end_turn', finalText: 'second answer' };
  });
  const opts = { metaApi: { history: new DaemonSessionHistory({ diskDir: root }), noAuth: true, toolCwd: root } } as never;
  const proxy = createDevProxyRuntimeRef();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    if (new URL(request.url).pathname === '/v1/prompt/stream') {
      const body = await request.clone().json() as { stop?: boolean; sessionId?: string };
      if (body.stop) { stopRequests += 1; stoppedSession = body.sessionId; }
      else sentSessions.push(body.sessionId);
      if (!body.stop && firstRequest) {
        firstRequest = false;
        requestStarted();
        if (early) await requestGate; // Hold the network request before the service accepts it.
      }
      const response = (await routeRequest(request, opts, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, proxy))!;
      if (body.stop && response.ok) stopped();
      return response;
    }
    return Response.json({ items: [], decisions: [], seats: [], messages: [] });
  }) as typeof fetch;
  const client = new DaemonClient({ baseUrl: 'http://localhost', token: '', provider: 'anthropic' });
  client.connectAcp = () => { throw new Error('chat line unavailable'); };
  client.subscribeChatEvents = () => () => {};
  client.subscribeChatFeedbackEvents = () => () => {};
  let tree: ReactTestRenderer | undefined;
  function Host() {
    const [sessionId, setSessionId] = useState(initial);
    return <DaemonContext.Provider value={{ client, config: { baseUrl: 'http://localhost', token: '', provider: 'anthropic' }, sessionId, setSessionId, setConfig: () => {} }}><ChatLayout /></DaemonContext.Provider>;
  }
  try {
    await act(async () => { tree = create(<Host />); });
    await act(async () => { void tree!.root.findByType(ChatInput).props.onSubmit('first'); await started; });
    if (!early) await act(async () => { await ready; });
    await act(async () => {
      const stop = tree!.root.findByProps({ 'data-elanous-action': 'chat-stop' }).props.onClick;
      stop();
      stop();
    });
    releaseRequest();
    await act(async () => { await ready; await stopCompleted; });
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => { await tree!.root.findByType(ChatInput).props.onSubmit('again'); });
    const messages = tree!.root.findByType(ChatHistory).props.messages as Array<{ text: string }>;
    expect(messages.some(message => message.text === 'second answer')).toBe(true);
    expect(stopRequests).toBe(1);
    expect(stoppedSession).toBeTruthy();
    expect(sentSessions[1]).toBe(stoppedSession);
    expect(calls).toBe(2);
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    brain.mockRestore();
    globalThis.fetch = oldFetch;
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete (globalThis as { window?: Window }).window;
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else delete (globalThis as { document?: Document }).document;
    if (oldRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldRoot;
    rmSync(root, { recursive: true, force: true });
  }
});
