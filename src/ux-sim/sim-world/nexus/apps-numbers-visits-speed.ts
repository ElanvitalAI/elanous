import { strictEqual } from 'node:assert';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

{
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
}
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const APP_KEY = 'nexus-numbers-scene-key-with-at-least-256-bits';
const MANIFEST = `apiVersion: elanous.app/v0
slug: numbers-demo
title: Numbers demo
frontend: { kind: static-export, out: out }
roles:
  public: { via: public-read }
`;

function visit(host: string, path: string, address: string): Request {
  return new Request(`https://${host}${path}`, { headers: { host, 'x-forwarded-for': address } });
}

const prScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-NUMBERS-VISITS-SPEED',
  title: 'Each app counts visits, errors and response speed locally',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, `numbers-${ctx.seed}-`));
    const apps = join(root, 'apps');
    const app = join(apps, 'numbers-demo');
    mkdirSync(join(app, 'out'), { recursive: true });
    writeFileSync(join(app, 'app.yaml'), MANIFEST);
    writeFileSync(join(app, 'out', 'index.html'), '<main>numbers</main>');
    let clock = new Date('2026-12-29T23:50:00Z');
    const { appHost: realAppHost, issues } = loadNexusAppHost(apps, undefined, {
      dir: join(root, 'auth'), key: APP_KEY, now: () => clock.getTime(),
    }, 'scene-owner');
    // Simulate the transport supplying its peer address, rather than trusting a request header in the host.
    const appHost = { ...realAppHost, handle: (request: Request) => realAppHost.handle(request, request.headers.get('x-forwarded-for') ?? undefined) };
    const addresses = ['198.51.100.11', '198.51.100.12', '198.51.100.13', '198.51.100.14', '198.51.100.15'];
    const host = 'numbers-demo--scene-owner.elanous.app';
    try {
      strictEqual(issues.length, 0, 'the real app host should mount the fake app');
      for (let index = 0; index < 50; index++) {
        const address = addresses[index % addresses.length]!;
        const path = index < 5 ? `/missing?secret=query-${index}` : '/';
        strictEqual((await appHost.handle(visit(host, path, address)))?.status, index < 5 ? 404 : 200);
      }
      const yesterday = appHost.requestMetrics?.('numbers-demo');
      strictEqual(yesterday?.requests, 50, 'the first day has fifty requests');
      strictEqual(yesterday?.dailyDistinctVisitors['2026-12-29'], 5, 'the first day has five distinct visitors');
      const yesterdayHash = JSON.parse(readFileSync(join(root, 'app-request-metrics', 'requests.jsonl'), 'utf8').trim().split('\n')[0]!).visitorHash as string;

      clock = new Date('2026-12-30T00:10:00Z');
      for (let index = 0; index < 50; index++) {
        const address = addresses[index % addresses.length]!;
        const path = index < 5 ? `/missing?secret=next-day-${index}` : '/';
        strictEqual((await appHost.handle(visit(host, path, address)))?.status, index < 5 ? 404 : 200);
      }
      const metrics = appHost.requestMetrics?.('numbers-demo');
      strictEqual(metrics?.requests, 100, 'one hundred visits are retained');
      strictEqual(metrics?.errorRate, 0.1, 'ten of one hundred visits are errors');
      strictEqual(typeof metrics?.medianResponseTimeMs, 'number', 'the middle response time is shown');
      strictEqual(metrics?.statusClasses['2xx'], 90, 'ninety visits are successful');
      strictEqual(metrics?.statusClasses['4xx'], 10, 'ten visits are client errors');
      strictEqual(metrics?.sevenDay.requests, 100, 'the seven-day total includes both test days');
      strictEqual(metrics?.dailyDistinctVisitors['2026-12-29'], 5, 'yesterday keeps five daily hashes');
      strictEqual(metrics?.dailyDistinctVisitors['2026-12-30'], 5, 'today keeps five daily hashes');

      const rows = readFileSync(join(root, 'app-request-metrics', 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { at: string; path: string; visitorHash: string | null });
      const todayHash = rows.find(row => row.at.startsWith('2026-12-30') && row.visitorHash)?.visitorHash;
      strictEqual(todayHash === yesterdayHash, false, 'the daily salt prevents linking the same visitor across midnight');
      strictEqual(rows.some(row => row.path.includes('?')), false, 'kept paths contain no query string');
      strictEqual(rows.some(row => JSON.stringify(row).includes('198.51.100.')), false, 'kept numbers contain no visitor address');
      strictEqual(rows.some(row => JSON.stringify(row).includes('secret=')), false, 'kept numbers contain no query text');
      ctx.recorder.event('app.numbers.checked', { requests: 100, errorRate: 0.1, days: 2, visitorsPerDay: 5 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally {
      appHost.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];

// Exercise app traffic through the shipped Nexus entry and read the owner-only numbers door.
import { readdirSync } from 'node:fs';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { simWorldFailure } from '../types.js';

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-NUMBERS-VISITS-SPEED',
  title: 'App traffic numbers stay private across midnight',
  async run(ctx) {
    const root = join(ctx.universeRoot, `numbers-${ctx.seed}`);
    mkdirSync(join(root, 'hosted', 'notes', 'out'), { recursive: true });
    writeFileSync(join(root, 'hosted', 'notes', 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: notes\ntitle: Notes\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public: { via: public-read }\n');
    writeFileSync(join(root, 'hosted', 'notes', 'out', 'index.html'), '<html>Notes</html>');
    let now = Date.parse('2026-01-01T23:00:00Z');
    const mounted = loadNexusAppHost(join(root, 'hosted'), undefined, { dir: join(root, 'auth'), key: crypto.randomUUID() + crypto.randomUUID(), now: () => now });
    const failures: string[] = [];
    const check = (condition: boolean, expected: string, observed: unknown) => {
      if (!condition) failures.push(`expected ${expected}; observed ${JSON.stringify(observed)}`);
    };
    try {
      check(mounted.issues.length === 0, 'an app mounted without issues', mounted.issues);
      const credential = crypto.randomUUID();
      const opts = { metaApi: { bearerToken: credential, noAuth: false }, appCatalogRoot: root, appHost: mounted.appHost,
        appLifecycleSnapshots: () => [], appVersionStore: () => ({ list: () => [], close() {} }) } as never;
      const proxy = createDevProxyRuntimeRef();
      const addresses = Array.from({ length: 5 }, (_, i) => `192.0.2.${i + 1}`);
      const query = 'private-query-marker';
      const responses: number[] = [];
      for (let i = 0; i < 100; i++) {
        if (i === 50) now = Date.parse('2026-01-02T00:00:00Z');
        const path = i % 10 === 0 ? '/missing' : '/';
        const request = new Request(`http://notes.app.localhost${path}?${query}=${i}`, { headers: { host: 'notes.app.localhost' } });
        const server = { requestIP: () => ({ address: addresses[i % 5] }) } as never;
        const response = await routeRequest(request, opts, server, null, proxy);
        responses.push(response?.status ?? 0);
        if (response) await response.arrayBuffer();
      }
      check(responses.filter(status => status === 200).length === 90, '90 successful visits', responses.filter(status => status === 200).length);
      check(responses.filter(status => status === 404).length === 10, '10 failing visits', responses.filter(status => status === 404).length);
      const owner = await routeRequest(new Request('http://127.0.0.1/v1/my-apps/hosted%3Anotes/numbers', {
        headers: { authorization: `Bearer ${credential}` },
      }), opts, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, proxy);
      check(owner?.status === 200, 'the owner numbers page data door to answer 200', owner?.status);
      if (owner?.status === 200) {
        const body = await owner.json() as { requests?: number; errorShare?: number; medianMs?: number; days?: Array<{ visitors?: string[] }> };
        check(body.requests === 100, '100 requests', body.requests);
        check(body.errorShare === 0.1, 'an error share of 0.1', body.errorShare);
        check(typeof body.medianMs === 'number' && Number.isFinite(body.medianMs) && body.medianMs >= 0, 'a measured middle response time', body.medianMs);
        // Render the shipped view with its client routed through the real owner endpoint.
        const { createElement } = requirePwa('react');
        const { create, act } = requirePwa('react-test-renderer');
        const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
        const { Numbers } = await import('../../../../apps/pwa/src/components/my-apps/Numbers.js');
        const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
        let tree: any;
        const fetched: string[] = [];
        try {
          const fetchJson = async (path: string) => {
            fetched.push(path);
            const response = await routeRequest(new Request(`http://127.0.0.1${path}`, {
              headers: { authorization: `Bearer ${credential}` },
            }), opts, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, proxy);
            if (!response?.ok) throw new Error(`numbers fetch failed: ${response?.status}`);
            return response.json();
          };
          await act(async () => {
            tree = create(createElement(DaemonContext.Provider, { value: { client: { fetchJson } } }, createElement(Numbers, { slug: 'notes' })));
          });
          check(fetched.length === 1 && fetched[0] === '/v1/my-apps/hosted%3Anotes/numbers', 'the Numbers view to fetch the owner numbers door', fetched);
          const text = (node: any): string => node.children.map((child: any) => typeof child === 'string' ? child : text(child)).join('');
          const sections = tree.root.findAllByType('section');
          const sevenDays = sections.find((section: any) => section.findAllByType('h3').some((heading: any) => text(heading) === 'Seven days'));
          const fields = sevenDays?.findAllByType('dl')[0]?.children ?? [];
          const field = (label: string) => {
            const index = fields.findIndex((node: any) => node.type === 'dt' && text(node) === label);
            return index < 0 || !fields[index + 1] ? undefined : text(fields[index + 1]);
          };
          check(field('Requests') === '100', 'seven-day page requests 100', field('Requests'));
          check(field('Error share') === '10.0%', 'seven-day page error share 10.0%', field('Error share'));
          check(typeof body.medianMs === 'number' && field('Middle response time') === `${body.medianMs} ms`, `seven-day page middle response time ${body.medianMs} ms`, field('Middle response time'));
        } finally {
          if (tree) await act(async () => { tree.unmount(); });
          if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct);
          else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        }
        const first = body.days?.[0]?.visitors;
        const second = body.days?.[1]?.visitors;
        check(first?.length === 5 && second?.length === 5, 'five distinct daily visitor digests on each day', [first?.length, second?.length]);
        if (first && second) check(first.every(digest => !second.includes(digest)), 'unlinked visitor digests across midnight', 'overlapping digests');
      }
      // Render the actual Metrics tab, routing both numbers requests to the real server.
      const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/app/apps/detail/?id=notes', pretendToBeVisual: true });
      const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
        HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
        Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true };
      const originals = Object.getOwnPropertyDescriptors(globalThis);
      for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      const { createElement, act } = requirePwa('react') as { createElement: (...args: any[]) => any; act: (fn: () => Promise<void>) => Promise<void> };
      const { createRoot } = requirePwa('react-dom/client') as { createRoot: (element: Element) => { render: (node: unknown) => void; unmount: () => void } };
      const pageModule = '../../../../apps/pwa/src/components/my-apps/AppPage.tsx';
      const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
      const { AppPage } = await import(pageModule);
      const { DaemonContext } = await import(providerModule);
      const page = createRoot(dom.window.document.getElementById('root')!);
      try {
        const client = { fetchJson: async (path: string) => {
          if (path === '/v1/apps') return { apps: [{ slug: 'notes', name: 'Notes' }] };
          if (path === '/v1/apps/notes/versions') return { versions: [] };
          if (path === '/v1/apps/notes/comments') return { comments: [] };
          const response = await routeRequest(new Request(`http://127.0.0.1${path}`, { headers: { authorization: `Bearer ${credential}` } }), opts,
            { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, proxy);
          if (!response?.ok) throw new Error(`numbers request failed: ${response?.status}`);
          return response.json();
        } };
        const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
        await act(async () => { page.render(createElement(DaemonContext.Provider, { value }, createElement(AppPage))); });
        const tab = [...dom.window.document.querySelectorAll('button')].find(button => button.textContent === 'Metrics');
        check(!!tab, 'the Metrics tab', !!tab);
        if (tab) await act(async () => { tab.click(); });
        const tables = [...dom.window.document.querySelectorAll('table')];
        const slow = tables.find(table => table.querySelector('caption')?.textContent === 'Slowest paths');
        const rows = [...(slow?.querySelectorAll('tbody tr') ?? [])].map(row => [...row.querySelectorAll('th,td')].map(cell => cell.textContent));
        check(rows.some(row => row[0] === '/' && row[1] === '90' && /\d+ ms/.test(row[2] ?? '')), 'the root path with 90 visits and a measured median in Slowest paths', rows);
        check(rows.some(row => row[0] === '/missing' && row[1] === '10' && /\d+ ms/.test(row[2] ?? '')), 'the missing path with 10 visits and a measured median in Slowest paths', rows);
        const daily = tables.find(table => table.querySelector('caption')?.textContent === 'Daily requests');
        check(!!daily, 'the existing daily numbers table', tables.map(table => table.querySelector('caption')?.textContent));
        const dailyRows = [...(daily?.querySelectorAll('tbody tr') ?? [])].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent));
        check(dailyRows.some(row => row.join('|') === '2026-01-01|50|5'), 'the first daily numbers row', dailyRows);
        check(dailyRows.some(row => row.join('|') === '2026-01-02|50|5'), 'the second daily numbers row', dailyRows);
      } finally {
        await act(async () => { page.unmount(); });
        dom.window.close();
        for (const key of Object.keys(globals)) {
          const descriptor = originals[key];
          if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
        }
      }
      const privateDir = join(root, 'hosted', 'notes', '.numbers');
      let kept = '';
      try { for (const name of readdirSync(privateDir)) kept += readFileSync(join(privateDir, name), 'utf8'); }
      catch { failures.push('expected kept numbers in the app private folder; observed no readable numbers folder'); }
      check(!addresses.some(address => kept.includes(address)), 'no visitor address in kept numbers', addresses.some(address => kept.includes(address)) ? 'address present' : 'none');
      check(!kept.includes(query), 'no query text in kept numbers', kept.includes(query) ? 'query present' : 'none');
      return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
    } finally { mounted.appHost.close(); rmSync(root, { recursive: true, force: true }); }
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-NUMBERS-VISITS-SPEED',
  title: 'Both app numbers paths work together',
  async run(ctx) {
    const first = await prScenarios[0]!.run(ctx);
    if (!first.ok) return first;
    return mainScenarios[0]!.run(ctx);
  },
}];
