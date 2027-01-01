import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createAppRunLog } from '../../../nexus/apps/app-run-log.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-LOG-FIX-THIS', title: 'App logs open an unsent repair draft',
  async run(ctx) {
    const globals = globalThis as Record<string, unknown>;
    const oldWindow = globals.window, oldDocument = globals.document, oldAct = globals.IS_REACT_ACT_ENVIRONMENT;
    let tree: any;
    const store = createAppRunLog({ root: join(ctx.universeRoot, `logs-${ctx.seed}`), ownerId: 'owner', runId: 'run', version: 'v4', secrets: ['private-token'] });
    try {
      for (const file of ['apps/pwa/src/components/my-apps/AppPage.tsx', 'apps/pwa/src/components/my-apps/tabs/logs.tsx', 'src/app-card/routes.ts']) ctx.recorder.event('product', { file, bytes: ctx.readProduct(file).length });
      for (let i = 0; i < 55; i++) store.append('stdout', `line ${i}\n`);
      store.append('stderr', 'Error: private-token\n    at app.ts:1\n');
      let mode: 'normal' | 'empty' | 'error' = 'normal';
      const source = { userSlug: 'owner', host: { slugs: ['notes'], getManifest: () => undefined,
        readRunLogs: async (slug: string, user: string) => {
          if (slug !== 'notes' || user !== 'owner') return null;
          if (mode === 'error') throw new Error('unreadable');
          return mode === 'empty' ? [] : store.read();
        } } } as never;
      const storage = new Map<string, string>();
      let location = '';
      globals.window = { location: { search: '?id=notes', assign: (value: string) => { location = value; } },
        sessionStorage: { setItem: (key: string, value: string) => storage.set(key, value), getItem: (key: string) => storage.get(key) ?? null, removeItem: (key: string) => storage.delete(key) }, dispatchEvent: () => true };
      globals.document = { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} };
      globals.IS_REACT_ACT_ENVIRONMENT = true;
      const { createElement } = requirePwa('react');
      const { create, act } = requirePwa('react-test-renderer');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { default: AppPage } = await import('../../../../apps/pwa/src/app/apps/app/page.js');
      const calls: string[] = [];
      const client = { fetchJson: async (path: string) => {
        calls.push(path);
        if (path === '/v1/apps') return { apps: [{ slug: 'notes', name: 'Notes', lifecycle: { currentVersion: 'v5' } }] };
        if (path === '/v1/apps/notes/versions') return { versions: [] };
        const response = await handleMyApps(new Request(`http://local${path}`), source);
        if (!response.ok) throw new Error('unavailable');
        return response.json();
      } };
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client } }, createElement(AppPage))); });
      const button = (label: string) => tree.root.findAllByType('button').find((node: any) => node.children.join('') === label);
      await act(async () => { button('Logs').props.onClick(); });
      const text = () => JSON.stringify(tree.toJSON());
      if (!text().includes('Error: [redacted · 13 characters]') || text().includes('private-token') || !text().includes('v4') || !text().includes('Error')) return simWorldFailure('Expected masked timestamped error from the log');
      if (!button('Older lines')) return simWorldFailure('Expected older lines button');
      await act(async () => { button('Older lines').props.onClick(); });
      if (!text().includes('line 0')) return simWorldFailure('Older lines did not load');
      await act(async () => { button('Fix this error').props.onClick(); });
      const draft = storage.get('elanous.pwa.sharePrefill') ?? '';
      const reference = draft.match(/\/v1\/my-apps\/hosted%3Anotes\/logs\?ref=[a-f0-9]{64}/)?.[0];
      if (location !== '/app/chat/' || !draft.includes('Notes') || !draft.includes('v4') || !draft.includes('not the current live version') || !reference || draft.includes('Error:') || draft.includes('line 54') || draft.includes('private-token')) return simWorldFailure('Expected an unsent versioned draft with a log reference and no log lines');
      if (draft.includes('try-change')) return simWorldFailure('Repair draft must not request a try-change');
      if (draft.includes('new preview version')) return simWorldFailure('Repair draft must not request a new preview version');
      const resolved = await handleMyApps(new Request(`http://local${reference}`), source);
      const selection = await resolved.json() as { records: { line?: string }[]; selected: number };
      if (resolved.status !== 200 || selection.records[selection.selected]?.line !== 'Error: [redacted · 13 characters]' || !selection.records.some(row => row.line === 'line 54')) return simWorldFailure('Reference did not resolve the selected error and surrounding logs');
      const missing = await handleMyApps(new Request(`http://local${reference.replace('hosted%3Anotes', 'hosted%3Aother')}`), source);
      if (missing.status !== 404) return simWorldFailure('Reference allowed access to another app');
      const invalid = await handleMyApps(new Request('http://local/v1/my-apps/hosted%3Anotes/logs?ref=unknown'), source);
      if (invalid.status !== 400) return simWorldFailure('Invalid reference was not refused');
      mode = 'empty';
      if ((await handleMyApps(new Request(`http://local${reference}`), source)).status !== 404) return simWorldFailure('Expired reference was not refused');
      mode = 'error';
      if ((await handleMyApps(new Request(`http://local${reference}`), source)).status !== 503) return simWorldFailure('Failed reference read was not reported');
      mode = 'normal';
      if (calls.some(path => !path.startsWith('/v1/apps') && !path.startsWith('/v1/my-apps/'))) return simWorldFailure('Unexpected send');
      const refused = await handleMyApps(new Request('http://local/v1/my-apps/hosted%3Aother/logs'), source);
      if (refused.status !== 404) return simWorldFailure('Other app was not refused');
      mode = 'empty'; await act(async () => { button('Refresh logs').props.onClick(); });
      if (!text().includes('This app has printed nothing yet.')) return simWorldFailure('Empty state missing');
      mode = 'error'; await act(async () => { button('Refresh logs').props.onClick(); });
      if (!text().includes('Could not read logs.')) return simWorldFailure('Read failure missing');
      ctx.recorder.event('check', { id: 'C1-C2-E1-E2-E3-E4-U1' });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { if (tree) tree.unmount(); store.close(); globals.window = oldWindow; globals.document = oldDocument; globals.IS_REACT_ACT_ENVIRONMENT = oldAct; }
  },
}];
