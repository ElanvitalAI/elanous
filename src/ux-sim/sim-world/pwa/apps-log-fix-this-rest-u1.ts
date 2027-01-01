// U1 of APPS-LOG-FIX-THIS: a version-4 stack trace is shown, and «고쳐 줘» fills an unsent draft.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createAppRunLog } from '../../../nexus/apps/app-run-log.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-LOG-FIX-THIS-REST-U1',
  title: 'A version-4 stack trace is offered as an unsent repair',
  async run(ctx) {
    const globals = globalThis as Record<string, unknown>;
    const oldWindow = globals.window;
    const oldDocument = globals.document;
    const oldAct = globals.IS_REACT_ACT_ENVIRONMENT;
    let tree: { unmount(): void; root: { findAllByType(type: string): Array<{ children: string[]; props: { onClick?: () => void } }> }; toJSON(): unknown } | undefined;
    const store = createAppRunLog({
      root: join(ctx.universeRoot, `logs-u1-${ctx.seed}`),
      ownerId: 'owner',
      runId: 'run',
      version: 'v4',
      secrets: ['private-token'],
    });
    try {
      store.append('stderr', 'Error: private-token\n    at app.ts:4\n');
      const source = {
        userSlug: 'owner',
        host: {
          slugs: ['notes'],
          getManifest: () => undefined,
          readRunLogs: async (slug: string, user: string) => (slug === 'notes' && user === 'owner' ? store.read() : null),
        },
      } as never;
      const storage = new Map<string, string>();
      let location = '';
      globals.window = {
        location: { search: '?id=notes', assign: (value: string) => { location = value; } },
        sessionStorage: {
          setItem: (key: string, value: string) => storage.set(key, value),
          getItem: (key: string) => storage.get(key) ?? null,
          removeItem: (key: string) => storage.delete(key),
        },
        dispatchEvent: () => true,
      };
      globals.document = { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} };
      globals.IS_REACT_ACT_ENVIRONMENT = true;
      const { createElement } = requirePwa('react');
      const { create, act } = requirePwa('react-test-renderer');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { default: AppPage } = await import('../../../../apps/pwa/src/app/apps/app/page.js');
      const calls: string[] = [];
      const client = {
        fetchJson: async (path: string) => {
          calls.push(path);
          if (path === '/v1/apps') return { apps: [{ slug: 'notes', name: 'Notes', lifecycle: { currentVersion: 'v5' } }] };
          if (path === '/v1/apps/notes/versions') return { versions: [] };
          const response = await handleMyApps(new Request(`http://local${path}`), source);
          if (!response.ok) throw new Error('unavailable');
          return response.json();
        },
      };
      await act(async () => {
        tree = create(createElement(DaemonContext.Provider, { value: { client } }, createElement(AppPage)));
      });
      const button = (label: string) => tree!.root.findAllByType('button').find((node) => node.children.join('') === label);
      await act(async () => { button('Logs')?.props.onClick?.(); });
      const shown = JSON.stringify(tree!.toJSON());
      // C1: the kept log of an earlier version is the one on screen, and the secret is not in it.
      if (!shown.includes('v4') || !shown.includes('at app.ts:4') || shown.includes('private-token')) {
        return simWorldFailure('C1: expected the kept version-4 stack trace with the secret masked');
      }
      // E1: the repair is offered from that shown log, not from a send.
      const fix = button('고쳐 줘') ?? button('Fix this error');
      if (!fix) return simWorldFailure('E1: expected the repair button on the shown log');
      await act(async () => { fix.props.onClick?.(); });
      const draft = storage.get('elanous.pwa.sharePrefill') ?? '';
      // U1: the draft names the version and is not sent.
      if (location !== '/app/chat/' || !draft.includes('v4') || draft.includes('private-token') || calls.some((path) => path.startsWith('/v1/chat'))) {
        return simWorldFailure('U1: expected an unsent version-4 draft and no send');
      }
      ctx.recorder.event('check', { id: 'C1-E1-U1', version: 'v4', sent: false });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally {
      if (tree) tree.unmount();
      store.close();
      globals.window = oldWindow;
      globals.document = oldDocument;
      globals.IS_REACT_ACT_ENVIRONMENT = oldAct;
    }
  },
}];
