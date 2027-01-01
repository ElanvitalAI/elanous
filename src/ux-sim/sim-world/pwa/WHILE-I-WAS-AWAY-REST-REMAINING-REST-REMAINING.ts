// Synthetic events across independent writers reach each shipped mobile chat entry and the persistent away card.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { NoticeLedger } from '../../../notices/notice-ledger.js';
import { NoticeDoor, _setNoticeDoorForTest } from '../../../notices/notice-door.js';
import { handleNotices } from '../../../notices/notices-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WHILE-I-WAS-AWAY-REST-REMAINING-REST-REMAINING',
  title: 'Mobile away account and persistent dismissal',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'away.db');
    let ledger = new NoticeLedger(path);
    let now = 1_000_000;
    const makeDoor = () => new NoticeDoor(ledger, { now: () => now, subscriptions: () => [] });
    let door = makeDoor();
    _setNoticeDoorForTest(door);
    const auth = { bearerToken: 'test-owner' };
    const headers = { authorization: 'Bearer test-owner' };
    const get = () => handleNotices(new Request('https://example.test/v1/notices/away', { headers }), auth);
    const originalFetch = globalThis.fetch;
    const originalGlobals = new Map(['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Element'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), {
      innerWidth: 412, matchMedia: () => Object.assign(new EventTarget(), { matches: true }),
      CustomEvent, HTMLElement: class HTMLElement {}, Element: class Element {}, Node: class Node {}, location: { search: '', href: 'https://example.test/chat' }, history: { state: null, replaceState() {} }, sessionStorage: storage, localStorage: storage,
    }) });
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class HTMLElement {} });
    Object.defineProperty(globalThis, 'Element', { configurable: true, value: class Element {} });
    const head = { appendChild() {}, removeChild() {} };
    const document = Object.assign(new EventTarget(), { head, getElementsByTagName: () => [head], createElement: () => ({ setAttribute() {}, appendChild() {}, parentNode: head }), createTextNode: () => ({}), querySelector: () => null, querySelectorAll: () => [] });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'phone' } });
    const originalAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    const requirePwa = createRequire(join(process.cwd(), 'apps/pwa/package.json'));
    const React = requirePwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react/index.js');
    const renderer = requirePwa('react-test-renderer') as typeof import('../../../../apps/pwa/node_modules/@types/react-test-renderer/index.js');
    const { AwayCard } = await import('../../../../apps/pwa/src/components/chat/AwayCard.js');
    let tree: ReturnType<typeof renderer.create> | undefined;
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => handleNotices(new Request(input, init), auth)) as typeof fetch;
    try {
      door.happened({ key: 'before', kind: 'task_done', name: 'before', place: 'chat', url: '/app/chat' });
      const beat = await handleNotices(new Request('https://example.test/v1/notices/here', { method: 'POST', headers, body: JSON.stringify({ page: 'desktop', device: 'desktop', kind: 'computer', front: true, idleMs: 0, places: [], can: true }) }), auth);
      assert.equal(beat.status, 200);
      assert.equal((await handleNotices(new Request('https://example.test/v1/notices/away'), auth)).status, 401);
      // source: src/notices/away.ts — beyond the two-hour away threshold.
      now += 3 * 60 * 60 * 1000;
      // Independent writers start together, sharing only the product ledger.
      const worker = (key: string, kind: string) => {
        const script = `import { NoticeLedger } from ${JSON.stringify(join(process.cwd(), 'src/notices/notice-ledger.ts'))};
          import { NoticeDoor } from ${JSON.stringify(join(process.cwd(), 'src/notices/notice-door.ts'))};
          const ledger = new NoticeLedger(${JSON.stringify(path)});
          const door = new NoticeDoor(ledger, { now: () => ${now}, subscriptions: () => [] });
          door.happened({ key: ${JSON.stringify(key)}, kind: ${JSON.stringify(kind)}, name: ${JSON.stringify(key)}, place: 'chat', url: '/app/chat' });
          ledger.close();`;
        return Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
      };
      const writers = [worker('ended', 'task_done'), worker('failed', 'task_failed'), worker('waiting', 'task_waiting')];
      for (const writer of writers) {
        const [code, error] = await Promise.all([writer.exited, new Response(writer.stderr).text()]);
        assert.equal(code, 0, error);
      }
      door.happened({ key: 'ended', kind: 'task_done', name: 'ended', place: 'chat', url: '/app/chat' });
      const response = await get();
      assert.equal(response.status, 200);
      const account = await response.json() as { through: number; completed: { name: string }[]; failed: { name: string }[]; waiting: { name: string }[] };
      assert.deepEqual(account.completed.map(item => item.name), ['ended']);
      assert.deepEqual(account.failed.map(item => item.name), ['failed']);
      assert.deepEqual(account.waiting.map(item => item.name), ['waiting']);
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { default: RootPage } = await import('../../../../apps/pwa/src/app/page.js');
      const { default: ChatPage } = await import('../../../../apps/pwa/src/app/chat/page.js');
      const { default: TermPage } = await import('../../../../apps/pwa/src/app/term/page.js');
      const client = { fetchJson: async (route: string) => route === '/v1/projects' ? { projects: [] } : { sessions: [], messages: [] },
        fetchResponse: async () => Response.json({}), subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {}, sessionStoreEventsUrl: () => '', voiceWsUrl: () => '', connectAcp: () => { throw Error('offline'); } };
      const daemon = { client, config: { baseUrl: 'https://example.test', token: 'test-owner', provider: '' }, sessionId: 'one', setSessionId() {}, setConfig() {} };
      for (const Page of [RootPage, ChatPage, TermPage]) {
        await renderer.act(async () => { tree = renderer.create(React.createElement(DaemonContext.Provider, { value: daemon as never }, React.createElement(Page))); });
        assert.ok(tree);
        assert.equal(tree.root.findAllByProps({ 'aria-label': 'While I was away' }).length, 1, `mobile entry ${Page.name}`);
        assert.deepEqual(tree.root.findAllByType('a').filter(item => item.props.href === '/app/chat').map(item => item.children.join('')), ['failed', 'ended', 'waiting']);
        await renderer.act(async () => { tree!.unmount(); });
        tree = undefined;
      }
      await renderer.act(async () => { tree = renderer.create(React.createElement(AwayCard, { baseUrl: 'https://example.test', token: 'test-owner' })); });
      assert.ok(tree);
      assert.equal(tree.root.findAllByProps({ 'aria-label': 'While I was away' }).length, 1);
      assert.deepEqual(tree.root.findAllByType('a').map(item => item.children.join('')), ['failed', 'ended', 'waiting']);
      await renderer.act(async () => { tree!.root.findByType('button').props.onClick(); });
      assert.equal(tree.toJSON(), null);
      await renderer.act(async () => { tree!.unmount(); });
      tree = undefined;
      _setNoticeDoorForTest(undefined);
      ledger.close();
      ledger = new NoticeLedger(path);
      door = makeDoor();
      _setNoticeDoorForTest(door);
      const reopened = await (await get()).json() as { completed: unknown[]; failed: unknown[]; waiting: unknown[] };
      assert.deepEqual([reopened.completed, reopened.failed, reopened.waiting], [[], [], []]);
      await renderer.act(async () => { tree = renderer.create(React.createElement(AwayCard, { baseUrl: 'https://example.test', token: 'test-owner' })); });
      assert.equal(tree!.toJSON(), null);
      ctx.recorder.event('away-route-reopened', { completed: 1, failed: 1, waiting: 1, afterDismissal: 0 });
      ctx.recorder.event('mobile-entry-card', { routes: ['/', '/chat', '/term'], independentWriters: 3, reopened: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Away route: ${error instanceof AggregateError ? error.errors.map((e: Error) => e.stack ?? String(e)).join("; ") : String(error)}`);
    } finally {
      if (tree) await renderer.act(async () => { tree!.unmount(); });
      globalThis.fetch = originalFetch;
      for (const [key, descriptor] of originalGlobals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
      if (originalAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalAct);
      else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
      _setNoticeDoorForTest(undefined);
      ledger.close();
    }
  },
}];
