// Done when: Home (reachable; the window itself opens on Overview — DESKTOP-OVERVIEW-GRID) summary says one thing is moving and one needs a decision.
// Done when: Home has one composer and identifies the destination of its input.
// Done when: Needs you shows the closed-choice card, not the permission prompt, and Working now shows the active Elan.
// Done when: Noticed states its source is not available yet and the health strip shows Elanous and subscription health.
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFile, readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { desktopDefaultRoute } from '../../../../apps/desktop/src/menu-routes.js';
import { handleDesktopHome } from '../../../nexus/api/desktop-home-route.js';
import type { SimWorldScenario } from '../types.js';

// The PWA's React, loaded from apps/pwa (the root project carries no React types — only the calls used here are typed).
type ReactLike = { createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown; act: (fn: () => Promise<void>) => Promise<void> };
type ReactDomClientLike = { createRoot: (el: Element) => { render: (node: unknown) => void; unmount: () => void } };
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-HOME-FIRST-SCREEN',
  title: 'Desktop Home presents the first-screen summary, input, sections, and health',
  async run(ctx) {
    // A file-backed fake decisions device is scoped to this universe; the actual HTTP handler folds it.
    const fixture = join(ctx.universeRoot, 'decisions.json');
    await writeFile(fixture, JSON.stringify([
      { id: 'storage', title: 'Choose storage', options: [{ id: 'a', label: 'SQLite' }, { id: 'b', label: 'Postgres' }] },
      { id: 'approval', title: 'Continue?', options: [{ id: 'yes', label: 'Approve' }, { id: 'no', label: 'Decline' }] },
    ]));
    const response = await handleDesktopHome(new Request('http://device/v1/desktop/home'), {
      authorize: () => true,
      listOpenDecisions: async () => JSON.parse(await readFile(fixture, 'utf8')),
      workerSnapshot: () => ({ revision: 1, at: '2026-12-03T14:00:00.000Z', maxFreshnessMs: 1000, workers: [], hosts: [] }),
      listElans: () => [{ id: 'elan-1', template: 'site', state: 'active', goal: 'Keep the site green', lastTickAt: '2026-12-03T13:59:00.000Z', steps: 1 }],
      now: () => new Date('2026-12-03T14:00:00.000Z'),
    });
    const body = await response.json();
    const { createElement, act } = requirePwa('react') as ReactLike;
    const { createRoot } = requirePwa('react-dom/client') as ReactDomClientLike;
    // These are TSX modules compiled by Bun; the root TypeScript project has no JSX setting.
    const homeModule = '../../../../apps/pwa/src/components/home/DesktopHome.tsx';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const { DesktopHome } = await import(homeModule);
    const { DaemonContext } = await import(providerModule);
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://device/app/home/' });
    dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const oldWindow = globalThis.window;
    const oldDocument = globalThis.document;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
    const paths: string[] = [];
    const client = { fetchJson: async (path: string) => {
      paths.push(path);
      if (path === '/v1/desktop/home') return body;
      if (path === '/v1/usage') return { ok: true, rows: [{ provider: 'codex', account: '', subscription: { status: 'available', remainingPercent: 80 } }] };
      if (path === '/v1/projects') return { projects: [] };
      if (path === '/v1/sessions/store') return { sessions: [] };
      throw new Error(`unexpected fake request ${path}`);
    } };
    const root = createRoot(dom.window.document.getElementById('root')!);
    try {
      await act(async () => {
        root.render(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} } as never }, createElement(DesktopHome)));
      });
      const doc = dom.window.document;
      const text = (selector: string) => doc.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [
        { name: 'Home opens with the activity and decision summary (the window opens on Overview; Home stays reachable)', ok: desktopDefaultRoute() === '/app/overview' && text('[data-elanous-home-summary]') === '1 thing is moving. 1 needs a decision from you. Nothing is broken.', observed: { route: desktopDefaultRoute(), summary: text('[data-elanous-home-summary]') } },
        { name: 'one composer identifies its destination', ok: doc.querySelectorAll('textarea[aria-label="Ask, build, or run anything"]').length === 1 && text('[data-elanous-home-route]').includes('Chat'), observed: { composers: doc.querySelectorAll('textarea').length, route: text('[data-elanous-home-route]') } },
        { name: 'closed choice and active Elan appear in their sections', ok: doc.querySelectorAll('[data-elanous-home-card]').length === 1 && text('[data-elanous-home-needs]').includes('Choose storage') && !text('[data-elanous-home-needs]').includes('Continue?') && text('[data-elanous-home-working]').includes('Keep the site green'), observed: { needs: text('[data-elanous-home-needs]'), working: text('[data-elanous-home-working]') } },
        { name: 'Noticed is honest and the health strip shows daemon and subscription', ok: text('[data-elanous-home-noticed]').includes('suggestions across your projects are coming in a later version') && text('[data-elanous-home-health]').includes('Elanous is running') && text('[data-elanous-home-health]').includes('Codex 80% left'), observed: { noticed: text('[data-elanous-home-noticed]'), health: text('[data-elanous-home-health]') } },
      ];
      ctx.recorder.event('desktop.home.requests', { paths, status: response.status });
      for (const check of checks) ctx.recorder.event('desktop.home.check', check);
      const failed = checks.find((check) => !check.ok);
      if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
      return { ok: true };
    } finally {
      await act(async () => root.unmount());
      Object.assign(globalThis, { window: oldWindow, document: oldDocument, IS_REACT_ACT_ENVIRONMENT: false });
      dom.window.close();
    }
  },
}];
