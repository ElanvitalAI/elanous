// FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-U1 — Verify chat back-to-message confirmation and fork without file reporting
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { appendMessage, createSession, forkSessionById, loadSession } from '../../../session/index.js';
import { handleSessionsStoreFork } from '../../../nexus/api/sessions-store.js';
import type { MetaApiOpts } from '../../../nexus/api/meta-api.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-U1',
    title: 'Verify chat back-to-message confirmation and fork without file reporting',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'sessions');
      const workspaceDir = join(ctx.universeRoot, 'workspace');
      mkdirSync(workspaceDir, { recursive: true });
      const trackedFile = join(workspaceDir, 'changed-file.ts');
      const originalFileBody = '// modified workspace file\nexport const kept = true;\n';
      writeFileSync(trackedFile, originalFileBody, 'utf8');

      const source = createSession({ title: 'Example' }, root);
      for (const [role, content] of [
        ['user', 'first'],
        ['assistant', 'answer'],
        ['user', 'edit me'],
        ['assistant', 'later'],
      ] as const) {
        appendMessage(source.id, { role, content, ts: '2026-01-01T00:00:00.000Z' }, root);
      }

      const failures: string[] = [];
      const check = (label: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('desktop.check', { label, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
        }
      };

      const React = pwa('react');
      const { act, create } = pwa('react-test-renderer');
      const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout');
      const { ChatHistory } = await import('../../../../apps/pwa/src/components/chat/ChatHistory');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
      const { SessionsStoreApi } = await import('../../../../apps/pwa/src/lib/sessions-store-api');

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
      let forkResponseBody: Record<string, unknown> | null = null;
      let activeSessionId = source.id;

      const localStorage = makeStorage();
      const win = Object.assign(new EventTarget(), {
        sessionStorage: makeStorage(),
        localStorage,
        innerWidth: 1200,
        location: { href: 'http://sim.test/app/chat', search: '', hash: '', origin: 'http://sim.test' },
        history: { state: null, replaceState() {} },
        confirm: (message?: string) => {
          confirmPrompts.push(String(message ?? ''));
          return true;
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
        for (const [key, value] of Object.entries(globals)) {
          Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }

        const client = {
          fetchJson: async <T,>(path: string, init?: RequestInit): Promise<T> => {
            if (path.endsWith('/fork') && init?.method === 'POST') {
              const id = decodeURIComponent(path.slice('/v1/sessions/store/'.length, -'/fork'.length));
              const request = new Request(`http://sim.test${path}`, init);
              const forkResponse = await handleSessionsStoreFork(
                request,
                id,
                { noAuth: true } as MetaApiOpts,
                { fork: (sessionId, opts) => forkSessionById(sessionId, opts, root) },
              );
              const parsed = (await forkResponse.json()) as Record<string, unknown>;
              forkResponseBody = parsed;
              return parsed as T;
            }

            if (path.startsWith('/v1/sessions/store/')) {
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
                setSessionId: (nextId: string) => {
                  activeSessionId = nextId;
                  setSessionId(nextId);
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

        await act(async () => {
          selectedButton?.props.onClick();
          for (let i = 0; i < 8; i++) await Promise.resolve();
        });

        const shown = tree.root.findByType(ChatHistory).props.messages.map((message: { text: string }) => message.text);
        const textarea = tree.root.findByType('textarea');
        const draft = textarea.props.value;

        ctx.recorder.event('desktop.chat-back-to-message-u1', {
          entry: 'ChatHistory back-to-message button',
          confirmPrompts,
          activeSessionId,
        });

        // C1: confirmation names no changed files
        check(
          'C1 confirmation prompt asks without naming changed files',
          confirmPrompts,
          ['Start again from this message? The current input will be replaced. The original conversation remains in your history.'],
        );

        // C1: fork copies conversation history without identifying or reverting workspace file changes
        const forkedId = typeof forkResponseBody?.['id'] === 'string' ? (forkResponseBody['id'] as string) : '';
        const forkedSession = forkedId ? loadSession(forkedId, root) : null;
        check(
          'C1 fork copies truncated conversation history without file-reporting keys',
          {
            messages: forkedSession?.messages.map((m) => m.content) ?? [],
            hasFileReportingKey: Boolean(
              forkResponseBody &&
                ('changedFiles' in forkResponseBody || 'revertedFiles' in forkResponseBody || 'files' in forkResponseBody),
            ),
            workspaceFileIntact: readFileSync(trackedFile, 'utf8') === originalFileBody,
          },
          {
            messages: ['first', 'answer'],
            hasFileReportingKey: false,
            workspaceFileIntact: true,
          },
        );

        // E1: already delivered piece stays as it is (draft restored, displayed history updated, source preserved)
        const transcript = selectedButton
          ? await new SessionsStoreApi(client as never).transcript(source.id)
          : null;
        check(
          'E1 draft restored and source conversation preserved',
          {
            shown,
            draft,
            sourceMessages: transcript ? transcript.messages.map((m) => m.content) : [],
          },
          {
            shown: ['first', 'answer'],
            draft: 'edit me',
            sourceMessages: ['first', 'answer', 'edit me', 'later'],
          },
        );
      } finally {
        if (tree) await act(async () => { tree!.unmount(); });
        for (const key of Object.keys(globals)) {
          const descriptor = saved.get(key);
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        }
      }

      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    },
  },
];
