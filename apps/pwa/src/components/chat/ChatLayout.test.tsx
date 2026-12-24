import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { useLayoutEffect, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { toast } from 'sonner';
import type { PromptStreamHandlers } from '@/lib/daemon-client';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ChatLayout } from './ChatLayout';
import { assertTuiSeatAskRestartContract } from '../../../../../test/seat-ask-tui-restart-contract';
import { ChatPanel } from './ChatPanel';
import { ChatHistory } from './ChatHistory';
import { ToolApprovalSheet } from '@/components/tool-approval/ToolApprovalSheet';
import { GoalDraftCard } from '@/components/goal/GoalDraftCard';
import { ChatGoalRun } from '@/components/goal/GoalRunCard';
import { goalRunOf, goalStartedIn, markGoalStarted, rememberGoalRun } from '@/lib/goal-entry';
import { DashboardCardGrid } from './DashboardCardGrid';
import { formatChatCard, CHAT_CARD_CONTRACT, type ChatCard } from '../../../../../src/domains/chat-card';
import { DeployConfirmCard } from './DeployConfirmCard';
import { ChatMessageView } from './ChatMessage';
import { ChatInput } from './ChatInput';
import { ChatQueueChips } from './ChatQueueChips';
import { ChatDropOverlay } from './ChatDropOverlay';
import { MobileChatStatus } from './MobileChatStatus';
import { ChatApprovalsChip } from './ChatApprovalsChip';
import { ChatDecisionsChip } from './ChatDecisionsChip';
import { ChatPendingDecision } from './ChatPendingDecision';
import { HideInPublicCapture } from '@/lib/public-capture';
import { SHARE_PREFILL_KEY, writeSharePrefill } from '@/lib/share-prefill';
import { MAX_CHAT_FILE_BYTES, MAX_CHAT_FILES } from '@/lib/chat-paste-drop';
import type { AttachmentMeta } from '@/lib/upload-attachment';
import { answerFailureWords } from '@/lib/answer-failure';
import { requestChatStop } from '@/lib/browser-activity';
import { markChatDone, runningChats } from '@/lib/running-chats';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const originalFetch = globalThis.fetch;
let tree: ReactTestRenderer | undefined;

afterEach(async () => {
  if (tree) await act(async () => { tree!.unmount(); });
  tree = undefined;
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else delete (globalThis as { window?: Window }).window;
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else delete (globalThis as { document?: Document }).document;
  if (originalLocalStorage) Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
  else delete (globalThis as { localStorage?: Storage }).localStorage;
  if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
  else delete (globalThis as { caches?: CacheStorage }).caches;
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else delete (globalThis as { navigator?: Navigator }).navigator;
});

function storage(failSetKey?: string): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      if (key === failSetKey) throw new Error(`storage write rejected: ${key}`);
      values.set(key, value);
    },
    removeItem: (key) => { values.delete(key); },
    clear: () => { values.clear(); },
    key: (index) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  };
}

function sharedCardAttachmentFixture(): AttachmentMeta {
  const source = new File(['card'], 'card.jpg', { type: 'image/jpeg' });
  return { id: 'shared-card', filename: source.name, size: source.size, mediaType: source.type, downloadUrl: '/v1/attachments/shared-card' };
}

async function mount(opts: { acp: boolean; screenHold?: Promise<void>; prefill?: string; width?: number; capture?: boolean; leading?: boolean; deferred?: boolean; mobileSimple?: boolean; actions?: boolean; search?: string; failStorageKey?: string; sessionStore?: Storage; localDraft?: string; cardOutcome?: 'done' | 'failed'; restoreFailure?: boolean; restorePending?: boolean; restoreValue?: Promise<{ messages: Array<{ role: string; content: string }> }>; bare?: boolean; failScreenPrepare?: boolean; screenClosed?: boolean; live?: { stored: Array<{ role: string; content: string }>; running?: unknown }; draft?: (signal: AbortSignal | undefined) => Promise<unknown>; projects?: () => Promise<unknown> }) {
  const sessionStorage = opts.sessionStore ?? storage(opts.failStorageKey);
  const localStorage = storage();
  if (opts.localDraft !== undefined) localStorage.setItem('elanous.pwa.snapshot.chatInput.singleton', JSON.stringify(opts.localDraft));
  const historyCalls: URL[] = [];
  if (opts.prefill) sessionStorage.setItem(SHARE_PREFILL_KEY, opts.prefill);
  const events = new EventTarget();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(events, {
      sessionStorage, localStorage, innerWidth: opts.width ?? 1200,
      location: { search: opts.search ?? (opts.capture ? '?capture=public' : ''), href: `http://localhost:31415/app/chat${opts.search ?? (opts.capture ? '?capture=public' : '')}` },
      history: { state: null, replaceState(_state: unknown, _title: string, url: URL) { historyCalls.push(new URL(url.toString())); } },
    }),
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), opts.bare ? { querySelector: () => ({ getAttribute: () => '1' }) } : {}) });
  const acpConnects: string[] = [];
  const requests: Array<{ method: string; body: unknown }> = [];
  const restoreRequests: string[] = [];
  let rejectRestore: ((error: Error) => void) | undefined;
  const streams: unknown[] = [];
  const turns: Array<{ resolve: (result: { sessionId: string; text: string; stopReason: string }) => void; reject: (reason: Error) => void; signal: AbortSignal }> = [];
  const uploads: Array<{ file: Blob; filename: string }> = [];
  let observerHandlers: PromptStreamHandlers | undefined;
  let inbound: ((payload: unknown) => Promise<unknown>) | undefined;
  const updateHandlers = new Set<(frame: unknown) => void>();
  const approvals = new Map<(params: unknown) => unknown, number>();
  const states = new Set<(state: string, error?: Error) => void>();
  // The daemon sends the running answer before it answers the attach: `ready` comes a little later.
  const live = { state: 'OPEN', onState: (cb: (state: string) => void) => { states.add(cb); cb(live.state); return () => { states.delete(cb); }; } };
  const acp = {
    ...(opts.live ? live : {}),
    get state() { return opts.live ? live.state : undefined; },
    get ready() { return opts.live ? new Promise<string>((r) => { setTimeout(() => {
      const { running } = opts.live!; delete opts.live!.running;
      if (running) for (const handler of updateHandlers) handler({ params: { sessionId: 'session-1', update: running } });
      r('session-1');
    }, 5); }) : undefined; },
    on: (kind: string, handler: (frame: unknown) => void) => {
      if (kind === 'sessionUpdate') updateHandlers.add(handler);
      return () => { updateHandlers.delete(handler); };
    },
    onAny: () => () => {},
    onRequest: (method: string, handler: (payload: unknown) => Promise<unknown>) => {
      if (method === 'session/request_permission') { const at = acpConnects.length; approvals.set(handler, at); return () => { approvals.delete(handler); }; }
      if (method === 'elanous/ask/request') inbound = handler;
      return () => { inbound = undefined; };
    },
    close: () => {},
    send: async (method: string, body: unknown) => {
      requests.push({ method, body });
      if (method === 'elanous/skills/list') return { entries: [{ name: 'omni-crawl', description: '웹 수집' }] };
      if (method === 'elanous/screen') {
        const p = body as { action?: string; app?: string };
        if (p.action === 'prepare') {
          if (opts.screenHold) await opts.screenHold;
          if (opts.failScreenPrepare) throw new Error('connection lost');
          if (p.app === 'EXCEL') return opts.screenClosed ? { ok: false, reason: 'closed', message: 'off' }
            : { ok: true, approvalId: 'apr-1', planHash: 'hash-1', app: 'EXCEL', window: 'Book1 - Excel', text: null, save: false, cells: { rows: [['Item'], ['3'], ['=SUM(A2:A2)']], added: ['A3'], start: 'A1' } };
          return { ok: true, approvalId: 'apr-1', planHash: 'hash-1', app: p.app ?? 'Notepad', text: '안녕', save: true };
        }
        if (p.action === 'run') return {
          ok: true,
          card: {
            kind: 'output-card', status: 'done', title: 'Type and save in Notepad', app: 'Notepad', result: 'Done in Notepad',
            ref: { graph: 'g', run: 'r-1', node: 'n' }, buttons: [], irreversible: [],
            evidence: { mode: 'supervised-hand', steps: 2, frameHashes: [], stopReason: 'done', startedAt: null, endedAt: null },
            replay: { label: 'Replay', href: '' }, focus: { before: 'Notepad', after: 'Notepad', changed: false },
          },
        };
      }
      return { stopReason: 'end_turn' };
    },
  };
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const form = init?.body as FormData;
    const file = form.get('file') as Blob;
    const filename = form.get('filename') as string;
    uploads.push({ file, filename });
    const id = `upload-${uploads.length}`;
    if (filename === 'fail.txt') return { ok: false, status: 500, text: async () => 'failed' } as Response;
    return { ok: true, json: async () => ({
      id, filename, size: file.size,
      mediaType: file.type, downloadUrl: `/v1/attachments/${id}`,
    }) } as Response;
  }) as typeof fetch;
  const client = {
    connectAcp: () => { acpConnects.push('c'); if (!opts.acp) throw new Error('no ACP'); live.state = 'OPEN'; return opts.live ? Object.create(acp) as typeof acp : acp; },
    voiceWsUrl: () => '',
    voiceCost: async () => ({}),
    fetchJson: async (path: string, init?: RequestInit) => {
      restoreRequests.push(path);
      if (path.endsWith('/place')) return { ok: true, place: { folder: '/work/booth', results: 2 } };
      if (opts.live && path.startsWith('/v1/sessions/store/')) return { messages: [...opts.live.stored] };
      if (opts.restoreValue && path === '/v1/sessions/store/session-1?ifExists=1') return opts.restoreValue;
      if (opts.projects && path === '/v1/projects') return opts.projects();
      if (opts.draft && path === '/v1/copilot/draft') return opts.draft(init?.signal ?? undefined);
      if (opts.restorePending && path === '/v1/sessions/store/session-1?ifExists=1') {
        return new Promise((_, reject) => { rejectRestore = reject; });
      }
      if (opts.restoreFailure && path.startsWith('/v1/sessions/store/')) throw new Error('HTTP 503: session store unavailable');
      return { messages: [] };
    },
    fetchResponse: async (path: string) => {
      if (path === '/v1/card-followup') return new Response(JSON.stringify({ id: 'card-followup-1' }), { status: 200 });
      if (path === '/v1/card-followup/card-followup-1') return new Response(JSON.stringify(opts.cardOutcome === 'done'
        ? { status: 'done', replies: ['이름', '회사', '요약'] }
        : { status: 'failed' }), { status: 200 });
      return new Response(JSON.stringify(path === '/v1/decisions?status=open' ? { decisions: opts.actions ? [{ id: 'd1', title: '결정', situation: '상황', options: [{ id: 'yes', label: '진행' }], recommendation: { option: 'yes', why: '필요' } }] : [] } : { items: opts.actions ? [{ graphId: 'g', runId: 'r', nodeId: 'n', message: '승인', since: '', path: [], recent: [] }] : [] }), { status: 200 });
    },
    subscribeChatEvents: (_sessionId: string, handlers: PromptStreamHandlers) => {
      observerHandlers = handlers;
      return () => { observerHandlers = undefined; };
    },
    subscribeChatFeedbackEvents: () => () => {},
    promptStream: async (body: unknown, options?: { signal?: AbortSignal }) => {
      streams.push(body);
      if (opts.deferred) return new Promise<{ sessionId: string; text: string; stopReason: string }>((resolve, reject) => {
        turns.push({ resolve, reject, signal: options!.signal! });
      });
      return { sessionId: 'session-1', text: 'reply', stopReason: 'end_turn' };
    },
  };
  const daemon = {
    client: client as never,
    config: { baseUrl: 'http://localhost:31415', token: '', provider: 'anthropic' },
    sessionId: 'session-1',
    setSessionId: () => {},
    setConfig: () => {},
  };
  const renderChat = (sessionId: string) => <DaemonContext.Provider value={{ ...daemon, sessionId }}><ChatLayout {...(opts.leading ? { leading: <button aria-label="Chats">☰</button> } : {})} {...(opts.mobileSimple ? { mobileSimple: true, mobileActivity: { kind: 'active' as const, run: { subjectId: 'task', runId: 'run-1', origin: 'system' as const, progressLine: '구현 중', progressStatus: 'running' as const, href: '/live-run?run=run-1' }, extraLiveCount: 0 }, conversationButton: <button aria-label="Chats">☰</button> } : {})} /></DaemonContext.Provider>;
  await act(async () => { tree = create(renderChat('session-1')); });
  const input = tree!.root.findByType(ChatInput);
  return { acpConnects, requests, restoreRequests, rejectRestore: (error: Error) => rejectRestore?.(error), switchSession: async (sessionId: string) => { await act(async () => { tree!.update(renderChat(sessionId)); }); }, streams, turns, uploads, input, sessionStorage, historyCalls,
    loseConnection: () => { live.state = 'CLOSED'; for (const cb of [...states]) cb('CLOSED', new Error('socket closed: 1006')); }, approvals: () => [...approvals.keys()], approvalsAt: () => [...approvals.values()],
    observer: () => observerHandlers!, receiveAsk: (payload: unknown) => inbound!(payload),
    receiveUpdate: (sessionId: string, update: unknown) => {
      for (const handler of updateHandlers) handler({ params: { sessionId, update } });
    } };
}

test('TUI reconnect recovers CTO seat answers and overdue notices', assertTuiSeatAskRestartContract);

test('a session store failure is visible instead of being treated as an absent new session', async () => {
  const error = spyOn(toast, 'error').mockImplementation(() => '' as never);
  try {
    const { restoreRequests } = await mount({ acp: false, restoreFailure: true });
    expect(restoreRequests).toContain('/v1/sessions/store/session-1?ifExists=1');
    expect(error).toHaveBeenCalledWith('대화를 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.');
    expect(JSON.stringify(tree!.root.findByType(ChatHistory).props)).not.toContain('session store unavailable');
  } finally { error.mockRestore(); }
});

// WEBCHAT-SESSION-HISTORY-PERSIST — bare 웹채팅도 이제 회원 스코프 /v1/sessions/store/:id 로 이전 대화를 복원한다.
test('bare webchat origin restores the open conversation from the member-scoped session store', async () => {
  const error = spyOn(toast, 'error').mockImplementation(() => '' as never);
  try {
    const { restoreRequests } = await mount({ acp: false, bare: true });
    expect(restoreRequests).toContain('/v1/sessions/store/session-1?ifExists=1');
    expect(error).not.toHaveBeenCalled();
  } finally { error.mockRestore(); }
});

test('a confirmed absent chat session leaves the new conversation empty', async () => {
  const error = spyOn(toast, 'error').mockImplementation(() => '' as never);
  try {
    const { restoreRequests } = await mount({ acp: false });
    expect(restoreRequests).toContain('/v1/sessions/store/session-1?ifExists=1');
    expect(tree!.root.findByType(ChatHistory).props.messages).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  } finally { error.mockRestore(); }
});

test('a failed restore after the chat unmounts does not show a stale error', async () => {
  const error = spyOn(toast, 'error').mockImplementation(() => '' as never);
  try {
    const { rejectRestore, restoreRequests } = await mount({ acp: false, restorePending: true });
    expect(restoreRequests).toContain('/v1/sessions/store/session-1?ifExists=1');
    await act(async () => { tree!.unmount(); });
    tree = undefined;
    await act(async () => { rejectRestore(new Error('HTTP 503: late failure')); });
    expect(error).not.toHaveBeenCalled();
  } finally { error.mockRestore(); }
});

test('a failed restore from the previous session does not warn in the next session', async () => {
  const error = spyOn(toast, 'error').mockImplementation(() => '' as never);
  try {
    const { rejectRestore, restoreRequests, switchSession } = await mount({ acp: false, restorePending: true });
    await switchSession('session-2');
    expect(restoreRequests).toContain('/v1/sessions/store/session-2?ifExists=1');
    await act(async () => { rejectRestore(new Error('HTTP 503: old session failure')); });
    expect(error).not.toHaveBeenCalled();
    expect(tree!.root.findByType(ChatHistory).props.messages).toEqual([]);
  } finally { error.mockRestore(); }
});

test('share target text is staged in the composer on the retained Chat screen', async () => {
  const { input, historyCalls } = await mount({ acp: false, search: '?title=Shared&text=hello&url=https%3A%2F%2Fexample.test&session=session-1' });
  expect(input.findByType('textarea').props.value).toBe('Shared\n\nhello\n\nhttps://example.test');
  expect(historyCalls.at(-1)?.search).toBe('?session=session-1');
});

test('PCH-12 submitted skill command runs through ChatLayout without a plain ACP or prompt turn', async () => {
  const { input, requests, streams } = await mount({ acp: false });
  const calls: Array<{ url: string; body?: unknown }> = [];
  const id = '123e4567-e89b-12d3-a456-426614174000';
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return Response.json(init?.body ? { id } : { status: 'done', ok: true, output: '수집 완료' }, { status: init?.body ? 202 : 200 });
  }) as typeof fetch;
  await act(async () => { input.props.onSubmit('/run-skill omni-crawl 오늘 뉴스'); });
  expect(calls).toEqual([
    { url: 'http://localhost:31415/v1/skills/exec', body: { skill: 'omni-crawl', task: '오늘 뉴스' } },
    { url: `http://localhost:31415/v1/skills/exec/${id}` },
  ]);
  expect(streams).toHaveLength(0);
  expect(requests).toHaveLength(0);
  expect(JSON.stringify(tree!.root.findByType(ChatHistory).props)).toContain('수집 완료');
});

test('PCH-12 ACP skill picker commits a task-first prompt and ChatLayout runs the skill locally', async () => {
  const previousFrame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  globalThis.requestAnimationFrame = (callback) => { callback(0); return 1; };
  try {
    const { input, requests, streams } = await mount({ acp: true });
    const calls: Array<{ url: string; body?: unknown }> = [];
    const id = '123e4567-e89b-12d3-a456-426614174000';
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      return Response.json(init?.body ? { id } : { status: 'done', ok: true, output: '수집 완료' }, { status: init?.body ? 202 : 200 });
    }) as typeof fetch;
    await act(async () => { input.findByType('textarea').props.onChange({ target: { value: '오늘 뉴스 $omni' } }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 230)); });
    expect(requests).toContainEqual({ method: 'elanous/skills/list', body: { sessionId: 'session-1', query: 'omni' } });
    await act(async () => { input.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
    expect(input.findByType('textarea').props.value).toBe('/run-skill omni-crawl 오늘 뉴스 ');
    await act(async () => { input.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
    expect(calls).toEqual([
      { url: 'http://localhost:31415/v1/skills/exec', body: { skill: 'omni-crawl', task: '오늘 뉴스' } },
      { url: `http://localhost:31415/v1/skills/exec/${id}` },
    ]);
    expect(streams).toHaveLength(0);
    expect(requests.some(({ method }) => method === 'session/prompt')).toBe(false);
    expect(JSON.stringify(tree!.root.findByType(ChatHistory).props)).toContain('수집 완료');
  } finally {
    if (previousFrame) Object.defineProperty(globalThis, 'requestAnimationFrame', previousFrame);
    else delete (globalThis as { requestAnimationFrame?: typeof requestAnimationFrame }).requestAnimationFrame;
  }
});

test('pending composer queues FIFO, holds one turn at a time, and chips remove or clear queued turns', async () => {
  const { streams, turns, input } = await mount({ acp: false, deferred: true });
  const send = async (text: string) => {
    await act(async () => { input.findByType('textarea').props.onChange({ target: { value: text } }); });
    await act(async () => { input.findAllByType('button').at(-1)!.props.onClick(); });
  };
  const chips = () => tree!.root.findByType(ChatQueueChips);
  expect(chips().props.queue).toEqual([]);
  await send('first');
  expect(input.findByType('textarea').props.disabled).toBeFalsy();
  await send('second');
  await send('third');
  expect(streams).toHaveLength(1);
  expect(chips().props.queue.map((entry: { text: string }) => entry.text)).toEqual(['second', 'third']);
  await act(async () => { chips().props.onRemove(chips().props.queue[1].id); });
  expect(chips().props.queue.map((entry: { text: string }) => entry.text)).toEqual(['second']);
  await act(async () => { turns[0]!.resolve({ sessionId: 'session-1', text: 'ok', stopReason: 'end_turn' }); });
  expect(streams).toHaveLength(2);
  expect(streams[1]).toEqual({ sessionId: 'session-1', userText: 'second', provider: 'anthropic', chatWidgets: true });
  expect(chips().props.queue).toEqual([]);
  await send('fourth');
  await act(async () => { chips().props.onClear(); });
  await act(async () => { turns[1]!.resolve({ sessionId: 'session-1', text: 'ok', stopReason: 'end_turn' }); });
  expect(streams).toHaveLength(2);
});

test('switching conversation drops old entries and drains only new entries after the old turn ends', async () => {
  const sessionStorage = storage();
  const localStorage = storage();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), { sessionStorage, localStorage, innerWidth: 1200, location: { search: '' } }),
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: new EventTarget() });
  const streams: Array<{ sessionId: string; userText: string }> = [];
  const turns: Array<{ resolve: (result: { sessionId: string; text: string; stopReason: string }) => void }> = [];
  const client = {
    connectAcp: () => { throw new Error('no ACP'); },
    voiceWsUrl: () => '', voiceCost: async () => ({}),
    fetchJson: async () => ({ messages: [] }),
    subscribeChatEvents: () => () => {},
    subscribeChatFeedbackEvents: () => () => {},
    promptStream: (body: { sessionId: string; userText: string }) => {
      streams.push(body);
      return new Promise<{ sessionId: string; text: string; stopReason: string }>((resolve) => turns.push({ resolve }));
    },
  };
  let selectSession!: (id: string) => void;
  const committedQueues: string[][] = [];
  function Host() {
    const [sessionId, setSessionId] = useState('old');
    selectSession = setSessionId;
    useLayoutEffect(() => {
      if (sessionId === 'new') committedQueues.push(tree!.root.findByType(ChatQueueChips).props.queue.map((entry: { text: string }) => entry.text));
    }, [sessionId]);
    return <DaemonContext.Provider value={{
      client: client as never,
      config: { baseUrl: 'http://localhost:31415', token: '', provider: 'anthropic' },
      sessionId, setSessionId, setConfig: () => {},
    }}><ChatLayout /></DaemonContext.Provider>;
  }
  await act(async () => { tree = create(<Host />); });
  const input = () => tree!.root.findByType(ChatInput);
  const chips = () => tree!.root.findByType(ChatQueueChips);
  await act(async () => { input().props.onSubmit('first'); });
  await act(async () => { input().props.onSubmit('old queued'); });
  expect(chips().props.queue.map((entry: { text: string }) => entry.text)).toEqual(['old queued']);
  await act(async () => { selectSession('new'); });
  expect(committedQueues).toEqual([[]]);
  expect(chips().props.queue).toEqual([]);
  await act(async () => { input().props.onSubmit('new question'); });
  await act(async () => { input().props.onSubmit('new follow-up'); });
  expect(chips().props.queue.map((entry: { text: string }) => entry.text)).toEqual(['new question', 'new follow-up']);
  expect(streams.map(({ sessionId, userText }) => ({ sessionId, userText }))).toEqual([{ sessionId: 'old', userText: 'first' }]);
  await act(async () => { turns[0]!.resolve({ sessionId: 'old', text: 'ok', stopReason: 'end_turn' }); });
  expect(streams.map(({ sessionId, userText }) => ({ sessionId, userText }))).toEqual([
    { sessionId: 'old', userText: 'first' }, { sessionId: 'new', userText: 'new question' },
  ]);
  expect(chips().props.queue.map((entry: { text: string }) => entry.text)).toEqual(['new follow-up']);
  await act(async () => { turns[1]!.resolve({ sessionId: 'new', text: 'ok', stopReason: 'end_turn' }); });
  expect(streams.map(({ sessionId, userText }) => ({ sessionId, userText }))).toEqual([
    { sessionId: 'old', userText: 'first' }, { sessionId: 'new', userText: 'new question' },
    { sessionId: 'new', userText: 'new follow-up' },
  ]);
  await act(async () => { turns[2]!.resolve({ sessionId: 'new', text: 'ok', stopReason: 'end_turn' }); });
  await act(async () => { input().props.onSubmit('after switch'); });
  expect(streams.at(-1)).toMatchObject({ sessionId: 'new', userText: 'after switch' });
});

test('each completed turn starts exactly the next queued turn in FIFO order', async () => {
  const { input, streams, turns } = await mount({ acp: false, deferred: true });
  await act(async () => { input.props.onSubmit('first'); });
  await act(async () => { input.props.onSubmit('second'); input.props.onSubmit('third'); });
  expect(streams).toHaveLength(1);
  await act(async () => { turns[0]!.resolve({ sessionId: 'session-1', text: 'ok', stopReason: 'end_turn' }); });
  expect(streams).toHaveLength(2);
  expect((streams[1] as { userText: string }).userText).toBe('second');
  await act(async () => { turns[1]!.resolve({ sessionId: 'session-1', text: 'ok', stopReason: 'end_turn' }); });
  expect(streams).toHaveLength(3);
  expect((streams[2] as { userText: string }).userText).toBe('third');
  await act(async () => { turns[2]!.resolve({ sessionId: 'session-1', text: 'ok', stopReason: 'end_turn' }); });
  expect(streams).toHaveLength(3);
});

test('failed or stopped turn still drains queue; pending attachments and meta commands stay out', async () => {
  const { streams, turns, input } = await mount({ acp: false, deferred: true });
  await act(async () => { input.props.onSubmit('first'); });
  await act(async () => { input.props.onSubmit('after failure'); });
  await act(async () => { turns[0]!.reject(new Error('network')); });
  expect(streams).toHaveLength(2);
  expect((streams[1] as { userText: string }).userText).toBe('after failure');
  await act(async () => { input.props.onSubmit('after stop'); });
  await act(async () => { tree!.root.findByProps({ 'data-elanous-action': 'chat-stop' }).props.onClick(); });
  expect(turns[1]!.signal.aborted).toBe(true);
  expect(tree!.root.findByType(ChatQueueChips).props.queue).toHaveLength(1);
  await act(async () => { turns[1]!.reject(new Error('aborted')); });
  expect((streams[2] as { userText: string }).userText).toBe('after stop');
  await act(async () => { input.props.onSubmit(':help'); input.props.onSubmit('/help'); });
  expect(tree!.root.findByType(ChatQueueChips).props.queue).toEqual([]);
  expect(streams).toHaveLength(3);
  expect(input.props.prefill.text).toBe('/help');
  await act(async () => { input.props.onAttached([{ id: 'file', filename: 'a.txt', size: 1, mediaType: 'text/plain', downloadUrl: '' }]); });
  await act(async () => { input.props.onSubmit('with file'); });
  expect(tree!.root.findByType(ChatQueueChips).props.queue).toEqual([]);
  expect(input.props.attachments).toHaveLength(1);
});

test('a provider timeout reaches a visible failure and clears the streaming placeholder', async () => {
  const error = spyOn(toast, 'error').mockImplementation(() => '' as never);
  try {
    const { turns, input } = await mount({ acp: false, deferred: true, bare: true });
    await act(async () => { input.props.onSubmit('첫 웹채팅'); });
    await act(async () => { turns[0]!.reject(Object.assign(new Error('turn_failed'), { data: { failure: 'busy' } })); });
    expect(error).toHaveBeenCalledWith(answerFailureWords('busy', false));
    const messages = tree!.root.findByType(ChatHistory).props.messages as Array<{ streaming?: boolean; incomplete?: boolean; meta?: { failure?: string } }>;
    expect(messages.some(message => message.incomplete && message.streaming === false && message.meta?.failure === 'busy')).toBe(true);
  } finally { error.mockRestore(); }
});

test('a message sent back to the box leaves the page wait running; a message that is taken ends it', async () => {
  const { turns, input } = await mount({ acp: false, deferred: true });
  (globalThis.document as unknown as { querySelector(selector: string): unknown }).querySelector = selector => selector.includes('data-elanous-browser-wait') ? {} : null;
  await act(async () => { input.props.onSubmit('first'); });
  await act(async () => { input.props.onSubmit('/help'); });
  expect(turns[0]!.signal.aborted).toBe(false);
  await act(async () => { input.props.onSubmit('stop waiting, please'); });
  expect(turns[0]!.signal.aborted).toBe(true);
  expect(tree!.root.findByType(ChatQueueChips).props.queue).toHaveLength(1);
});

test('pending queue caps at five and keeps overflow in composer', async () => {
  const { input, streams } = await mount({ acp: false, deferred: true });
  await act(async () => { input.props.onSubmit('first'); });
  for (let i = 1; i <= 6; i++) await act(async () => { input.props.onSubmit(`line ${i}`); });
  expect(tree!.root.findByType(ChatQueueChips).props.queue).toHaveLength(5);
  expect(input.props.prefill.text).toBe('line 6');
  expect(streams).toHaveLength(1);
});

test('compact header is one 44px row with only the conversation list control (WEB-CHAT-MINIMAL-SURFACE)', async () => {
  await mount({ acp: false, width: 412, leading: true });
  const root = tree!.root;
  const header = root.findByProps({ 'data-elanous-chat-compact-header': '' });
  expect(header.props.className).toContain('h-11 max-h-11');
  expect(header.findAllByProps({ 'aria-label': 'Chats' })).toHaveLength(1);
  expect(header.findAllByType('button')).toHaveLength(1);
  expect(root.findAllByProps({ 'aria-label': '채팅 더보기' })).toHaveLength(0);
  expect(root.findAllByProps({ 'data-elanous-action': 'chat-voice-toggle' })).toHaveLength(0);
  expect(root.findAllByType('details')).toHaveLength(0);
});

test('390px standalone chat: the top row is the menu (conversations, home, settings) — no details fold, chips or voice', async () => {
  await mount({ acp: false, width: 390, mobileSimple: true });
  const root = tree!.root;
  expect(root.findAllByProps({ 'data-elanous-mobile-chat-status': '' })).toHaveLength(1);
  expect(root.findAllByType('details')).toHaveLength(0);
  expect(root.findAllByProps({ 'data-elanous-chat-compact-header': '' })).toHaveLength(0);
  expect(root.findAllByProps({ 'aria-label': '채팅 메뉴' })).toHaveLength(1);
  await act(async () => root.findByProps({ 'aria-label': '채팅 메뉴' }).props.onClick());
  const menu = root.findByProps({ id: 'chat-mobile-menu' });
  expect(menu.findAllByProps({ 'aria-label': 'Chats' })).toHaveLength(1);
  expect(menu.findByProps({ 'aria-label': '채팅 이동' }).findAllByType('a').map((link) => link.props.href)).toEqual(['/', '/settings']);
  expect(menu.findAllByProps({ 'data-elanous-action': 'chat-voice-toggle' })).toHaveLength(0);
  expect(root.findByType(ChatApprovalsChip).props.mobileOpen).toBe(false);
  expect(root.findByType(ChatDecisionsChip).props.mobileOpen).toBe(false);
  expect(root.findByType(ChatHistory).props.mobileSimple).toBe(true);
  expect(root.findAllByType(ChatPendingDecision)).toHaveLength(0);
});

test('390px approval and decision share one chip; opening reveals both actionable lists', async () => {
  await mount({ acp: false, width: 390, mobileSimple: true, actions: true });
  const root = tree!.root;
  expect(root.findByType(MobileChatStatus).props.decisions).toBe(1);
  expect(root.findAllByProps({ 'aria-controls': 'chat-mobile-actions' })).toHaveLength(1);
  const chip = root.findByProps({ 'aria-controls': 'chat-mobile-actions' });
  expect(chip.props['aria-expanded']).toBe(false);
  expect(root.findAllByProps({ 'aria-controls': 'chat-approvals-panel' })).toHaveLength(0);
  expect(root.findAllByProps({ 'aria-controls': 'chat-decisions-panel' })).toHaveLength(0);
  await act(async () => chip.props.onClick());
  expect(root.findByProps({ 'aria-controls': 'chat-mobile-actions' }).props['aria-expanded']).toBe(true);
  expect(root.findAllByProps({ id: 'chat-approvals-panel' })).toHaveLength(1);
  expect(root.findAllByProps({ id: 'chat-decisions-panel' })).toHaveLength(1);
});

test('wide chat has no header row: no id chip, branch, budget, voice, project or details fold (WEB-CHAT-MINIMAL-SURFACE)', async () => {
  await mount({ acp: false, width: 1200, leading: true });
  const root = tree!.root;
  expect(root.findAllByProps({ 'data-elanous-chat-compact-header': '' })).toHaveLength(0);
  expect(root.findAllByProps({ 'aria-label': 'Chats' })).toHaveLength(0);
  expect(root.findByType(ChatHistory).props.mobileSimple).toBe(false);
  expect(root.findAllByType(ChatPendingDecision)).toHaveLength(1);
  expect(root.findAllByType('details')).toHaveLength(0);
  expect(root.findAllByProps({ 'aria-label': '현재 대화 프로젝트' })).toHaveLength(0);
  expect(root.findAllByProps({ 'data-elanous-action': 'chat-now-speak' })).toHaveLength(0);
  expect(root.findAllByProps({ 'data-elanous-action': 'chat-voice-toggle' })).toHaveLength(0);
});

test('stale session adoption keeps the first question and streamed answer on the mounted chat', async () => {
  const sessionStorage = storage();
  const localStorage = storage();
  // GOAL-RUN-SAYS — a goal opened this chat under an id the service then replaces (12-24 Mac: its card never showed)
  const goalRow = { run: 'copilot-1', goal: 'a bakery page', projectId: 'p1', doneWhen: [], deliverable: 'index.html' };
  rememberGoalRun(localStorage, 'stale', goalRow);
  markGoalStarted(localStorage, 'stale');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), { sessionStorage, localStorage, location: { search: '' } }),
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
  let failLoad!: (error: Error) => void;
  let issueSession!: (id: string) => void;
  let finishPrompt!: (result: unknown) => void;
  let selectSession!: (id: string) => void;
  let hostSessionId = '';
  const sent: Array<{ method: string; body: unknown }> = [];
  const chunkHandlers = new Set<(frame: unknown) => void>();
  const sessionHandlers = new Set<(id: string) => void>();
  let staleLeases = 0;
  let promptPending = false;
  let staleClosed = false;
  const ready = (async () => {
    sent.push({ method: 'session/load', body: { sessionId: 'stale' } });
    try { await new Promise<void>((_, reject) => { failLoad = reject; }); } catch { /* unknown session */ }
    sent.push({ method: 'session/new', body: {} });
    const issued = await new Promise<string>((resolve) => { issueSession = resolve; });
    for (const handler of sessionHandlers) handler(issued);
    return issued;
  })();
  const deliverChunk = (text: string) => {
    for (const cb of chunkHandlers) cb({ params: {
      sessionId: 'issued', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    } });
  };
  const client = {
    connectAcp: ({ sessionId, onSession }: { sessionId: string; onSession?: (id: string) => void }) => {
      if (sessionId === 'stale') {
        staleLeases += 1;
        if (onSession) sessionHandlers.add(onSession);
        const ownedHandlers = new Set<(frame: unknown) => void>();
        let released = false;
        return {
          ready,
          on: (kind: string, cb: (frame: unknown) => void) => {
            if (kind === 'sessionUpdate') { ownedHandlers.add(cb); chunkHandlers.add(cb); }
            return () => { ownedHandlers.delete(cb); chunkHandlers.delete(cb); };
          },
          onAny: () => () => {},
          onRequest: () => () => {},
          close: () => {
            if (released) return;
            released = true;
            staleLeases -= 1;
            if (onSession) sessionHandlers.delete(onSession);
            for (const cb of ownedHandlers) chunkHandlers.delete(cb);
            if (staleLeases === 0 && !promptPending) staleClosed = true;
          },
          send: async (method: string, body: unknown) => {
            sent.push({ method, body });
            if (method !== 'session/prompt') return {};
            promptPending = true;
            return new Promise((resolve) => {
              finishPrompt = (result) => {
                promptPending = false;
                resolve(result);
                if (staleLeases === 0) staleClosed = true;
              };
            });
          },
        };
      }
      return {
        ready: Promise.resolve(sessionId),
        on: () => () => {}, onAny: () => () => {}, onRequest: () => () => {},
        close: () => {}, send: async () => ({}),
      };
    },
    voiceWsUrl: () => '', voiceCost: async () => ({}),
    fetchJson: async () => ({ messages: [] }),
    subscribeChatEvents: () => () => {},
    subscribeChatFeedbackEvents: () => () => {},
  };
  function Host() {
    const [sessionId, setSessionId] = useState('stale');
    hostSessionId = sessionId;
    selectSession = setSessionId;
    return <DaemonContext.Provider value={{
      client: client as never,
      config: { baseUrl: 'http://localhost:31415', token: '', provider: 'anthropic' },
      sessionId, setSessionId, setConfig: () => {},
    }}><ChatPanel /></DaemonContext.Provider>;
  }
  await act(async () => { tree = create(<Host />); });
  const question = 'Reply with only the number that is one more than 2378.';
  await act(async () => { tree!.root.findByType(ChatInput).findByType('textarea').props.onChange({ target: { value: question } }); });
  await act(async () => { tree!.root.findByType(ChatInput).findAllByType('button').at(-1)!.props.onClick(); });
  expect(hostSessionId).toBe('stale');
  await act(async () => { failLoad(new Error('unknown session')); });
  expect(sent.map(({ method }) => method)).toContain('session/new');
  await act(async () => { issueSession('issued'); });
  expect(hostSessionId).toBe('issued');
  expect(goalRunOf(localStorage, 'issued')).toEqual(goalRow);
  expect(goalRunOf(localStorage, 'stale')).toBeNull();
  expect(goalStartedIn(localStorage, 'issued')).toBe(true);
  expect(tree!.root.findAllByType(ChatGoalRun).map((node) => node.props.sessionId)).toEqual(['issued']);
  expect(staleClosed).toBe(false);
  expect(sent).toContainEqual({ method: 'session/prompt', body: {
    sessionId: 'issued', prompt: [{ type: 'text', text: question }], _meta: { elanous: { chatWidgets: true } },
  } });
  await act(async () => { deliverChunk('23'); });
  expect(tree!.root.findByType(ChatHistory).props.messages.at(-1).text).toBe('23');
  await act(async () => { deliverChunk('79'); finishPrompt({ stopReason: 'end_turn' }); });
  expect(hostSessionId).toBe('issued');
  expect(staleClosed).toBe(true);
  const messages = tree!.root.findByType(ChatHistory).props.messages as Array<{ role: string; text: string }>;
  expect(messages.map(({ role, text }) => ({ role, text }))).toContainEqual({ role: 'user', text: question });
  expect(messages.map(({ role, text }) => ({ role, text }))).toContainEqual({ role: 'assistant', text: '2379' });
  expect(messages.some(({ text }) => text.startsWith('error:'))).toBe(false);
  await act(async () => { selectSession('other-session'); });
  expect(tree!.root.findByType(ChatHistory).props.messages).toEqual([]);
});

test('mounted chat sends ACP session/prompt with sessionId and prompt only', async () => {
  const { input, requests, streams } = await mount({ acp: true });
  await act(async () => { input.findByType('textarea').props.onChange({ target: { value: 'hello' } }); });
  await act(async () => { input.findAllByType('button').at(-1)!.props.onClick(); });
  expect(requests).toContainEqual({ method: 'session/prompt', body: { sessionId: 'session-1', prompt: [{ type: 'text', text: 'hello' }], _meta: { elanous: { chatWidgets: true } } } });
  expect(streams).toHaveLength(0);
});

// PCH-1(#22785) — 모르는 `/명령`(TUI 이름 포함)은 LLM 으로 보내지 않는다. 경로처럼 생긴 글(두 번째 `/`)만 평문으로 간다.
test('mounted chat handles /help and unsupported slash locally, and leaves path-like text for ACP', async () => {
  const { input, requests, streams } = await mount({ acp: true });
  await act(async () => { input.findByType('textarea').props.onChange({ target: { value: '/help' } }); });
  await act(async () => { input.findAllByType('button').at(-1)!.props.onClick(); });
  expect(requests.filter((request) => request.method === 'session/prompt')).toHaveLength(0);
  expect(streams).toHaveLength(0);
  await act(async () => { input.findByType('textarea').props.onChange({ target: { value: '/run-skill test' } }); });
  await act(async () => { input.findAllByType('button').at(-1)!.props.onClick(); });
  expect(requests.filter((request) => request.method === 'session/prompt')).toHaveLength(0);
  await act(async () => { input.findByType('textarea').props.onChange({ target: { value: '/tmp/a/b' } }); });
  await act(async () => { input.findAllByType('button').at(-1)!.props.onClick(); });
  expect(requests).toContainEqual({ method: 'session/prompt', body: {
    sessionId: 'session-1', prompt: [{ type: 'text', text: '/tmp/a/b' }], _meta: { elanous: { chatWidgets: true } },
  } });
});

test('mounted chat falls back to SSE when ACP is unavailable', async () => {
  const { input, requests, streams } = await mount({ acp: false });
  await act(async () => { input.findByType('textarea').props.onChange({ target: { value: 'fallback' } }); });
  await act(async () => { input.findAllByType('button').at(-1)!.props.onClick(); });
  expect(requests).toHaveLength(0);
  expect(streams).toEqual([{ sessionId: 'session-1', userText: 'fallback', provider: 'anthropic', chatWidgets: true }]);
});

test('mounted minimal chat keeps an answer that was read while it was written, stopped or cut off, on the screen', async () => {
  const { observer } = await mount({ acp: false });
  await act(async () => {
    observer().onTurnBegin?.({ sessionId: 'session-1' });
    observer().onTextDelta?.({ delta: '진행 중', full: '진행 중' });
    observer().onTurnBegin?.({ sessionId: 'session-1' });
    observer().onTextDelta?.({ delta: '부분 답', full: '부분 답' });
    observer().onTurnEnd?.({ sessionId: 'session-1', text: '부분 답', stopReason: 'aborted' });
  });
  const messages = tree!.root.findByType(ChatHistory).props.messages.filter((message: { role: string }) => message.role === 'assistant');
  expect(messages).toHaveLength(2);
  expect(messages[0].incomplete).toBe(true);
  expect(messages[1].incomplete).toBe(true);
  const aboveDetails = (message: (typeof messages)[number]) => {
    const html = renderToStaticMarkup(<ChatMessageView message={message} minimal />);
    return html.split('<details')[0];
  };
  // This one was never open on the screen: where its answer began was not known, so it stays folded.
  expect(messages[0].finalTextStart).toBeUndefined();
  expect(aboveDetails(messages[0])).not.toContain('진행 중');
  // CHAT-STOP-WHILE-WRITING: stopped by the person, what was written stays where it was.
  expect(messages[1].meta.stopReason).toBe('aborted');
  expect(aboveDetails(messages[1])).toContain('부분 답');
  expect(aboveDetails(messages[1])).not.toContain('The answer was cut off');
  expect(aboveDetails({ ...messages[1], meta: { ...messages[1].meta, stopReason: 'error' } })).toMatch(/부분 답.*The answer was cut off/);
  // The nexus says «cancelled» for the same press: the same words, not an error.
  const cancelled = aboveDetails({ ...messages[1], meta: { ...messages[1].meta, stopReason: 'cancelled' } });
  expect(cancelled).toContain('부분 답');
  expect(cancelled).toContain('Answer stopped');
  expect(cancelled).not.toContain('Answer failed');
});

test('share text is displayed in the mounted composer and consumed once', async () => {
  const { sessionStorage } = await mount({ acp: true, prefill: 'Shared question' });
  const textarea = tree!.root.findByType('textarea');
  expect(textarea.props.value).toBe('Shared question');
  expect(sessionStorage.getItem(SHARE_PREFILL_KEY)).toBeNull();
});

test('a completed Share Target handoff reaches a composer that mounted before the upload finished', async () => {
  const { sessionStorage } = await mount({ acp: false });
  await act(async () => { writeSharePrefill('text from completed handoff'); });
  expect(tree!.root.findByType('textarea').props.value).toBe('text from completed handoff');
  expect(sessionStorage.getItem(SHARE_PREFILL_KEY)).toBeNull();
});

test('a late Share Target text handoff preserves text the user has already typed', async () => {
  const { input, sessionStorage } = await mount({ acp: false });
  const textarea = input.findByType('textarea');
  await act(async () => { textarea.props.onChange({ target: { value: 'my draft' } }); });
  await act(async () => { writeSharePrefill('late shared text'); });
  expect(tree!.root.findByType('textarea').props.value).toBe('my draft');
  expect(sessionStorage.getItem(SHARE_PREFILL_KEY)).toBe('late shared text');
});

test('a URL Share Target handoff preserves a restored composer draft and remains staged', async () => {
  const { sessionStorage } = await mount({
    acp: false,
    search: '?title=Shared&text=hello&url=https%3A%2F%2Fexample.test',
    localDraft: 'draft restored from snapshot',
  });
  expect(tree!.root.findByType('textarea').props.value).toBe('draft restored from snapshot');
  expect(sessionStorage.getItem(SHARE_PREFILL_KEY)).toBe('Shared\n\nhello\n\nhttps://example.test');
});

test('uploaded Share Target attachments survive a Chat remount after source cache acknowledgement', async () => {
  const id = 'chat-layout-refresh-after-upload';
  const fileKey = `/__share/${id}/0/shared.txt`;
  const entries = new Map<string, Response>();
  const cache = {
    match: async (key: string) => entries.get(key)?.clone(),
    put: async (key: string, response: Response) => { entries.set(key, response.clone()); },
    delete: async (key: string) => entries.delete(key),
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { keys: async () => ['elanous-pwa-share-target-test'], open: async () => cache },
  });
  entries.set(`/__share/${id}/manifest.json`, new Response(JSON.stringify({
    id, ts: 1, title: '', text: '', url: '',
    files: [{ index: ''.length, cacheUrl: fileKey, filename: 'shared.txt', type: 'text/plain', size: 'shared'.length }],
  }), { headers: { 'content-type': 'application/json' } }));
  entries.set(fileKey, new Response('shared'));
  const sessionStore = storage();

  await mount({ acp: false, search: `?shared=${id}`, sessionStore });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const staged = JSON.parse(sessionStore.getItem('elanous.pwa.shareAttachments') ?? '[]') as AttachmentMeta[];
  expect(staged).toHaveLength(1);
  expect(entries.has(fileKey)).toBe(false);

  await act(async () => { tree!.unmount(); });
  tree = undefined;
  await mount({ acp: false, sessionStore });
  expect(tree!.root.findByType(ChatInput).props.attachments).toEqual(staged);
});

test('Share Target file stays in Cache Storage when attachment metadata cannot be persisted', async () => {
  const id = 'chat-layout-storage-failure';
  const fileKey = `/__share/${id}/0/shared.txt`;
  const entries = new Map<string, Response>();
  const cache = {
    match: async (key: string) => entries.get(key)?.clone(),
    put: async (key: string, response: Response) => { entries.set(key, response.clone()); },
    delete: async (key: string) => entries.delete(key),
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { keys: async () => ['elanous-pwa-share-target-test'], open: async () => cache },
  });
  entries.set(`/__share/${id}/manifest.json`, new Response(JSON.stringify({
    id, ts: 1, title: '', text: '', url: '',
    files: [{ index: ''.length, cacheUrl: fileKey, filename: 'shared.txt', type: 'text/plain', size: 'shared'.length }],
  }), { headers: { 'content-type': 'application/json' } }));
  entries.set(fileKey, new Response('shared'));

  await mount({ acp: false, search: `?shared=${id}`, failStorageKey: 'elanous.pwa.shareAttachments' });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(entries.has(fileKey)).toBe(true);
  expect(entries.has(`/__share/${id}/manifest.json`)).toBe(true);
});

test('failed business-card followup keeps the staged Share Target attachment metadata', async () => {
  const sessionStore = storage();
  const attachment = sharedCardAttachmentFixture();
  sessionStore.setItem('elanous.pwa.shareAttachments', JSON.stringify([attachment]));
  const { input } = await mount({ acp: false, sessionStore, cardOutcome: 'failed' });
  await act(async () => { await input.props.onSubmit('명함'); });
  expect(sessionStore.getItem('elanous.pwa.shareAttachments')).toBe(JSON.stringify([attachment]));
  expect(input.props.attachments).toContainEqual(attachment);
});

test('completed business-card followup consumes the staged Share Target attachment metadata', async () => {
  const sessionStore = storage();
  const attachment = sharedCardAttachmentFixture();
  sessionStore.setItem('elanous.pwa.shareAttachments', JSON.stringify([attachment]));
  const { input } = await mount({ acp: false, sessionStore, cardOutcome: 'done' });
  await act(async () => { await input.props.onSubmit('명함'); });
  expect(sessionStore.getItem('elanous.pwa.shareAttachments')).toBeNull();
});

test('outer chat paste preserves text and uploads file items as queued attachments', async () => {
  const { uploads, input } = await mount({ acp: true });
  const area = tree!.root.findByType(ChatLayout).findByType('div');
  const screenshot = new File(['png'], '', { type: 'image/png' });
  let prevented = 0;
  const preventDefault = () => { prevented++; };
  await act(async () => { area.props.onPaste({ clipboardData: {
    items: [{ kind: 'string', getAsFile: () => null }], files: [],
  }, preventDefault }); });
  expect(prevented).toBe(0);
  expect(uploads).toHaveLength(0);
  await act(async () => { area.props.onPaste({ clipboardData: {
    items: [{ kind: 'file', getAsFile: () => screenshot }], files: [screenshot],
  }, preventDefault }); });
  expect(prevented).toBe(1);
  expect(uploads).toHaveLength(1);
  expect(uploads[0]!.filename).toMatch(/^paste-\d+\.png$/);
  expect(input.props.attachments.map((entry: { filename: string }) => entry.filename)).toEqual([uploads[0]!.filename]);
  const oversized = new File(['huge'], 'huge.png', { type: 'image/png' });
  Object.defineProperty(oversized, 'size', { value: MAX_CHAT_FILE_BYTES + 1 });
  await act(async () => { area.props.onPaste({ clipboardData: {
    items: [{ kind: 'file', getAsFile: () => oversized }], files: [oversized],
  }, preventDefault }); });
  expect(prevented).toBe(2);
  expect(uploads).toHaveLength(1);
});

test('outer chat only captures file drags/drops and queues successful uploads from a limited batch', async () => {
  const { uploads, input } = await mount({ acp: true });
  const area = tree!.root.findByType(ChatLayout).findByType('div');
  let prevented = 0;
  const preventDefault = () => { prevented++; };
  const text = { types: ['text/plain'], files: [] };
  await act(async () => {
    area.props.onDragOver({ dataTransfer: text, preventDefault });
    area.props.onDrop({ dataTransfer: text, preventDefault });
  });
  expect(prevented).toBe(0);
  const large = new File(['large'], 'large.bin');
  Object.defineProperty(large, 'size', { value: MAX_CHAT_FILE_BYTES + 1 });
  const files = [large, new File(['bad'], 'fail.txt'),
    ...Array.from({ length: MAX_CHAT_FILES + 1 }, (_, i) => new File(['ok'], `file-${i}.txt`))];
  const transfer = { types: ['Files', 'text/plain'], files };
  await act(async () => {
    area.props.onDragOver({ dataTransfer: transfer, preventDefault });
    area.props.onDrop({ dataTransfer: transfer, preventDefault });
  });
  expect(prevented).toBe(2);
  expect(uploads.map((upload) => upload.filename)).toEqual(files.slice(1, MAX_CHAT_FILES + 1).map((file) => file.name));
  expect(input.props.attachments.map((entry: { filename: string }) => entry.filename))
    .toEqual(files.slice(2, MAX_CHAT_FILES + 1).map((file) => file.name));
});

test('file drag overlay stays visible across children, closes on exit/drop/dragend, and ignores text', async () => {
  const { input, uploads } = await mount({ acp: true });
  const area = tree!.root.findByType(ChatLayout).findByType('div');
  const file = new File(['hello'], 'hello.txt');
  const transfer = { types: ['Files'], files: [file] };
  const text = { types: ['text/plain'], files: [] };
  const overlay = () => tree!.root.findAllByType(ChatDropOverlay);
  const preventDefault = () => {};

  expect(overlay()).toHaveLength(0);
  await act(async () => { area.props.onDragEnter({ dataTransfer: text }); });
  expect(overlay()).toHaveLength(0);
  await act(async () => { area.props.onDragEnter({ dataTransfer: transfer }); });
  expect(overlay()).toHaveLength(1);
  const surface = overlay()[0]!.findByType('div');
  expect(surface.props.className).toContain('pointer-events-none');
  expect(overlay()[0]!.findAllByType('p').map((p) => Array.isArray(p.props.children) ? p.props.children.join('') : p.props.children)).toEqual([
    '여기에 놓으면 첨부', `파일 ${MAX_CHAT_FILES}개까지 · 파일당 최대 10MiB`,
  ]);
  await act(async () => { area.props.onDragEnter({ dataTransfer: transfer }); });
  await act(async () => { area.props.onDragLeave({ dataTransfer: transfer }); });
  expect(overlay()).toHaveLength(1);
  await act(async () => { area.props.onDragLeave({ dataTransfer: transfer }); });
  expect(overlay()).toHaveLength(0);

  await act(async () => { area.props.onDragEnter({ dataTransfer: transfer }); });
  await act(async () => { area.props.onDrop({ dataTransfer: transfer, preventDefault }); });
  expect(overlay()).toHaveLength(0);
  expect(uploads.map((entry) => entry.filename)).toEqual(['hello.txt']);
  expect(input.props.attachments.map((entry: { filename: string }) => entry.filename)).toEqual(['hello.txt']);

  await act(async () => { area.props.onDragEnter({ dataTransfer: transfer }); });
  await act(async () => { (globalThis.window as Window).dispatchEvent(new Event('dragend')); });
  expect(overlay()).toHaveLength(0);
});

test('Chat about this fills the composer after mount', async () => {
  const { sessionStorage, receiveAsk } = await mount({ acp: true });
  const { AskQuestionSheet } = await import('@/components/ask-user-question/AskQuestionSheet');
  let result!: Promise<unknown>;
  await act(async () => {
    result = receiveAsk({ id: 'ask-1', request: { questions: [
      { id: 'q1', header: 'Question', question: 'What now?', options: [] },
    ] } });
  });
  const sheet = tree!.root.findByType(AskQuestionSheet);
  await act(async () => { sheet.props.onChatAboutThis(); });
  expect(await result).toEqual({ answers: {}, cancelled: true });
  expect(tree!.root.findByType('textarea').props.value).toBe('[ Q: What now? ]\n\n');
  expect(sessionStorage.getItem(SHARE_PREFILL_KEY)).toBeNull();
});

test('deployment confirmation uses its own chat card and defaults to N', async () => {
  const { receiveAsk, input, requests } = await mount({ acp: true });
  await act(async () => { input.props.onSubmit('배포해줘'); });
  expect(requests).toContainEqual({ method: 'session/prompt', body: {
    sessionId: 'session-1', prompt: [{ type: 'text', text: '배포해줘' }], _meta: { elanous: { chatWidgets: true } },
  } });
  const { AskQuestionSheet } = await import('@/components/ask-user-question/AskQuestionSheet');
  const payload = { id: 'deploy-confirm', request: { questions: [{ id: 'confirm', header: '배포', question: '시뮬레이션 PASS. 공개 발행할까요?',
    options: [{ label: 'y', description: '' }, { label: 'N', description: '' }], includeOther: false, default: 'N' }] } };
  let reply!: Promise<unknown>;
  await act(async () => { reply = receiveAsk(payload); });
  expect(tree!.root.findByType(AskQuestionSheet).props.request).toBeNull();
  const card = tree!.root.findByType(DeployConfirmCard);
  expect(card.props.question).toContain('시뮬레이션 PASS');
  await act(async () => { card.props.onNo(); });
  expect(await reply).toEqual({ answers: { confirm: 'N' } });
  expect(tree!.root.findAllByType(DeployConfirmCard)).toHaveLength(0);
  await act(async () => { reply = receiveAsk({ ...payload, id: 'deploy-confirm-2' }); });
  await act(async () => { tree!.root.findByType(DeployConfirmCard).props.onYes(); });
  expect(await reply).toEqual({ answers: { confirm: 'y' } });
});

test('lecture extraction failure restores selected file and composer text', async () => {
  const { input, streams } = await mount({ acp: false });
  const note = { id: 'att-abc-def', filename: 'lecture.md', size: new Blob(['강의']).size, mediaType: 'text/markdown', downloadUrl: '/v1/attachments/att-abc-def' };
  globalThis.fetch = (async () => new Response('', { status: 422 })) as unknown as typeof fetch;
  await act(async () => { input.props.onAttached([note]); });
  await act(async () => { await input.props.onSubmit('삼성전자 강의 요약'); });
  expect(input.props.attachments).toEqual([note]);
  expect(input.props.prefill.text).toBe('삼성전자 강의 요약');
  expect(streams).toHaveLength(0);
});

test('lecture text reaches the turn without its raw attachment path', async () => {
  const { input, streams } = await mount({ acp: false });
  const note = { id: 'att-abc-def', filename: 'lecture.md', size: new Blob(['강의']).size, mediaType: 'text/markdown', downloadUrl: '/v1/attachments/att-abc-def', path: '/tmp/lecture.md' };
  globalThis.fetch = (async () => Response.json({ text: '삼성전자 | 목표가 80,000원\napi_key=***', truncated: false })) as unknown as typeof fetch;
  await act(async () => { input.props.onAttached([note]); });
  await act(async () => { await input.props.onSubmit('강의 요약'); });
  const body = streams[0] as { userText: string };
  expect(body.userText).toContain('삼성전자 | 목표가 80,000원');
  expect(body.userText).toContain('api_key=***');
  expect(body.userText).not.toContain('/tmp/lecture.md');
});

test('bare webchat compact menu has no dead home/settings links and no unresponsive conversation list button', async () => {
  await mount({ acp: false, width: 390, mobileSimple: true, bare: true });
  const root = tree!.root;
  await act(async () => root.findByProps({ 'aria-label': '채팅 메뉴' }).props.onClick());
  const menu = root.findByProps({ id: 'chat-mobile-menu' });
  expect(menu.findAllByProps({ 'aria-label': '채팅 이동' })).toHaveLength(0);
  expect(menu.findAllByProps({ 'aria-label': 'Chats' })).toHaveLength(0);
});

test('bare webchat origin (server meta) never opens ACP and runs the turn over SSE', async () => {
  const { acpConnects, input, requests, streams } = await mount({ acp: true, bare: true });
  expect(acpConnects).toHaveLength(0);
  await act(async () => { input.findByType('textarea').props.onChange({ target: { value: 'hello' } }); });
  await act(async () => { input.findAllByType('button').at(-1)!.props.onClick(); });
  expect(acpConnects).toHaveLength(0);
  expect(requests.filter((r) => r.method === 'session/prompt')).toHaveLength(0);
  expect(streams).toHaveLength(1);
});

test('restored question remains visible when an active answer attaches first', async () => {
  let resolveRestore!: (value: { messages: Array<{ role: string; content: string }> }) => void;
  const restoreValue = new Promise<{ messages: Array<{ role: string; content: string }> }>((resolve) => { resolveRestore = resolve; });
  const { receiveUpdate } = await mount({ acp: true, restoreValue });
  await act(async () => {
    receiveUpdate('session-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' }, _meta: { elanousTurn: { phase: 'begin', text: 'Half answer' } } });
  });
  await act(async () => { resolveRestore({ messages: [{ role: 'user', content: 'My question' }] }); await restoreValue; });
  const messages = tree!.root.findByType(ChatHistory).props.messages as Array<{ role: string; text: string }>;
  expect(messages.map(({ role, text }) => ({ role, text }))).toEqual([
    { role: 'user', text: 'My question' },
    { role: 'assistant', text: 'Half answer' },
  ]);
  expect(tree!.root.findAllByProps({ 'data-elanous-action': 'chat-stop' })).toHaveLength(1);
});

test('an observed ACP answer exposes Stop and cancels its session', async () => {
  const { receiveUpdate, requests } = await mount({ acp: true });
  expect(tree!.root.findAllByProps({ 'data-elanous-action': 'chat-stop' })).toHaveLength(0);
  // The page attached after the turn began, so it never saw the begin event.
  await act(async () => {
    receiveUpdate('session-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Partial answer' } });
  });
  await act(async () => { tree!.root.findByProps({ 'data-elanous-action': 'chat-stop' }).props.onClick(); });
  expect(requests).toContainEqual({ method: 'session/cancel', body: { sessionId: 'session-1' } });
  await act(async () => { receiveUpdate('session-1', { sessionUpdate: 'elanous_turn_end', stopReason: 'cancelled' }); });
  expect(tree!.root.findAllByProps({ 'data-elanous-action': 'chat-stop' })).toHaveLength(0);
});

test('normal origin keeps the ACP path (connectAcp opened, no SSE turn)', async () => {
  const { acpConnects, input, streams } = await mount({ acp: true });
  expect(acpConnects.length).toBeGreaterThan(0);
  await act(async () => { input.findByType('textarea').props.onChange({ target: { value: 'hello' } }); });
  await act(async () => { input.findAllByType('button').at(-1)!.props.onClick(); });
  expect(streams).toHaveLength(0);
});

test('DESKTOP-SIMPLE-MODE: Stop on the browser widget (elanous:chat-stop) aborts the running turn once', async () => {
  const { input, turns } = await mount({ acp: false, deferred: true });
  await act(async () => { input.props.onSubmit('find the price'); });
  expect(turns[0]!.signal.aborted).toBe(false);
  await act(async () => { requestChatStop(globalThis.window as Window); });
  expect(turns[0]!.signal.aborted).toBe(true);
  await act(async () => { turns[0]!.reject(new Error('aborted')); });
  // No turn left: a later stop asks nothing of a finished turn.
  await act(async () => { requestChatStop(globalThis.window as Window); });
  expect(turns).toHaveLength(1);
});

test('DESKTOP-SIMPLE-MODE Running: the turn\'s conversation is running from its start to its end (done · error · Stop)', async () => {
  // Earlier tests leave turns that never end (their deferred answers are never settled): start from an empty list.
  for (const r of runningChats()) while (runningChats().some((x) => x.sessionId === r.sessionId)) markChatDone(r.sessionId);
  const { input, turns } = await mount({ acp: false, deferred: true });
  const ids = () => runningChats().map((r) => r.sessionId);
  await act(async () => { input.props.onSubmit('first'); });
  expect(ids()).toEqual(['session-1']);
  await act(async () => { turns[0]!.resolve({ sessionId: 'session-1', text: 'ok', stopReason: 'end_turn' }); });
  expect(ids()).toEqual([]);
  await act(async () => { input.props.onSubmit('second'); });
  expect(ids()).toEqual(['session-1']);
  await act(async () => { turns[1]!.reject(new Error('network')); });
  expect(ids()).toEqual([]);
  await act(async () => { input.props.onSubmit('third'); });
  await act(async () => { tree!.root.findByProps({ 'data-elanous-action': 'chat-stop' }).props.onClick(); });
  await act(async () => { turns[2]!.reject(new Error('aborted')); });
  expect(ids()).toEqual([]);
});

test('the chat layout wires assistant dashboard cards into the grid', async () => {
  await mount({ acp: true });
  const card = { card: CHAT_CARD_CONTRACT, kind: 'pr-status', version: 1, source: { adapters: ['github'], at: 'now' }, actions: [],
    data: { number: 1, title: 'Grid card', url: 'https://example.com', state: 'open', head: { sha: '0123456789abcdef' },
      stages: ['review', 'checks', 'queue', 'merge'].map(id => ({ id, state: 'pending' })), links: [] },
    placement: { zone: 'dashboard', size: 'm' } } as ChatCard;
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:conductor-note', { detail: { id: 'grid-card', text: formatChatCard(card), sessionId: 'session-1' } })); });
  expect(tree!.root.findByType(DashboardCardGrid).props.messages.some((message: { id: string }) => message.id === 'grid-card')).toBe(true);
  expect(tree!.root.findByProps({ 'data-dashboard-card': 'pr-status' }).findByType('strong').children).toEqual(['Grid card']);
});

// DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT — a conductor result joins this very conversation (once per id) and stays there.
test('a conductor note joins its own conversation once and never another one', async () => {
  const { switchSession } = await mount({ acp: true });
  const send = async (detail: unknown) => { await act(async () => { (globalThis.window as Window).dispatchEvent(new CustomEvent('elanous:conductor-note', { detail })); }); };
  const shown = () => (tree!.root.findByType(ChatHistory).props.messages as Array<{ id: string; role: string; text: string }>).map(({ id, role, text }) => ({ id, role, text }));
  const note = { id: 'm-conductor-1', text: 'claude · Waiting for you\ncodex · Running', sessionId: 'session-1' };
  await send(note);
  await send(note);
  await send({ id: 'm-conductor-2', text: 'from another chat', sessionId: 'session-2' });
  await send({ id: 7, text: 'bad', sessionId: 'session-1' });
  await send({ id: 'm-conductor-3', text: 'no conversation' });
  expect(shown()).toEqual([{ id: 'm-conductor-1', role: 'assistant', text: 'claude · Waiting for you\ncodex · Running' }]);
  await switchSession('session-2');
  await send({ id: 'm-conductor-4', text: 'late note of the first chat', sessionId: 'session-1' });
  expect(shown().some((message) => message.id === 'm-conductor-4')).toBe(false);
  await send({ id: 'm-conductor-5', text: 'this chat', sessionId: 'session-2' });
  expect(shown().filter((message) => message.id.startsWith('m-conductor')).map((message) => message.id)).toContain('m-conductor-5');
});

test('BROWSER-PAGE-CONTEXT-CHIP-NEXT: table chip stays local, replaces selection and transmits only on Send', async () => {
  const { input, streams, requests, uploads } = await mount({ acp: false });
  const attach = async (text: string, kind: string) => {
    await act(async () => {
      const event = new CustomEvent('elanous:browser-selection', { cancelable: true, detail: { text, kind } });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
  };
  await attach('Old selection', 'selection');
  await attach('Item\tCount\nApples\t12', 'table');
  expect(input.props.attachments).toHaveLength(1);
  expect(input.props.attachments[0].filename).toStartWith('Table');
  expect(streams).toHaveLength(0);
  expect(requests.filter(r => r.method === 'session/prompt')).toHaveLength(0);
  expect(uploads).toHaveLength(0);
  await act(async () => { await input.props.onSubmit('Explain this table'); });
  expect(streams).toHaveLength(1);
  expect((streams[0] as { userText: string }).userText).toContain('Item\tCount\nApples\t12');
  expect((streams[0] as { userText: string }).userText).not.toContain('Old selection');
  expect(input.props.attachments).toHaveLength(0);
  await attach('Removed table', 'table');
  await act(async () => { input.props.onRemoveAttachment(input.props.attachments[0].id); });
  await act(async () => { await input.props.onSubmit('No attachment'); });
  expect((streams[1] as { userText: string }).userText).toBe('No attachment');
  expect(uploads).toHaveLength(0);
});

test('SKYDIVE-APP-ENTRY: typing :screen into ChatLayout renders StartCard and Approve once sends daemon run', async () => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 Elanous Electron/31.0.0' } });
  const { requests } = await mount({ acp: true });
  const textarea = tree!.root.findByType('textarea');
  await act(async () => { textarea.props.onChange({ target: { value: ':screen Notepad: type "안녕" and save', style: { height: '' }, scrollHeight: 40 } }); });
  await act(async () => { textarea.props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => {} }); });
  const screenReqs = () => requests.filter(r => r.method === 'elanous/screen');
  expect(screenReqs()).toHaveLength(1);
  expect(screenReqs()[0]!.body).toMatchObject({ action: 'prepare', app: 'Notepad' });
  const approve = tree!.root.find((node) => node.type === 'button' && node.props['data-elanous-action'] === 'screen-approve');
  expect(approve.children).toContain('Approve once');
  await act(async () => { approve.props.onClick(); });
  expect(screenReqs()).toHaveLength(2);
  expect(screenReqs()[1]!.body).toMatchObject({ action: 'run', approvalId: 'apr-1', planHash: 'hash-1', app: 'Notepad' });
  expect(tree!.root.findAll((node) => node.props['data-elanous-screen-running'] === true)).toHaveLength(0);
});

test('SKYDIVE-EXCEL-BY-WORDS: a plain sentence shows its cells first, and approval sends back exactly that list', async () => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 Elanous Electron/31.0.0' } });
  const { requests } = await mount({ acp: true });
  const say = '이 표를 엑셀에 채워 줘: Item 3';
  const textarea = tree!.root.findByType('textarea');
  await act(async () => { textarea.props.onChange({ target: { value: say, style: { height: '' }, scrollHeight: 40 } }); });
  await act(async () => { textarea.props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => {} }); });
  const sent = () => requests.filter(r => r.method === 'elanous/screen').map(r => r.body as Record<string, unknown>);
  expect(sent()).toMatchObject([{ action: 'prepare', app: 'EXCEL', say }]);
  expect(tree!.root.find(node => node.props['data-elanous-screen-window'] === true).children).toEqual(['Book1 - Excel']);
  const cells = tree!.root.find(node => node.props['data-elanous-screen-cells'] === true).findAllByType('td');
  expect(cells.map(cell => [cell.children.join(''), !!cell.props['data-added']])).toEqual([['Item', false], ['3', false], ['=SUM(A2:A2)', true]]);
  expect((tree!.root.findByType(ChatHistory).props.messages as Array<{ role: string; text: string }>).filter(m => m.role === 'user').map(m => m.text)).toEqual([say]);
  await act(async () => { tree!.root.find(node => node.type === 'button' && node.props['data-elanous-action'] === 'screen-approve').props.onClick(); });
  expect(sent()[1]).toMatchObject({ action: 'run', approvalId: 'apr-1', planHash: 'hash-1', app: 'EXCEL', say, rows: [['Item'], ['3'], ['=SUM(A2:A2)']] });
});

for (const late of [false, true]) test(`SKYDIVE-APP-ENTRY: leaving the conversation drops its ${late ? 'late card' : 'open card'} and starts nothing`, async () => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 Elanous Electron/31.0.0' } });
  let answer = () => {};
  const { requests, switchSession } = await mount({ acp: true, ...(late ? { screenHold: new Promise<void>(resolve => { answer = resolve; }) } : {}) });
  const textarea = tree!.root.findByType('textarea');
  await act(async () => { textarea.props.onChange({ target: { value: '이 표를 엑셀에 채워 줘: Item 3', style: { height: '' }, scrollHeight: 40 } }); });
  await act(async () => { textarea.props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => {} }); });
  const cards = () => tree!.root.findAll(node => node.props['data-elanous-screen-start-card'] === true);
  const approve = late ? null : tree!.root.find(node => node.type === 'button' && node.props['data-elanous-action'] === 'screen-approve').props.onClick;
  expect(cards().length > 0).toBe(!late);
  await switchSession('session-2');
  await act(async () => { answer(); approve?.(); await new Promise(resolve => setTimeout(resolve, 5)); });
  expect(cards()).toHaveLength(0);
  expect(requests.filter(r => r.method === 'elanous/screen').map(r => (r.body as { action: string }).action)).toEqual(['prepare']);
  expect((tree!.root.findByType(ChatHistory).props.messages as Array<{ text: string }>).some(m => m.text.includes('Item 3'))).toBe(false);
});

test('SKYDIVE-EXCEL-BY-WORDS: where screen control is off the same sentence is an ordinary chat message', async () => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 Elanous Electron/31.0.0' } });
  const { requests } = await mount({ acp: true, screenClosed: true });
  const say = '이 표를 엑셀에 채워 줘: Item 3';
  const textarea = tree!.root.findByType('textarea');
  await act(async () => { textarea.props.onChange({ target: { value: say, style: { height: '' }, scrollHeight: 40 } }); });
  await act(async () => { textarea.props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => {} }); });
  expect(requests.filter(r => r.method === 'elanous/screen')).toHaveLength(1);
  expect(tree!.root.findAll(node => node.props['data-elanous-screen-start-card'] === true)).toHaveLength(0);
  expect((tree!.root.findByType(ChatHistory).props.messages as Array<{ role: string; text: string }>).filter(m => m.role === 'user').map(m => m.text)).toEqual([say]);
});

test('CHAT-PLACE-PANEL: a project chat keeps its conversation and input beside the full-width place strip', async () => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 Elanous Electron/31.0.0' } });
  await mount({ acp: true, restoreValue: Promise.resolve({ ...({ meta: { projectId: 'p1' } }), messages: [] }) });
  const panels = tree!.root.findAll((node) => node.props['data-place-panel'] === '1');
  expect(panels).toHaveLength(1);
  const panel = panels[0]!;
  // react-test-renderer parents walk through composite instances: panel.parent is the ChatPlacePanel instance.
  const columns = tree!.root.findAll((node) => node.props.className === 'relative flex min-w-0 flex-1 flex-col');
  expect(columns).toHaveLength(1);
  const column = columns[0]!;
  expect(panel.parent!.parent).toBe(column);
  expect(column.findAllByType(ChatHistory)).toHaveLength(1);
  const row = column.parent!;
  expect(row.props.className).toBe('relative flex flex-1 min-h-0');
  expect(row.children[0]).toBe(column);
  expect(row.children.includes(panel.parent!)).toBe(false);
  expect(tree!.root.findByType('textarea')).toBeTruthy();
});

test('SKYDIVE-APP-ENTRY: connection lost on prepare shows a plain sentence and clears running mark', async () => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 Elanous Electron/31.0.0' } });
  const { requests } = await mount({ acp: true, failScreenPrepare: true });
  const textarea = tree!.root.findByType('textarea');
  await act(async () => { textarea.props.onChange({ target: { value: ':screen Notepad: type "안녕"', style: { height: '' }, scrollHeight: 40 } }); });
  await act(async () => { textarea.props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => {} }); });
  const screenReqs = requests.filter(r => r.method === 'elanous/screen');
  expect(screenReqs).toHaveLength(1);
  expect(screenReqs[0]!.body).toMatchObject({ action: 'prepare', app: 'Notepad' });
  const messages = tree!.root.findByType(ChatHistory).props.messages as Array<{ role: string; text: string }>;
  expect(messages.some(m => m.role === 'assistant' && m.text === 'Could not reach the desktop app. Please try again.')).toBe(true);
  expect(tree!.root.findAll((node) => node.props['data-elanous-screen-running'] === true)).toHaveLength(0);
});

test('CHAT-RECONNECTS-ITSELF: a page opened while an answer is written shows the earlier conversation too', async () => {
  let restored!: (value: { messages: Array<{ role: string; content: string }> }) => void;
  const restoreValue = new Promise<{ messages: Array<{ role: string; content: string }> }>((resolve) => { restored = resolve; });
  const { receiveUpdate } = await mount({ acp: true, restoreValue });
  await act(async () => { receiveUpdate('session-1', begin('Half')); });
  await act(async () => { restored({ messages: [{ role: 'user', content: 'Q1' }] }); await restoreValue; });
  expect(bubbles()).toEqual(['user:Q1', 'assistant…Half']);
});

const begin = (text?: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' }, _meta: { elanousTurn: { phase: 'begin', ...(text ? { text } : {}) } } });
const piece = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const end = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' }, _meta: { elanousTurn: { phase: 'end', text, stopReason: 'end_turn' } } });
const bubbles = () => tree!.root.findByType(ChatHistory).props.messages.map((m: { role: string; text: string; streaming?: boolean; incomplete?: boolean }) => `${m.role}${m.streaming ? '…' : m.incomplete ? '~' : ':'}${m.text}`);
const comeBack = async () => { await act(async () => { window.dispatchEvent(new Event('online')); }); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); };

test('CHAT-RECONNECTS-ITSELF: an answer that ended while the connection was lost is shown whole and once, with what else was said', async () => {
  const live = { stored: [{ role: 'user', content: 'Q1' }] };
  const chat = await mount({ acp: true, live });
  await act(async () => { chat.receiveUpdate('session-1', begin()); chat.receiveUpdate('session-1', piece('Half')); });
  const opened = chat.acpConnects.length;
  await act(async () => { chat.loseConnection(); });
  expect(bubbles()).toEqual(['user:Q1', 'assistant~Half']);
  live.stored.push({ role: 'assistant', content: 'Half and whole' }, { role: 'user', content: 'Q2' }, { role: 'assistant', content: 'A2' });
  await comeBack();
  expect(chat.acpConnects.length > opened).toBe(true);
  const all = ['user:Q1', 'assistant:Half and whole', 'user:Q2', 'assistant:A2']; expect(bubbles()).toEqual(all);
  await act(async () => { chat.loseConnection(); }); await comeBack(); expect(bubbles()).toEqual(all);
});

test('CHAT-RECONNECTS-ITSELF: an answer still being written goes on in one bubble', async () => {
  const live = { stored: [{ role: 'user', content: 'Q1' }] };
  const chat = await mount({ acp: true, live });
  await act(async () => { chat.receiveUpdate('session-1', begin()); chat.receiveUpdate('session-1', piece('Half')); });
  await act(async () => { chat.loseConnection(); });
  Object.assign(live, { running: begin('Half and mo') }); await comeBack();
  expect(bubbles()).toEqual(['user:Q1', 'assistant…Half and mo']);
  await act(async () => { chat.receiveUpdate('session-1', piece('re')); chat.receiveUpdate('session-1', end('Half and more')); });
  expect(bubbles()).toEqual(['user:Q1', 'assistant:Half and more']);
});

test('CHAT-RECONNECTS-ITSELF: after a lost connection a new approval card is shown, an answered one does not come back, and it opens by itself', async () => {
  const chat = await mount({ acp: true, live: { stored: [] } });
  const ask = (id: string) => ({ sessionId: 'session-1', toolCall: { toolCallId: id, title: `Run ${id}` }, options: [['allow_once', 'Allow once'], ['allow_always', 'Allow always'], ['reject_once', 'Reject']].map(([kind, name]) => ({ optionId: `${id}-${kind}`, kind, name })) });
  const sheet = () => tree!.root.findByType(ToolApprovalSheet).props as { request: { toolCall: { toolCallId: string } } | null; onChoose: (r: unknown, c: string) => void };
  const first = chat.approvals()[0]!(ask('one')) as Promise<unknown>; await act(async () => {});
  expect(sheet().request?.toolCall.toolCallId).toBe('one');
  await act(async () => { sheet().onChoose(sheet().request, 'allow_once'); }); expect(await first).toMatchObject({ outcome: { optionId: 'one-allow_once' } });
  const opened = chat.acpConnects.length; await act(async () => { chat.loseConnection(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 1_100)); }); // 출처: reconnectDelayMs(0) is 1 s
  expect(chat.acpConnects.length > opened).toBe(true);
  expect(chat.approvals()).toHaveLength(1); expect(sheet().request).toBeNull();
  void chat.approvals()[0]!(ask('two')); await act(async () => {}); expect(sheet().request?.toolCall.toolCallId).toBe('two');
});

test('CHAT-RECONNECTS-ITSELF: a message sent before the next try takes the approval cards along to its connection', async () => {
  const chat = await mount({ acp: true, live: { stored: [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }] } });
  await act(async () => { chat.loseConnection(); });
  const lostAt = chat.acpConnects.length; expect(chat.approvalsAt().every((at) => at <= lostAt)).toBe(true);
  await act(async () => { void tree!.root.findByType(ChatInput).props.onSubmit('run it'); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  expect(chat.requests.some((r) => r.method === 'session/prompt')).toBe(true);
  expect(chat.approvalsAt()).toHaveLength(1); expect(chat.approvalsAt()[0]! > lostAt).toBe(true);
  expect(bubbles().filter((b: string) => b.startsWith('user:run it'))).toHaveLength(1);
  expect(bubbles().slice(0, 2)).toEqual(['user:Q1', 'assistant:A1']);
});

test('CHAT-RECONNECTS-ITSELF: the server restarted while an answer was written: what the page has of it stays, once, also after the next loss', async () => {
  const chat = await mount({ acp: true, live: { stored: [{ role: 'user', content: 'Q1' }] } });
  await act(async () => { chat.receiveUpdate('session-1', begin()); chat.receiveUpdate('session-1', piece('Half')); });
  await act(async () => { chat.loseConnection(); });
  const reads = chat.restoreRequests.length;
  await comeBack(); expect(bubbles()).toEqual(['user:Q1', 'assistant~Half']); expect(chat.restoreRequests.length - reads).toBe(1);
  await act(async () => { chat.loseConnection(); }); await comeBack(); expect(bubbles()).toEqual(['user:Q1', 'assistant~Half']);
});

test('CHAT-KEEPS-HALF-ANSWER: the server restarted and kept the half answer: one bubble, also after the next loss', async () => {
  const live = { stored: [{ role: 'user', content: 'Q1' }] as Array<{ role: string; content: string; halfAnswer?: unknown }> };
  const chat = await mount({ acp: true, live });
  await act(async () => { chat.receiveUpdate('session-1', begin()); chat.receiveUpdate('session-1', piece('Half')); });
  await act(async () => { chat.loseConnection(); });
  live.stored.push({ role: 'assistant', content: 'Half and a little', halfAnswer: { turnId: 'turn-1', tools: [] } });
  await comeBack(); expect(bubbles()).toEqual(['user:Q1', 'assistant~Half and a little']);
  await act(async () => { chat.loseConnection(); }); await comeBack(); expect(bubbles()).toEqual(['user:Q1', 'assistant~Half and a little']);
});

test('CHAT-RECONNECTS-ITSELF: only the connection was lost: one answer goes on', async () => {
  const live = { stored: [{ role: 'user', content: 'Q1' }] };
  const chat = await mount({ acp: true, live });
  await act(async () => { chat.receiveUpdate('session-1', begin()); chat.receiveUpdate('session-1', piece('Half')); });
  await act(async () => { chat.loseConnection(); });
  Object.assign(live, { running: begin('Half and') }); await comeBack();
  expect(bubbles()).toEqual(['user:Q1', 'assistant…Half and']);
  await act(async () => { chat.receiveUpdate('session-1', end('Half and whole')); });
  expect(bubbles()).toEqual(['user:Q1', 'assistant:Half and whole']);
});

describe('CHAT-FIRST-LINE-SHOWS-AT-ONCE: the first line of an empty desktop conversation', () => {
  const agent = Object.getOwnPropertyDescriptor(globalThis.navigator, 'userAgent');
  beforeEach(() => { Object.defineProperty(globalThis.navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 Elanous/0.4.26 Electron/40.0.0' }); });
  afterEach(() => { if (agent) Object.defineProperty(globalThis.navigator, 'userAgent', agent); else delete (globalThis.navigator as { userAgent?: string }).userAgent; });
  const shown = () => tree!.root.findByType(ChatHistory).props.messages.map((m: { role: string; text: string; streaming?: boolean }) => `${m.role}${m.streaming ? '…' : ':'}${m.text}`);
  const stop = () => tree!.root.findAll((n) => n.type === 'button' && n.props['data-elanous-action'] === 'chat-stop');
  const open = async () => {
    let answer!: (value: unknown) => void; let signal: AbortSignal | undefined;
    const chat = await mount({ acp: false, deferred: true, draft: (s) => new Promise((resolve, reject) => { answer = resolve; signal = s; s?.addEventListener('abort', () => reject(new Error('aborted'))); }) });
    await act(async () => { void tree!.root.findByType(ChatInput).props.onSubmit('make a page'); });
    return { chat, answer: async (value: unknown) => { await act(async () => { answer(value); }); }, signal: () => signal };
  };

  test('is on the page with Stop before the conductor has answered, and once afterwards', async () => {
    const { chat, answer } = await open();
    expect(chat.streams).toHaveLength(0);
    expect(shown()).toEqual(['user:make a page', 'assistant…']); expect(stop()).toHaveLength(1);
    await answer({ kind: 'chat', why: 'a chat line' });
    expect(chat.streams).toHaveLength(1);
    expect(shown()).toEqual(['user:make a page', 'assistant…']); expect(stop()).toHaveLength(1);
    await act(async () => { chat.turns[0]!.resolve({ sessionId: 'session-1', text: 'Done', stopReason: 'end_turn' }); });
    expect(shown()).toEqual(['user:make a page', 'assistant:Done']); expect(stop()).toHaveLength(0);
  });

  test('Stop gives the words back to the box and sends nothing', async () => {
    const { chat, signal } = await open();
    await act(async () => { stop()[0]!.props.onClick(); });
    expect(signal()?.aborted).toBe(true); expect(chat.streams).toHaveLength(0);
    expect(shown()).toEqual([]); expect(stop()).toHaveLength(0);
    expect(tree!.root.findByType(ChatInput).props.prefill.text).toBe('make a page');
  });

  test('a line sent meanwhile waits in the queue and is sent after the first, as its own line', async () => {
    const { chat, answer } = await open(); const say = (stream: unknown) => (stream as { userText: string }).userText;
    await act(async () => { void tree!.root.findByType(ChatInput).props.onSubmit('and a second one'); });
    expect(tree!.root.findByType(ChatQueueChips).props.queue.map((q: { text: string }) => q.text)).toEqual(['and a second one']);
    await answer({ kind: 'chat', why: 'a chat line' }); expect(chat.streams.map(say)).toEqual(['make a page']);
    for (const turn of [0, 1]) await act(async () => { chat.turns[turn]!.resolve({ sessionId: 'session-1', text: 'Done', stopReason: 'end_turn' }); });
    expect(chat.streams.map(say)).toEqual(['make a page', 'and a second one']); expect(tree!.root.findByType(ChatQueueChips).props.queue).toEqual([]);
  });

  for (const gap of ['the draft', 'the projects']) test(`a line sent in the next conversation while ${gap} of the one before is still on its way goes out once`, async () => {
    let late!: (value: unknown) => void; const wait = () => new Promise<unknown>((resolve) => { late = resolve; });
    const goal = { kind: 'goal', doneWhen: [], deliverable: 'page.html' };
    const chat = await mount({ acp: false, deferred: true, draft: gap === 'the draft' ? wait : async () => goal, projects: gap === 'the draft' ? undefined : wait });
    await act(async () => { void tree!.root.findByType(ChatInput).props.onSubmit('make a page'); });
    await chat.switchSession('session-2');
    await act(async () => { void tree!.root.findByType(ChatInput).props.onSubmit('hello there'); });
    expect(chat.streams).toHaveLength(0);
    await act(async () => { late(gap === 'the draft' ? goal : { projects: [] }); });
    expect(chat.streams.map((stream) => { const s = stream as { userText: string; sessionId: string }; return [s.userText, s.sessionId]; })).toEqual([['hello there', 'session-2']]);
    expect(tree!.root.findByType(ChatQueueChips).props.queue).toEqual([]); expect(tree!.root.findAllByType(GoalDraftCard)).toHaveLength(0);
  });

  test('a goal opens its card, without a second copy of the line; another conversation never sees it', async () => {
    const goal = await open();
    await goal.answer({ kind: 'goal', doneWhen: [], deliverable: 'page.html' });
    expect(shown()).toEqual([]); expect(stop()).toHaveLength(0); expect(tree!.root.findAllByType(GoalDraftCard)).toHaveLength(1);
    const left = await open(); await left.chat.switchSession('session-2');
    expect(left.signal()?.aborted).toBe(true); expect(shown()).toEqual([]); expect(left.chat.streams).toHaveLength(0);
  });
});
