import { createRequire } from 'node:module';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

interface ComposerObservation {
  prevented: number;
  destinations: Array<{ path: string; project: string | null }>;
  shortcut: string;
  draft: string;
  turns: string[];
  visibleUserMessages: string[];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-COMPOSER-SEND-LOSS',
  title: 'One Windows Home Enter sends the same text as one Chat turn',
  run: (ctx) => runHomeComposer(ctx, 'enter'),
}];

export async function runHomeComposer(
  { recorder }: Parameters<SimWorldScenario['run']>[0],
  intent: 'enter' | 'click',
): Promise<SimWorldScenarioOutcome> {
  const homeModule = '../../../../apps/pwa/src/components/home/DesktopHome.tsx';
  const chatModule = '../../../../apps/pwa/src/components/chat/ChatLayout.tsx';
  const historyModule = '../../../../apps/pwa/src/components/chat/ChatHistory.tsx';
  const debugModule = '../../../../apps/pwa/src/lib/debug.ts';
  const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
  const { _resetDebugForwarderForTest } = await import(debugModule);
  const { DesktopHome } = await import(homeModule);
  const { ChatLayout } = await import(chatModule);
  const { ChatHistory } = await import(historyModule);
  const { DaemonContext } = await import(providerModule);
  const { createElement } = requirePwa('react');
  const { act, create } = requirePwa('react-test-renderer');
  const makeStorage = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
  };
  const localStorage = makeStorage();
  localStorage.setItem('elanous.pwa.debug.forward', 'off');
  const location = {
    href: 'http://device/app/home/', search: '', hash: '',
    assign(path: string) {
      const url = new URL(path, location.href);
      observed.destinations.push({ path: url.pathname, project: url.searchParams.get('project') });
      Object.assign(location, { href: url.href, search: url.search, hash: url.hash });
    },
  };
  const observed: ComposerObservation = { prevented: 0, destinations: [], shortcut: '', draft: '', turns: [], visibleUserMessages: [] };
  const sessionId = 'sim-conversation';
  const projectId = 'sim project';
  const existingDraft = 'Keep this draft';
  const previousMessage = 'Earlier question';
  localStorage.setItem('elanous.pwa.snapshot.chatInput.singleton', JSON.stringify(existingDraft));
  localStorage.setItem('elanous.daemon.projectSession.sim project', sessionId);
  const client = {
    fetchJson: async (path: string, options?: { signal?: AbortSignal }) => {
      if (path === '/v1/projects') return { projects: [{ id: projectId, name: 'Sim project' }] };
      if (path === '/v1/desktop/active-project') return { projectId, at: new Date().toISOString() };
      if (path.startsWith('/v1/desktop/home')) throw new Error('No summary fixture');
      if (path === '/v1/organs') return { organs: [], version: 1 };
      if (path.startsWith('/v1/organs?')) {
        return new Promise<void>((resolve) => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      }
      return { messages: [{ role: 'user', content: previousMessage }] };
    },
    fetchResponse: async () => Response.json({ items: [], decisions: [] }),
    connectAcp: () => { throw new Error('Exercise the streaming transport'); },
    voiceWsUrl: () => '',
    subscribeChatEvents: () => () => {},
    subscribeChatFeedbackEvents: () => () => {},
    promptStream: async (body: { userText: string }) => {
      observed.turns.push(body.userText);
      return { sessionId, text: 'Received', stopReason: 'end_turn' };
    },
  };
  const daemon = { client, sessionId, config: { baseUrl: 'http://device', provider: '', token: '' },
    setSessionId() {}, setConfig() {} };
  const globals = {
    window: Object.assign(new EventTarget(), { location, sessionStorage: makeStorage(), localStorage,
      innerWidth: 1200, setTimeout, clearTimeout, navigator: { platform: 'Win32' } }),
    document: new EventTarget(), localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const render = (component: unknown) => createElement(DaemonContext.Provider, { value: daemon }, createElement(component));
  const message = 'Check the Windows composer 한글';
  let tree: ReturnType<typeof create>;
  try {
    await act(async () => { tree = create(render(DesktopHome)); });
    const textarea = () => tree.root.findByType('textarea');
    await act(async () => textarea().props.onChange({ target: { value: message } }));
    const key = {
      key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false,
      nativeEvent: { isComposing: false }, preventDefault: () => { observed.prevented++; },
    };
    const route = tree.root.findByProps({ 'data-elanous-home-route': true });
    observed.shortcut = route.findAllByType('span').at(-1).props.children;
    await act(async () => {
      textarea().props.onKeyDown({ ...key, nativeEvent: { isComposing: true } });
      textarea().props.onKeyDown({ ...key, shiftKey: true });
      if (intent === 'enter') textarea().props.onKeyDown(key);
      else tree.root.findByProps({ 'aria-label': 'Send' }).props.onClick();
      textarea().props.onKeyDown({ ...key, repeat: true });
      tree.root.findByProps({ 'aria-label': 'Send' }).props.onClick();
    });
    if (observed.destinations.length) {
      await act(async () => tree.update(render(ChatLayout)));
      observed.visibleUserMessages = tree.root.findByType(ChatHistory).props.messages
        .filter((item: { role: string }) => item.role === 'user').map((item: { text: string }) => item.text);
      observed.draft = textarea().props.value;
      await act(async () => tree.unmount());
      await act(async () => { tree = create(render(ChatLayout)); });
    }
    recorder.event('desktop.home-composer.done-when', { ...observed });
    const expected: ComposerObservation = { prevented: intent === 'enter' ? 2 : 1, destinations: [{ path: '/app/chat/', project: projectId }],
      shortcut: 'Enter to send', draft: existingDraft, turns: [message], visibleUserMessages: [previousMessage, message] };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true } : { ok: false, diff: JSON.stringify({ observed, expected }) };
  } finally {
    try { await act(async () => tree?.unmount()); }
    finally {
      _resetDebugForwarderForTest();
      for (const key of Object.keys(globals)) {
        if (original[key]) Object.defineProperty(globalThis, key, original[key]);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  }
}
