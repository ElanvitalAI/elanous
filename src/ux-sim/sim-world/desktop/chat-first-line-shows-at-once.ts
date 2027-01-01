// CHAT-FIRST-LINE-SHOWS-AT-ONCE — The first line of a new chat and Stop show at once, not after the brain has answered.
// Exercises the shipped ChatLayout + ChatInput + ChatHistory + ChatQueueChips + GoalDraftCard components
// with only the daemon transport (draft/projects/turns) synthetic and no real network or disk writes.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

function makeStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => { values.set(k, v); },
    removeItem: (k: string) => { values.delete(k); },
    clear: () => { values.clear(); },
    key: (i: number) => [...values.keys()][i] ?? null,
    get length() { return values.size; },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHAT-FIRST-LINE-SHOWS-AT-ONCE',
    title: 'The first line of a new chat and Stop show at once, not after the brain has answered',
    async run(ctx) {
      const React = requirePwa('react');
      const { create, act } = requirePwa('react-test-renderer');
      const g = globalThis as Record<string, unknown>;
      const trackedKeys = [
        'window',
        'document',
        'localStorage',
        'navigator',
        'fetch',
        'IS_REACT_ACT_ENVIRONMENT',
        'HTMLElement',
        'Element',
        'Node',
      ] as const;
      const saved = new Map(trackedKeys.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)]));

      const simBaseUrl = 'http://localhost:4100';
      const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
        url: `${simBaseUrl}/app/chat`,
      });
      const localStorage = makeStorage();
      localStorage.setItem('elanous.pwa.debug.forward', 'off');
      const sessionStorage = makeStorage();
      const win = Object.assign(new EventTarget(), {
        sessionStorage,
        localStorage,
        innerWidth: 1200,
        location: { search: '', href: `${simBaseUrl}/app/chat` },
        history: { state: null, replaceState() {} },
        HTMLElement: dom.window.HTMLElement,
        Element: dom.window.Element,
        Node: dom.window.Node,
      });

      Object.defineProperty(g, 'window', { configurable: true, writable: true, value: win });
      Object.defineProperty(g, 'document', { configurable: true, writable: true, value: dom.window.document });
      Object.defineProperty(g, 'HTMLElement', { configurable: true, writable: true, value: dom.window.HTMLElement });
      Object.defineProperty(g, 'Element', { configurable: true, writable: true, value: dom.window.Element });
      Object.defineProperty(g, 'Node', { configurable: true, writable: true, value: dom.window.Node });
      Object.defineProperty(g, 'localStorage', { configurable: true, writable: true, value: localStorage });
      Object.defineProperty(g, 'navigator', {
        configurable: true,
        writable: true,
        value: { userAgent: 'Mozilla/5.0 Elanous/0.4.26 Electron/40.0.0' },
      });
      Object.defineProperty(g, 'fetch', {
        configurable: true,
        writable: true,
        value: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      g.IS_REACT_ACT_ENVIRONMENT = true;

      let tree: ReturnType<typeof create> | undefined;
      let resetDebug: (() => void) | undefined;

      try {
        const layoutPath = '../../../../apps/pwa/src/components/chat/ChatLayout.tsx';
        const panelPath = '../../../../apps/pwa/src/components/chat/ChatPanel.tsx';
        const inputPath = '../../../../apps/pwa/src/components/chat/ChatInput.tsx';
        const historyPath = '../../../../apps/pwa/src/components/chat/ChatHistory.tsx';
        const queuePath = '../../../../apps/pwa/src/components/chat/ChatQueueChips.tsx';
        const goalCardPath = '../../../../apps/pwa/src/components/goal/GoalDraftCard.tsx';
        const providerPath = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
        const debugPath = '../../../../apps/pwa/src/lib/debug.ts';
        const { ChatLayout } = await import(layoutPath);
        const { ChatPanel } = await import(panelPath);
        const { ChatInput } = await import(inputPath);
        const { ChatHistory } = await import(historyPath);
        const { ChatQueueChips } = await import(queuePath);
        const { GoalDraftCard } = await import(goalCardPath);
        const { DaemonContext } = await import(providerPath);
        const { _resetDebugForwarderForTest } = await import(debugPath);
        resetDebug = _resetDebugForwarderForTest;

        const mountConversation = async () => {
          if (tree) {
            await act(async () => { tree!.unmount(); });
            tree = undefined;
          }
          localStorage.clear();
          localStorage.setItem('elanous.pwa.debug.forward', 'off');
          sessionStorage.clear();

          let answerDraft!: (value: unknown) => void;
          let draftSignal: AbortSignal | undefined;
          const streams: Array<{ sessionId?: string; userText: string }> = [];
          const turns: Array<{ resolve: (r: { sessionId: string; text: string; stopReason: string }) => void }> = [];
          let currentSession = 'session-1';
          let setSessionInLayout: ((id: string) => void) | undefined;

          const client = {
            connectAcp: () => { throw new Error('no ACP'); },
            voiceWsUrl: () => '',
            voiceCost: async () => ({}),
            fetchJson: async (path: string, init?: RequestInit) => {
              if (path === '/v1/copilot/draft') {
                return new Promise((resolve, reject) => {
                  answerDraft = resolve;
                  draftSignal = init?.signal ?? undefined;
                  draftSignal?.addEventListener('abort', () => reject(new Error('aborted')));
                });
              }
              if (path === '/v1/projects') return { projects: [] };
              if (path === '/v1/organs') return { organs: [], version: 1 };
              if (path.startsWith('/v1/organs?')) {
                return new Promise((_resolve, reject) => {
                  if (init?.signal?.aborted) return reject(new Error('aborted'));
                  init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                });
              }
              return { messages: [] };
            },
            fetchResponse: async () => new Response(JSON.stringify({ items: [], decisions: [] }), { status: 200 }),
            subscribeChatEvents: () => () => {},
            subscribeChatFeedbackEvents: () => () => {},
            promptStream: (body: { sessionId?: string; userText: string }) => {
              streams.push(body);
              return new Promise((resolve) => { turns.push({ resolve }); });
            },
          };

          const Wrapper = () => {
            const [sid, setSid] = React.useState(currentSession);
            setSessionInLayout = (next: string) => {
              currentSession = next;
              setSid(next);
            };
            const daemon = {
              client,
              config: { baseUrl: simBaseUrl, token: '', provider: 'anthropic' },
              sessionId: sid,
              setSessionId: setSid,
              setConfig: () => {},
            };
            // The own-chat contract uses the actual panel, which owns conversation remounts.
            const Component = ctx.scenarioId === 'FIRST-LINE-IS-SENT-IN-ITS-OWN-CHAT' ? ChatPanel : ChatLayout;
            return React.createElement(DaemonContext.Provider, { value: daemon }, React.createElement(Component));
          };

          await act(async () => { tree = create(React.createElement(Wrapper)); });

          const submit = async (text: string) => {
            await act(async () => { void tree!.root.findByType(ChatInput).props.onSubmit(text); });
          };
          const shown = () =>
            tree!.root.findByType(ChatHistory).props.messages.map(
              (m: { role: string; text: string; streaming?: boolean }) => `${m.role}${m.streaming ? '…' : ':'}${m.text}`,
            );
          const stopButtons = () =>
            tree!.root.findAll((n: { type: unknown; props: Record<string, unknown> }) => n.type === 'button' && n.props['data-elanous-action'] === 'chat-stop');
          const queueTexts = () =>
            tree!.root.findByType(ChatQueueChips).props.queue.map((q: { text: string }) => q.text);
          const prefillText = () => tree!.root.findByType(ChatInput).props.prefill?.text;
          const goalCards = () => tree!.root.findAllByType(GoalDraftCard);
          const answer = async (value: unknown) => { await act(async () => { answerDraft(value); }); };
          const switchSession = async (next: string) => { await act(async () => { setSessionInLayout?.(next); }); };

          return {
            submit,
            shown,
            stopButtons,
            queueTexts,
            prefillText,
            goalCards,
            answer,
            switchSession,
            streams,
            turns,
            signal: () => draftSignal,
          };
        };

        // C1: First line and Stop appear before the conductor answers, and answer completes once.
        const c1 = await mountConversation();
        await c1.submit('make a page');
        const c1BeforeStreams = c1.streams.length;
        const c1BeforeShown = c1.shown();
        const c1BeforeStop = c1.stopButtons().length;
        if (c1BeforeStreams !== 0 || JSON.stringify(c1BeforeShown) !== JSON.stringify(['user:make a page', 'assistant…']) || c1BeforeStop !== 1) {
          return simWorldFailure(
            'C1-before-conductor',
            `expected streams=0, shown=['user:make a page','assistant…'], stop=1; got streams=${c1BeforeStreams}, shown=${JSON.stringify(c1BeforeShown)}, stop=${c1BeforeStop}`,
          );
        }
        await c1.answer({ kind: 'chat', why: 'a chat line' });
        if (c1.streams.length !== 1 || JSON.stringify(c1.shown()) !== JSON.stringify(['user:make a page', 'assistant…']) || c1.stopButtons().length !== 1) {
          return simWorldFailure(
            'C1-after-conductor',
            `expected streams=1, shown=['user:make a page','assistant…'], stop=1; got streams=${c1.streams.length}, shown=${JSON.stringify(c1.shown())}, stop=${c1.stopButtons().length}`,
          );
        }
        await act(async () => { c1.turns[0]!.resolve({ sessionId: 'session-1', text: 'Done', stopReason: 'end_turn' }); });
        if (JSON.stringify(c1.shown()) !== JSON.stringify(['user:make a page', 'assistant:Done']) || c1.stopButtons().length !== 0) {
          return simWorldFailure(
            'C1-after-turn',
            `expected shown=['user:make a page','assistant:Done'], stop=0; got shown=${JSON.stringify(c1.shown())}, stop=${c1.stopButtons().length}`,
          );
        }
        ctx.recorder.event('check.c1', { ok: true });

        // E1: Stop while the conductor looks at the line sends nothing and restores words to the box.
        const e1 = await mountConversation();
        await e1.submit('make a page');
        await act(async () => { e1.stopButtons()[0]!.props.onClick(); });
        const e1Aborted = e1.signal()?.aborted === true;
        const e1Streams = e1.streams.length;
        const e1Shown = e1.shown();
        const e1Stop = e1.stopButtons().length;
        const e1Prefill = e1.prefillText();
        if (!e1Aborted || e1Streams !== 0 || e1Shown.length !== 0 || e1Stop !== 0 || e1Prefill !== 'make a page') {
          return simWorldFailure(
            'E1-stop-restores-box',
            `expected aborted=true, streams=0, shown=[], stop=0, prefill='make a page'; got aborted=${e1Aborted}, streams=${e1Streams}, shown=${JSON.stringify(e1Shown)}, stop=${e1Stop}, prefill=${JSON.stringify(e1Prefill)}`,
          );
        }
        ctx.recorder.event('check.e1', { ok: true });

        // #53836: A line sent while the first is looked at waits in the queue and is sent after the first.
        const q = await mountConversation();
        await q.submit('make a page');
        await q.submit('and a second one');
        const queuedBefore = q.queueTexts();
        if (JSON.stringify(queuedBefore) !== JSON.stringify(['and a second one'])) {
          return simWorldFailure(
            'queued-while-drafting',
            `expected queue=['and a second one']; got ${JSON.stringify(queuedBefore)}`,
          );
        }
        await q.answer({ kind: 'chat', why: 'a chat line' });
        if (JSON.stringify(q.streams.map((s) => s.userText)) !== JSON.stringify(['make a page'])) {
          return simWorldFailure(
            'queued-waits-for-first',
            `expected streams=['make a page']; got ${JSON.stringify(q.streams.map((s) => s.userText))}`,
          );
        }
        for (const i of [0, 1]) {
          await act(async () => { q.turns[i]!.resolve({ sessionId: 'session-1', text: 'Done', stopReason: 'end_turn' }); });
        }
        const sentAfter = q.streams.map((s) => s.userText);
        const queueAfter = q.queueTexts();
        if (JSON.stringify(sentAfter) !== JSON.stringify(['make a page', 'and a second one']) || queueAfter.length !== 0) {
          return simWorldFailure(
            'queued-sent-after-first',
            `expected streams=['make a page','and a second one'], queue=[]; got streams=${JSON.stringify(sentAfter)}, queue=${JSON.stringify(queueAfter)}`,
          );
        }
        ctx.recorder.event('check.queued-second-line', { ok: true });

        // E2: A goal opens its card without duplicating the line, and another conversation never sees it.
        const e2 = await mountConversation();
        await e2.submit('make a page');
        await e2.answer({ kind: 'goal', doneWhen: [], deliverable: 'page.html' });
        if (e2.shown().length !== 0 || e2.stopButtons().length !== 0 || e2.goalCards().length !== 1) {
          return simWorldFailure(
            'E2-goal-card-opens',
            `expected shown=[], stop=0, goalCards=1; got shown=${JSON.stringify(e2.shown())}, stop=${e2.stopButtons().length}, goalCards=${e2.goalCards().length}`,
          );
        }
        await e2.switchSession('session-2');
        if (e2.goalCards().length !== 0 || e2.streams.length !== 0) {
          return simWorldFailure('completed-card-isolation', 'expected no goal card or send in the other chat');
        }
        await e2.switchSession('session-1');
        if (e2.goalCards().length !== 1 || e2.goalCards()[0].props.goal !== 'make a page' || e2.streams.length !== 0) {
          return simWorldFailure('completed-card-return', 'expected exactly one original goal card and no sends after returning');
        }
        ctx.recorder.event('check.completed-card-return', { ok: true });
        const pendingGoal = await mountConversation();
        await pendingGoal.submit('make a page');
        await pendingGoal.switchSession('session-2');
        await pendingGoal.answer({ kind: 'goal', doneWhen: [], deliverable: 'page.html' });
        if (pendingGoal.goalCards().length !== 0 || pendingGoal.streams.length !== 0) {
          return simWorldFailure('pending-goal-isolation', 'expected no goal card or send in the other chat');
        }
        await pendingGoal.switchSession('session-1');
        if (pendingGoal.goalCards().length !== 1 || pendingGoal.goalCards()[0].props.goal !== 'make a page' || pendingGoal.streams.length !== 0) {
          return simWorldFailure('pending-goal-return', 'expected one goal card and no automatic send in its original chat');
        }
        const iso = await mountConversation();
        await iso.submit('make a page');
        await iso.switchSession('session-2');
        if (ctx.scenarioId === 'FIRST-LINE-IS-SENT-IN-ITS-OWN-CHAT') {
          await iso.answer({ kind: 'chat' });
          if (iso.streams.length !== 1 || iso.streams[0]?.sessionId !== 'session-1' || iso.streams[0]?.userText !== 'make a page') {
            return simWorldFailure(`expected the first line sent once to session-1; got ${JSON.stringify(iso.streams)}`, 'early-leave-send-not-implemented');
          }
        }
        if (ctx.scenarioId !== 'FIRST-LINE-IS-SENT-IN-ITS-OWN-CHAT' && (iso.signal()?.aborted !== false || iso.shown().length !== 0 || iso.streams.length !== 0)) {
          return simWorldFailure(
            'E2-session-switch-isolation',
            `expected aborted=false, shown=[], streams=0; got aborted=${iso.signal()?.aborted}, shown=${JSON.stringify(iso.shown())}, streams=${iso.streams.length}`,
          );
        }
        ctx.recorder.event('check.e2', { ok: true });

        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('unexpected-error', String(error));
      } finally {
        if (tree) await act(async () => { tree!.unmount(); });
        resetDebug?.();
        dom.window.close();
        for (const key of trackedKeys) {
          const desc = saved.get(key);
          if (desc) Object.defineProperty(g, key, desc);
          else Reflect.deleteProperty(g, key);
        }
      }
    },
  },
];
