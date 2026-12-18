import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SESSION-LIST-1',
  title: 'Desktop sessions show recent rows and an empty state',
  async run(ctx) {
    const { createElement } = requirePwa('react');
    const { act, create } = requirePwa('react-test-renderer');
    const { DaemonContext } = requirePwa('./src/components/providers/DaemonProvider.tsx');
    const { ChatConversationList } = requirePwa('./src/components/chat/ChatConversationList.tsx');
    const { getSessionsService, _resetSessionsServiceSingletonForTest } = requirePwa('./src/lib/sessions-service.ts');
    const store = join(ctx.universeRoot, 'sessions.json');
    const client = {
      sessionStoreEventsUrl: () => '',
      async fetchJson(path: string) {
        if (path === '/v1/sessions/store') return Bun.file(store).json();
        if (path === '/v1/projects') return { projects: [] };
        throw new Error(`Unexpected request: ${path}`);
      },
    };
    const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'b' };
    const saved = Object.getOwnPropertyDescriptors(globalThis);
    const devices = {
      navigator: { userAgent: 'Electron/33.0' },
      window: Object.assign(new EventTarget(), { location: { search: '' }, localStorage: { getItem: () => null } }),
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    let tree: ReturnType<typeof create>;
    try {
      for (const [key, value] of Object.entries(devices)) Object.defineProperty(globalThis, key, { configurable: true, value });
      const card = { source: 'cli', messageCount: 1, active: false, preview: '', createdAt: '2026-12-01T00:00:00Z' };
      await Bun.write(store, JSON.stringify({ sessions: [
        { ...card, id: 'a', title: 'First draft', updatedAt: '2026-12-01T10:00:00Z' },
        { ...card, id: 'b', title: 'Release notes', updatedAt: '2026-12-01T11:00:00Z' },
      ] }));
      await act(async () => {
        tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(ChatConversationList)));
      });
      const service = getSessionsService(client);
      async function screen() {
        await act(async () => { await service.forceRefresh(); });
        const groups = tree.root.findAllByProps({ 'data-elanous-chat-group': 'no-project' });
        const rows = groups.flatMap((group: typeof tree.root) => group.findAllByType('li')
          .map((item: typeof tree.root) => item.findAllByType('span')[0]?.children.join('')));
        const empty = tree.root.findAllByType('p').some((p: typeof tree.root) => p.children.join('') === 'No chats yet');
        const alerts = tree.root.findAllByProps({ role: 'alert' }).length;
        ctx.recorder.event('desktop.session-list.screen', { rows, empty, alerts });
        return { rows, empty, alerts };
      }
      const populated = await screen();
      await Bun.write(store, '{"sessions":[]}');
      const cleared = await screen();
      const expected = [
        { rows: ['Release notes', 'First draft'], empty: false, alerts: 0 },
        { rows: [], empty: true, alerts: 0 },
      ];
      const actual = [populated, cleared];
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
    } finally {
      await act(async () => tree?.unmount());
      _resetSessionsServiceSingletonForTest();
      for (const key of Object.keys(devices)) {
        if (saved[key]) Object.defineProperty(globalThis, key, saved[key]);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  },
}];
