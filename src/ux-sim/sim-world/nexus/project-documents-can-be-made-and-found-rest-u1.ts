import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { loadProjectDocs, projectDocsHref } from '../../../../apps/pwa/src/lib/design/project-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROJECT-DOCUMENTS-CAN-BE-MADE-AND-FOUND-REST-U1',
  title: 'Open a made project’s documents',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'made-project');
    mkdirSync(join(folder, 'docs'), { recursive: true });
    writeFileSync(join(folder, 'docs', '00-overview.md'), '# Observatory\nA telescope for everyone.\n');
    writeFileSync(join(folder, 'docs', 'plan.md'), '# Night plan\nCount the stars.\n');
    const fetchResponse = async (path: string, init?: RequestInit): Promise<Response> => {
      if (path === '/v1/projects') return Response.json({ projects: [{ id: 'observatory', name: 'Observatory', primaryFolder: folder }] });
      return handleDesignDocs(new Request(`http://localhost${path}`, init), { projectFolder: (id) => id === 'observatory' ? folder : null });
    };
    const names = ['window', 'document', 'navigator', 'location', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'];
    const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    let dom: any;
    let root: any;
    let act: any;
    try {
      const rows = await loadProjectDocs({ fetchResponse } as never);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.name, 'Observatory');
      assert.equal(rows[0]?.count, 2);
      assert.equal(rows[0]?.first, 'docs/00-overview.md');
      assert.deepEqual(rows[0]?.preview, ['Observatory', 'A telescope for everyone.']);
      const href = projectDocsHref(rows[0]!.id, rows[0]!.first);
      assert.equal(href, '/design/docs?project=observatory&path=docs%2F00-overview.md');
      const { JSDOM } = pwa('jsdom');
      dom = new JSDOM('<!doctype html><div id="root"></div>', { url: `http://localhost${href}`, pretendToBeVisual: true });
      for (const name of names.slice(0, -1)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: name === 'window' ? dom.window : dom.window[name] });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
      const react = pwa('react'); act = react.act;
      const { createRoot } = pwa('react-dom/client');
      const { DocTabs } = await import('../../../../apps/pwa/src/components/design/docs/DocTabs.js');
      root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => { root.render(react.createElement(DocTabs, { client: { fetchResponse } })); });
      // The asynchronous viewer import and real filesystem reads must finish before examining the page.
      // source: 내부 문서 `SIMKIT` (bounded test wait for synthetic device)
      for (let attempt = 0; attempt < 30 && !dom.window.document.body.textContent.includes('A telescope for everyone.'); attempt++) {
        await act(async () => { await Bun.sleep(20); });
      }
      assert.ok(dom.window.document.body.textContent.includes('A telescope for everyone.'), 'the selected overview is visible in the shipped page');
      const plan = dom.window.document.querySelector('[data-el="design.docs.file"][title="docs/plan.md"]');
      assert.ok(plan, 'the second document is selectable');
      await act(async () => { plan.click(); });
      // The selected viewer loads its real document asynchronously.
      // source: 내부 문서 `SIMKIT` (bounded test wait for synthetic device)
      for (let attempt = 0; attempt < 30 && !dom.window.document.body.textContent.includes('Count the stars.'); attempt++) {
        await act(async () => { await Bun.sleep(20); });
      }
      assert.ok(dom.window.document.body.textContent.includes('Count the stars.'), 'the selected plan is visible in the shipped page');
      assert.equal(dom.window.document.querySelector('[title="docs/plan.md"][aria-current="true"]')?.getAttribute('aria-current'), 'true');
      ctx.recorder.event('project-documents-opened', { project: 'observatory', documents: ['docs/00-overview.md', 'docs/plan.md'] });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      if (root && act) await act(async () => root.unmount());
      dom?.window.close();
      for (const name of names) { const descriptor = saved[name]; if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); }
    }
  },
}];
