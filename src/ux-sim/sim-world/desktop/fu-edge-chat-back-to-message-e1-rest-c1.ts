import { createRequire } from 'node:module';
import { join } from 'node:path';
import { appendMessage, createSession, forkSessionById, loadSession } from '../../../session/index.js';
import { handleSessionsStoreFork } from '../../../nexus/api/sessions-store.js';
import type { MetaApiOpts } from '../../../nexus/api/meta-api.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-C1',
  title: 'Files changed since the selected message are named, not silently kept',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'sessions');
    const source = createSession({ title: 'Example' }, root);
    appendMessage(source.id, { role: 'user', content: 'first', ts: '2026-01-01T00:00:00.000Z' }, root);
    appendMessage(source.id, { role: 'assistant', content: 'before change', ts: '2026-01-01T00:00:01.000Z' }, root);
    appendMessage(source.id, {
      role: 'tool',
      content: 'Write src/before.ts',
      ts: '2026-01-01T00:00:02.000Z',
      toolName: 'Write',
      toolArgs: { file_path: 'src/before.ts' },
    }, root);
    appendMessage(source.id, { role: 'user', content: 'edit me', ts: '2026-01-01T00:00:03.000Z' }, root);
    appendMessage(source.id, {
      role: 'tool',
      content: 'Edit src/kept-alpha.ts',
      ts: '2026-01-01T00:00:04.000Z',
      toolName: 'Edit',
      toolArgs: JSON.stringify({ file_path: 'src/kept-alpha.ts' }),
    }, root);
    appendMessage(source.id, {
      role: 'tool',
      content: 'Write src/kept-beta.ts',
      ts: '2026-01-01T00:00:05.000Z',
      toolName: 'Write',
      toolArgs: { file_path: 'src/kept-beta.ts' },
    }, root);
    appendMessage(source.id, {
      role: 'tool',
      content: 'Write src/failed-write.ts',
      ts: '2026-01-01T00:00:06.000Z',
      toolName: 'Write',
      toolArgs: { file_path: 'src/failed-write.ts' },
      toolFailure: { kind: 'execution-error', summary: 'disk full' } as never,
    }, root);
    appendMessage(source.id, {
      role: 'tool',
      content: 'Edit malformed',
      ts: '2026-01-01T00:00:07.000Z',
      toolName: 'Edit',
      toolArgs: '{bad-json',
    }, root);
    appendMessage(source.id, { role: 'assistant', content: 'later', ts: '2026-01-01T00:00:08.000Z' }, root);

    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      }
    };

    const directRes = await handleSessionsStoreFork(
      new Request('http://localhost/fork', { method: 'POST', body: JSON.stringify({ beforeUser: 2 }) }),
      source.id,
      { noAuth: true } as MetaApiOpts,
      { fork: (id, opts) => forkSessionById(id, opts, root) },
    );
    const directBody = await directRes.json() as { id: string; draft?: string; changedFiles?: string[] };
    check('C1 fork response names files changed since selected message', directBody.changedFiles, ['src/kept-alpha.ts', 'src/kept-beta.ts']);

    const React = pwa('react');
    const { act, create } = pwa('react-test-renderer');
    const { toast } = await import(new URL('../../../../apps/pwa/node_modules/sonner/dist/index.mjs', import.meta.url).href) as {
      toast: { error: (message: unknown) => unknown; info: (message: unknown) => unknown };
    };
    const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout');
    const { ChatHistory } = await import('../../../../apps/pwa/src/components/chat/ChatHistory');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');

    const makeStorage = () => {
      const values = new Map<string, string>();
      return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
        removeItem: (key: string) => { values.delete(key); },
        clear: () => values.clear(),
        key: (index: number) => [...values.keys()][index] ?? null,
        get length() { return values.size; },
      };
    };

    const confirmPrompts: string[] = [];
    const toastErrors: string[] = [];
    const toastInfos: string[] = [];
    const origToastError = toast.error;
    const origToastInfo = toast.info;
    let allowConfirm = false;
    let unreadableStore = false;
    let forkCalls = 0;
    const forkRequests: Array<{ path: string; beforeUser: unknown }> = [];

    const localStorage = makeStorage();
    const win = Object.assign(new EventTarget(), {
      sessionStorage: makeStorage(),
      localStorage,
      innerWidth: 1200,
      location: { href: 'http://sim.test/app/chat', search: '', hash: '', origin: 'http://sim.test' },
      history: { state: null, replaceState() {} },
      confirm: (message?: string) => {
        confirmPrompts.push(String(message ?? ''));
        return allowConfirm;
      },
      matchMedia: () => ({
        matches: false,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
      }),
      setTimeout,
      clearTimeout,
    });

    const globals: Record<string, unknown> = {
      window: win,
      document: new EventTarget(),
      localStorage,
      navigator: { language: 'en-US', userAgent: 'sim', platform: 'Linux' },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    let tree: ReturnType<typeof create> | undefined;

    try {
      toast.error = (message: unknown) => {
        toastErrors.push(String(message));
        return '';
      };
      toast.info = (message: unknown) => {
        toastInfos.push(String(message));
        return '';
      };
      for (const [key, value] of Object.entries(globals)) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      }

      let activeSessionId = source.id;
      const client = {
        fetchJson: async <T,>(path: string, init?: RequestInit): Promise<T> => {
          if (path.endsWith('/fork') && init?.method === 'POST') {
            forkCalls++;
            const parsedBody = init?.body ? JSON.parse(String(init.body)) as { beforeUser?: unknown } : {};
            forkRequests.push({ path, beforeUser: parsedBody.beforeUser ?? null });
            const id = decodeURIComponent(path.slice('/v1/sessions/store/'.length, -'/fork'.length));
            const request = new Request(`http://sim.test${path}`, init);
            const forkResponse = await handleSessionsStoreFork(
              request,
              id,
              { noAuth: true } as MetaApiOpts,
              { fork: (sid, opts) => forkSessionById(sid, opts, root) },
            );
            return await forkResponse.json() as T;
          }
          if (path.startsWith('/v1/sessions/store/')) {
            if (unreadableStore) return { ok: false } as T;
            const id = decodeURIComponent(path.slice('/v1/sessions/store/'.length).split('?')[0]!);
            const loaded = loadSession(id, root);
            return {
              ok: true,
              exists: !!loaded,
              meta: loaded?.meta,
              messages: loaded?.messages ?? [],
            } as T;
          }
          return { messages: [] } as T;
        },
        fetchResponse: async () => Response.json({ items: [], decisions: [] }),
        connectAcp: () => { throw new Error('Exercise the shipped chat entry through streaming fallback'); },
        voiceWsUrl: () => '',
        voiceCost: async () => ({}),
        subscribeChatEvents: () => () => {},
        subscribeChatFeedbackEvents: () => () => {},
        promptStream: async () => ({ sessionId: source.id, text: 'unused', stopReason: 'end_turn' }),
      };

      const Harness = ({ children }: { children?: unknown }) => {
        const [sessionId, setSessionId] = React.useState(source.id);
        return React.createElement(
          DaemonContext.Provider,
          {
            value: {
              client,
              sessionId,
              setSessionId: (id: string) => {
                activeSessionId = id;
                setSessionId(id);
              },
              setConfig() {},
              config: { baseUrl: 'http://sim.test', token: '', provider: '' },
              daemonAvailable: true,
            },
          },
          children,
        );
      };

      await act(async () => {
        tree = create(React.createElement(Harness, null, React.createElement(ChatLayout)));
      });
      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      const backButtons = tree.root.findAllByType('button').filter((button: any) =>
        button.children.some((child: unknown) => typeof child === 'string' && /restart|재시작/i.test(child)),
      );
      const selectedButton = backButtons[1];

      // Unreadable store must report unreadable error and not fork or confirm.
      unreadableStore = true;
      await act(async () => {
        selectedButton?.props.onClick();
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });
      check('unreadable session store reports error and does not fork', { forkCalls, prompts: confirmPrompts.length, error: toastErrors.at(-1) ?? null }, { forkCalls: 0, prompts: 0, error: 'Could not read the original conversation' });
      unreadableStore = false;

      // Cancelling confirm names changed files and leaves session untouched.
      allowConfirm = false;
      await act(async () => {
        selectedButton?.props.onClick();
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });
      check('cancelled confirm still does not fork', { forkCalls, activeSessionId }, { forkCalls: 0, activeSessionId: source.id });

      // Confirming names changed files and restores the conversation & input.
      allowConfirm = true;
      await act(async () => {
        selectedButton?.props.onClick();
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      const prompt = confirmPrompts.at(-1) ?? '';
      const infoNotice = toastInfos.at(-1) ?? '';
      check('C1 confirm and notice name files changed since selected message and exclude earlier/failed files', { hasAlpha: prompt.includes('src/kept-alpha.ts') && infoNotice.includes('src/kept-alpha.ts'), hasBeta: prompt.includes('src/kept-beta.ts') && infoNotice.includes('src/kept-beta.ts'), hasBefore: prompt.includes('src/before.ts') || infoNotice.includes('src/before.ts'), hasFailed: prompt.includes('src/failed-write.ts') || infoNotice.includes('src/failed-write.ts') }, { hasAlpha: true, hasBeta: true, hasBefore: false, hasFailed: false });
      check('U1 synthetic back-to-message choice travels through the shipped chat entry to fork and names changed files', { buttonFound: Boolean(selectedButton), forkRequest: forkRequests.at(-1) ?? null, promptNamesKept: prompt.includes('src/kept-alpha.ts') && prompt.includes('src/kept-beta.ts'), noticeNamesKept: infoNotice.includes('src/kept-alpha.ts') && infoNotice.includes('src/kept-beta.ts') }, { buttonFound: true, forkRequest: { path: `/v1/sessions/store/${encodeURIComponent(source.id)}/fork`, beforeUser: 2 }, promptNamesKept: true, noticeNamesKept: true });

      const shown = tree.root.findByType(ChatHistory).props.messages.map((message: { text: string }) => message.text);
      const textarea = tree.root.findByType('textarea');
      check('E1 selected message still restores displayed conversation and input', { messages: shown, input: textarea.props.value, forked: activeSessionId !== source.id }, { messages: ['first', 'before change'], input: 'edit me', forked: true });
    } finally {
      toast.error = origToastError;
      toast.info = origToastInfo;
      if (tree) await act(async () => { tree!.unmount(); });
      for (const key of Object.keys(globals)) {
        const descriptor = saved.get(key);
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }

    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
