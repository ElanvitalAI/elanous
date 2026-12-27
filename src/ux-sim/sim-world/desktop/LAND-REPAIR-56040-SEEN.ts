import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { parseDaemonPromptBody } from '../../../boot/daemon-prompt-request.js';
import { handlePromptStreamPost, registerRelayHostChannelRequest } from '../../../nexus/api/meta-api.js';
import { claimSessionForMember, findSessionMeta } from '../../../nexus/api/webchat-session-owner.js';
import { wireDaemonHistoryToStore } from '../../../nexus/api/session-history-mirror.js';
import { handleSessionsStoreAppend, handleSessionsStoreGet, handleSessionsStoreList } from '../../../nexus/api/sessions-store.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-56040-SEEN',
  title: 'Inserted side answer survives reload, side question stays out of conversation list, and UI uses screen language',
  async run(ctx) {
    const React = pwa('react');
    const { create, act } = pwa('react-test-renderer');
    const g = globalThis as Record<string, unknown>;
    const keys = ['window', 'document', 'localStorage', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'HTMLElement', 'Element', 'Node'];
    const saved = new Map(keys.map(k => [k, Object.getOwnPropertyDescriptor(g, k)]));
    const savedSessionRoot = process.env.ELANOUS_SESSION_ROOT;
    const tempRoot = mkdtempSync(join(tmpdir(), 'land-repair-56040-'));
    process.env.ELANOUS_SESSION_ROOT = tempRoot;

    const storage = () => {
      const values = new Map<string, string>();
      return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k), clear: () => values.clear(), key: (i: number) => [...values.keys()][i] ?? null, get length() { return values.size; } };
    };
    const localStorage = storage();
    const win = Object.assign(new EventTarget(), { sessionStorage: storage(), localStorage, innerWidth: 1200, location: { search: '', href: 'https://example.test/app/chat' }, history: { state: null, replaceState() {} } });
    Object.defineProperty(g, 'window', { configurable: true, value: win });
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://example.test/app/chat' });
    Object.defineProperty(g, 'document', { configurable: true, value: dom.window.document });
    for (const key of ['HTMLElement', 'Element', 'Node'] as const) Object.defineProperty(g, key, { configurable: true, value: dom.window[key] });
    Object.assign(win, { HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node });
    Object.defineProperty(g, 'localStorage', { configurable: true, value: localStorage });
    Object.defineProperty(g, 'navigator', { configurable: true, value: { language: 'ko-KR', userAgent: 'Mozilla/5.0' } });
    g.IS_REACT_ACT_ENVIRONMENT = true;

    let root: any;
    const history = new DaemonSessionHistory();
    const unwire = wireDaemonHistoryToStore(history);
    let releaseDelayedAppend!: () => void;
    const delayedAppend = new Promise<void>((resolve) => { releaseDelayedAppend = resolve; });
    const apiOpts = { noAuth: true, history, answerEnds: () => delayedAppend };
    try {
      const { ChatLayout } = await import(new URL('../../../../apps/pwa/src/components/chat/ChatLayout.tsx', import.meta.url).href);
      const { ChatInput } = await import(new URL('../../../../apps/pwa/src/components/chat/ChatInput.tsx', import.meta.url).href);
      const { ChatHistory } = await import(new URL('../../../../apps/pwa/src/components/chat/ChatHistory.tsx', import.meta.url).href);
      const { DaemonContext } = await import(new URL('../../../../apps/pwa/src/components/providers/DaemonProvider.tsx', import.meta.url).href);

      const requests: Array<{ sessionId?: string; userText: string; ephemeral?: boolean }> = [];
      const turns: Array<{ resolve: (v: unknown) => void }> = [];
      const pendingWrites: Promise<unknown>[] = [];

      const client = {
        connectAcp: () => { throw new Error('offline ACP'); },
        voiceWsUrl: () => '',
        voiceCost: async () => ({}),
        fetchJson: async (path: string, init?: RequestInit) => {
          const p = (async () => {
            const req = new Request(`https://example.test${path}`, init);
            if (path.startsWith('/v1/sessions/store/') && path.endsWith('/messages') && init?.method === 'POST') {
              const id = decodeURIComponent(path.slice('/v1/sessions/store/'.length, -'/messages'.length));
              return (await handleSessionsStoreAppend(req, id, apiOpts as never)).json();
            }
            if (path.startsWith('/v1/sessions/store/')) {
              const id = decodeURIComponent(path.slice('/v1/sessions/store/'.length).split('?')[0]!);
              return (await handleSessionsStoreGet(req, id, apiOpts as never)).json();
            }
            if (path === '/v1/sessions/store') {
              return (await handleSessionsStoreList(req, apiOpts as never)).json();
            }
            return { messages: [] };
          })();
          if (init?.method === 'POST') pendingWrites.push(p);
          return p;
        },
        fetchResponse: async () => new Response(JSON.stringify({ items: [], decisions: [] }), { status: 200 }),
        subscribeChatEvents: () => () => {},
        subscribeChatFeedbackEvents: () => () => {},
        promptStream: (body: { sessionId?: string; userText: string; ephemeral?: boolean }) => {
          requests.push(body);
          return new Promise(resolve => turns.push({ resolve }));
        },
      };

      const daemon = { client, config: { baseUrl: 'https://example.test', token: '', provider: 'test' }, sessionId: 'main-session', setSessionId: () => {}, setConfig: () => {} };
      await act(async () => { root = create(React.createElement(DaemonContext.Provider, { value: daemon }, React.createElement(ChatLayout))); });

      const button = (label: string) => root.root.findAllByType('button').find((b: any) => b.children.includes(label));
      const historyText = () => root.root.findByType(ChatHistory).props.messages.map((m: { text: string }) => m.text);

      // 1. Main turn persisted to session store
      await act(async () => { root.root.findByType(ChatInput).props.onSubmit('처음 질문입니다.'); });
      history.append('main-session', [{ role: 'user', content: '처음 질문입니다.' }, { role: 'assistant', content: '첫 번째 답입니다.' }]);
      await act(async () => { turns[0].resolve({ sessionId: 'main-session', text: '첫 번째 답입니다.', stopReason: 'end_turn' }); });

      // 2. Korean UI labels
      const koreanOpenBtn = root.root.findAllByType('button').find((b: any) => b.props['aria-label'] === '곁질문');
      if (!koreanOpenBtn) return { ok: false, reason: 'missing-korean-label', diff: 'expected button 곁질문' };
      await act(async () => { koreanOpenBtn.props.onClick(); });
      const section = root.root.findByProps({ 'aria-label': '지금 대화를 바꾸지 않고 따로 묻기' });
      await act(async () => { section.findByType('textarea').props.onChange({ target: { value: '곁질문입니다.' } }); });
      const askBtn = button('곁질문 보내기');
      if (!askBtn) return { ok: false, reason: 'missing-korean-ask', diff: 'expected button 곁질문 보내기' };
      await act(async () => { askBtn.props.onClick(); });

      // 3. Side question carries ephemeral=true and backend parser preserves it
      const sideReq = requests[1];
      const parsed = parseDaemonPromptBody(sideReq as never, undefined);
      const ephemeralOk = sideReq?.ephemeral === true && parsed.ok && parsed.value.ephemeral === true;
      await act(async () => { turns[1].resolve({ sessionId: sideReq.sessionId, text: '곁질문 답입니다.', stopReason: 'end_turn' }); });

      const listRes = await (await handleSessionsStoreList(new Request('https://example.test/v1/sessions/store'), apiOpts as never)).json() as { sessions: Array<{ id: string; title: string }> };
      const listClean = listRes.sessions.length === 1 && listRes.sessions[0]!.id === 'main-session' && !listRes.sessions.some(s => s.title.includes('Answer the side question'));

      // 4. Insert into conversation -> persists across reload
      const insertBtn = button('대화에 넣기');
      if (!insertBtn) return { ok: false, reason: 'missing-korean-insert', diff: 'expected button 대화에 넣기' };
      await act(async () => { insertBtn.props.onClick(); });
      await Promise.all(pendingWrites);

      // Simulate browser reload
      await act(async () => { root.unmount(); });
      await act(async () => { root = create(React.createElement(DaemonContext.Provider, { value: daemon }, React.createElement(ChatLayout))); });
      await act(async () => { await new Promise(r => setTimeout(r, 20)); });
      const persistedAfterReload = historyText().includes('곁질문 답입니다.');
      releaseDelayedAppend();
      await Promise.all(pendingWrites);
      const persistedAfterAnswerEnds = historyText().includes('곁질문 답입니다.')
        || (await (await handleSessionsStoreGet(new Request('https://example.test/v1/sessions/store/main-session?ifExists=1'), 'main-session', apiOpts as never)).json() as { messages?: Array<{ content: string }> }).messages?.some((message) => message.content === '곁질문 답입니다.') === true;

      // 5. A member's side question may name a new conversation or an own one. One of somebody else is refused, and nothing is made.
      const own = 's-own1-member1', theirs = 's-other1-member2', fresh = 's-fresh1-side1';
      claimSessionForMember(own, 'member-A'); claimSessionForMember(theirs, 'member-B');
      const side = async (sessionId: string, ephemeral: boolean) => {
        const req = new Request('https://example.test/v1/prompt/stream', { method: 'POST', headers: { authorization: 'Bearer emt_memberA' }, body: JSON.stringify({ userText: 'side', sessionId, ephemeral }) });
        registerRelayHostChannelRequest(req, 'member-A');
        const res = await handlePromptStreamPost(req, { noAuth: true, history: new DaemonSessionHistory(), relayHostChannelMember: () => ({ memberId: 'member-A', userSlug: 'a', plan: 'free', entitlements: {} }) } as never);
        const refused = res.status === 403 ? (await res.json() as { error?: string }).error : null;
        if (res.status !== 403) await res.body?.cancel();   // the door is what is asked here; the answer is not read
        return refused ?? res.status;
      };
      const doors = { theirs: await side(theirs, true), theirsPlain: await side(theirs, false), own: await side(own, true), fresh: await side(fresh, true), made: findSessionMeta(fresh) !== undefined };
      const doorsOk = JSON.stringify(doors) === JSON.stringify({ theirs: 'session-not-owned', theirsPlain: 'session-not-owned', own: 200, fresh: 200, made: false });
      if (!doorsOk) return { ok: false, reason: 'side-question-ownership', diff: JSON.stringify(doors) };

      ctx.recorder.event('land-repair-56040', { ephemeralOk, listClean, persistedAfterReload, persistedAfterAnswerEnds });
      if (!ephemeralOk || !listClean || !persistedAfterReload || !persistedAfterAnswerEnds) {
        return { ok: false, reason: 'land-repair-56040-failed', diff: JSON.stringify({ ephemeralOk, listClean, persistedAfterReload, persistedAfterAnswerEnds }) };
      }
      return { ok: true };
    } finally {
      unwire();
      if (root) await act(async () => { root.unmount(); });
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(g, key, descriptor); else delete g[key]; }
      if (savedSessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = savedSessionRoot;
      rmSync(tempRoot, { recursive: true, force: true });
    }
  },
}];
