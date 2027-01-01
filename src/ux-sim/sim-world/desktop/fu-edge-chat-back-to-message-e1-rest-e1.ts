// FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-E1 — Preserve desktop/CHAT-BACK-TO-MESSAGE checks for E1
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { MetaApiOpts } from '../../../nexus/api/meta-api.js';
import { handleSessionsStoreFork } from '../../../nexus/api/sessions-store.js';
import { appendMessage, createSession, forkSessionById, loadSession } from '../../../session/index.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as baseScenarios } from './chat-back-to-message.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-E1',
    title: 'Preserve desktop/CHAT-BACK-TO-MESSAGE checks for E1',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'sessions');
      const source = createSession({ title: 'Example E1' }, root);
      for (const [role, content] of [
        ['user', 'first'],
        ['assistant', 'answer'],
        ['user', 'edit me'],
        ['assistant', 'later'],
      ] as const) {
        appendMessage(source.id, { role, content, ts: '2026-01-01T00:00:00.000Z' }, root);
      }

      const request = new Request('http://localhost/fork', {
        method: 'POST',
        body: JSON.stringify({ beforeUser: 2 }),
      });
      const response = await handleSessionsStoreFork(
        request,
        source.id,
        { noAuth: true } as MetaApiOpts,
        { fork: (id, opts) => forkSessionById(id, opts, root) },
      );
      const body = (await response.json()) as { id: string; draft?: string };
      const failures: string[] = [];
      const check = (label: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('desktop.check', { label, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
        }
      };

      check('fork request succeeds', response.status, 200);
      check('selected text returned as draft', body.draft, 'edit me');
      check(
        'fork stops before selected message',
        loadSession(body.id, root)?.messages.map((m) => m.content),
        ['first', 'answer'],
      );
      check(
        'original conversation remains available',
        loadSession(source.id, root)?.messages.map((m) => m.content),
        ['first', 'answer', 'edit me', 'later'],
      );

      const React = pwa('react');
      const { act, create } = pwa('react-test-renderer');
      const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout');
      const { ChatHistory } = await import('../../../../apps/pwa/src/components/chat/ChatHistory');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');

      const makeStorage = () => {
        const values = new Map<string, string>();
        return {
          getItem: (key: string) => values.get(key) ?? null,
          setItem: (key: string, value: string) => {
            values.set(key, value);
          },
          removeItem: (key: string) => {
            values.delete(key);
          },
          clear: () => values.clear(),
          key: (index: number) => [...values.keys()][index] ?? null,
          get length() {
            return values.size;
          },
        };
      };

      const localStorage = makeStorage();
      const win = Object.assign(new EventTarget(), {
        sessionStorage: makeStorage(),
        localStorage,
        innerWidth: 1200,
        location: { href: 'http://sim.test/app/chat', search: '', hash: '', origin: 'http://sim.test' },
        history: { state: null, replaceState() {} },
        confirm: () => true,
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
      const saved = new Map(
        Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
      );
      let tree: ReturnType<typeof create> | undefined;

      try {
        for (const [key, value] of Object.entries(globals)) {
          Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }

        const client = {
          fetchJson: async <T,>(path: string, init?: RequestInit): Promise<T> => {
            if (path.endsWith('/fork') && init?.method === 'POST') {
              const id = decodeURIComponent(path.slice('/v1/sessions/store/'.length, -'/fork'.length));
              const req = new Request(`http://sim.test${path}`, init);
              const forkResponse = await handleSessionsStoreFork(
                req,
                id,
                { noAuth: true } as MetaApiOpts,
                { fork: (sessionId, opts) => forkSessionById(sessionId, opts, root) },
              );
              return (await forkResponse.json()) as T;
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
          connectAcp: () => {
            throw new Error('Exercise the shipped chat entry through streaming fallback');
          },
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
                setSessionId,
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
          /restart|재시작/i.test(String(button.props?.['aria-label'] ?? '')) ||
          button.children.some((child: unknown) => typeof child === 'string' && /restart|재시작/i.test(child)),
        );
        const selectedButton = backButtons[1];

        await act(async () => {
          selectedButton?.props.onClick();
          for (let i = 0; i < 8; i++) await Promise.resolve();
        });

        const shown = tree.root
          .findByType(ChatHistory)
          .props.messages.map((message: { text: string }) => message.text);
        const textarea = tree.root.findByType('textarea');
        const draft = textarea.props.value;

        ctx.recorder.event('desktop.chat-back-to-message', {
          entry: 'ChatHistory back-to-message button',
          clicked: !!selectedButton,
        });

        check(
          'C1 selected message restores displayed conversation and input',
          { messages: selectedButton ? shown : [], input: selectedButton ? draft : null },
          { messages: ['first', 'answer'], input: 'edit me' },
        );
        check(
          'U1 choice travels through the shipped chat entry',
          selectedButton ? 'ChatHistory button clicked' : 'ChatHistory button missing',
          'ChatHistory button clicked',
        );

        const { SessionsStoreApi } = await import('../../../../apps/pwa/src/lib/sessions-store-api');
        const transcript = selectedButton ? await new SessionsStoreApi(client as never).transcript(source.id) : null;
        check(
          'C2 left-out conversation can be brought back',
          transcript ? transcript.messages.map((message) => message.content) : [],
          ['first', 'answer', 'edit me', 'later'],
        );
      } finally {
        if (tree) {
          await act(async () => {
            tree!.unmount();
          });
        }
        for (const key of Object.keys(globals)) {
          const descriptor = saved.get(key);
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        }
      }

      const baseScenario = baseScenarios.find((s) => s.id === 'CHAT-BACK-TO-MESSAGE');
      const baseResult = baseScenario ? await baseScenario.run(ctx) : { ok: false, diff: 'CHAT-BACK-TO-MESSAGE missing' };
      check('E1 desktop/CHAT-BACK-TO-MESSAGE still holds', baseResult.ok, true);

      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    },
  },
];
