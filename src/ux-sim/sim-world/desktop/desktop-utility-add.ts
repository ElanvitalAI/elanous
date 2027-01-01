// Done when: a manifest added to the utility registry appears in the rail list, the ⌘K palette and the Elanous menu with
//            no shell code change (the same pure readers the shell calls).
// Done when: a utility whose need is unmet shows its setup step on its page, not an error.
// Done when: Notes, once its vault folder is chosen, lists and searches the Markdown notes of a plain folder (no git)
//            through the real daemon handler.
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { JSDOM } from 'jsdom';
import { parseDesktopUtilities, shownUtilities, utilityCommandItems, utilityMenuRoutes } from '../../../maturity/desktop-utilities.js';
import { handleDesktopNotes } from '../../../nexus/api/desktop-notes-route.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const REGISTRY = new URL('../../../../graphs/policies/desktop-utilities.yaml', import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-UTILITY-ADD',
  title: 'A utility manifest added to the registry appears in menu and palette; an unmet need is a setup step',
  async run(ctx) {
    // The registry as shipped, plus one manifest appended as YAML text — exactly what a person or plugin would add.
    const shipped = readFileSync(REGISTRY, 'utf8');
    const added = `${shipped}\n  - id: clipper\n    title: Clipper\n    summary: Pages you clipped from the web.\n    icon: globe\n    entry: { view: notes }\n    needs:\n      - daemon\n      - { folder: clips, label: Clips folder, hint: Pick the folder your web clipper saves into. }\n    visible: true\n    requires: []\n`;
    const registry = parseDesktopUtilities(parse(added));
    const vault = join(ctx.universeRoot, 'plain-vault');
    mkdirSync(join(vault, 'Ideas'), { recursive: true });
    writeFileSync(join(vault, 'Ideas', 'Utilities menu.md'), '# Utilities\n\nAbsorb and Notes first\n');
    writeFileSync(join(vault, 'Groceries.md'), '# Groceries\n');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PWA's React lives in apps/pwa/node_modules (no root types)
    const { createElement, act } = requirePwa('react') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { createRoot } = requirePwa('react-dom/client') as any;
    const screenModule = '../../../../apps/pwa/src/components/utilities/UtilityScreen.tsx';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const { UtilityScreen } = await import(screenModule);
    const { DaemonContext } = await import(providerModule);
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://device/app/utility/?id=clipper' });
    dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const oldWindow = globalThis.window;
    const oldDocument = globalThis.document;
    const oldHtmlElement = globalThis.HTMLElement;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
    const paths: string[] = [];
    const client = { fetchJson: async (path: string, init?: RequestInit) => {
      paths.push(path);
      if (path === '/v1/health') return { ok: true };
      if (path.startsWith('/v1/desktop/notes')) {
        const res = await handleDesktopNotes(new Request(`http://device${path}`, init), { authorize: () => true });
        const body = await res.json();
        if (!res.ok) throw new Error(String((body as { error?: string }).error ?? res.status));
        return body;
      }
      throw new Error(`unexpected fake request ${path}`);
    } };
    const render = async (id: string, waitFor: string) => {
      const host = dom.window.document.getElementById('root')!;
      const root = createRoot(host);
      await act(async () => {
        root.render(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} } as never },
          createElement(UtilityScreen, { id, registry })));
      });
      for (let i = 0; i < 80 && !host.querySelector(waitFor); i += 1) await act(async () => { await new Promise<void>((r) => setTimeout(r, 25)); });
      return root;
    };
    const text = (selector: string) => dom.window.document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    try {
      const rail = shownUtilities(registry, { advanced: false }).map((u) => u.title);
      const palette = utilityCommandItems(registry, { advanced: false }).map((i) => `${i.label}→${i.href}`);
      // The Elanous → Utilities submenu = apps/desktop/src/menu-routes.ts desktopUtilityRoutes → this reader.
      const menu = utilityMenuRoutes(registry, { advanced: false }).map((r) => r.label);
      checks.push({ name: 'the added manifest is listed in rail, palette and application menu', ok: rail.includes('Clipper') && palette.includes('Clipper→/utility/?id=clipper') && menu.includes('Clipper'), observed: { rail, palette, menu } });

      let root = await render('clipper', '[data-elanous-utility-setup]');
      const setup = text('[data-elanous-utility-setup="clipper"]');
      checks.push({ name: 'an unmet folder need shows its setup step, not an error', ok: setup.includes('Choose your clips folder') && setup.includes('Pick the folder your web clipper saves into') && !/error|failed/i.test(text('main')), observed: { setup, page: text('main') } });
      await act(async () => root.unmount());

      dom.window.localStorage.setItem('elanous.utility.folder.vault', vault);
      root = await render('notes', '[data-elanous-note]');
      const listed = [...dom.window.document.querySelectorAll('[data-elanous-note]')].map((el) => el.getAttribute('data-elanous-note'));
      checks.push({ name: 'Notes lists the Markdown notes of a plain folder', ok: listed.length === 2 && listed.includes('Ideas/Utilities menu.md') && text('[data-elanous-notes-folder]') === vault, observed: { listed, folder: text('[data-elanous-notes-folder]') } });
      await act(async () => root.unmount());

      ctx.recorder.event('desktop.utility.requests', { paths });
      for (const check of checks) ctx.recorder.event('desktop.utility.check', check);
      const failed = checks.find((check) => !check.ok);
      if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
      return { ok: true };
    } finally {
      Object.assign(globalThis, { window: oldWindow, document: oldDocument, HTMLElement: oldHtmlElement, IS_REACT_ACT_ENVIRONMENT: false });
      dom.window.close();
    }
  },
}];
