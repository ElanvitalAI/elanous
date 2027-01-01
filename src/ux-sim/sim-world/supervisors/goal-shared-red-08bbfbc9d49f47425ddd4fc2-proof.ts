// Exercise the actual document list and route in an isolated project.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-08BBFBC9D49F47425DDD4FC2-PROOF',
  title: 'Document list state menu',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'approved.md'), '---\nstatus: approved\n---\n# Approved\n');
    writeFileSync(join(folder, 'draft.md'), '# Draft\n');
    writeFileSync(join(folder, 'unrelated.md'), '# Unrelated\n');
    const client = { fetchResponse: (path: string, init?: RequestInit) => handleDesignDocs(new Request(`http://localhost${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }) }) };
    const { JSDOM } = pwa('jsdom');
    const { act, createElement } = pwa('react');
    const { createRoot } = pwa('react-dom/client');
    const { DocTabs } = pwa('../../apps/pwa/src/components/design/docs/DocTabs.tsx');
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/design/docs/', pretendToBeVisual: true });
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'localStorage', 'location', 'IS_REACT_ACT_ENVIRONMENT'];
    const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'window' ? dom.window : dom.window[key] });
    const root = createRoot(dom.window.document.getElementById('root'));
    const errors: string[] = [];
    const check = (name: string, got: unknown, expected: unknown) => {
      ctx.recorder.event('document-state', { name, got, expected });
      if (JSON.stringify(got) !== JSON.stringify(expected)) errors.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
    };
    const row = (path: string) => dom.window.document.querySelector(`[data-el="design.docs.file"][title="${path}"]`)?.closest('li');
    const words = (path: string) => [...(row(path)?.querySelectorAll('[data-el="design.docs.state"]') ?? [])].map((el: Element) => el.textContent);
    try {
      await act(async () => { root.render(createElement(DocTabs, { client })); });
      // source: src/ux-sim/sim-world/design/docs-state-of-each-document-c1.ts — wait for the async document list to render.
      for (let turn = 0; turn < 350 && !row('approved.md'); turn++) await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
      check('approved one word', words('approved.md'), ['Document approved']);
      check('closed draft no state', words('draft.md'), []);
      const open = row('draft.md')?.querySelector('button') as HTMLButtonElement | undefined;
      if (open) await act(async () => { open.click(); });
      check('open draft one word', words('draft.md'), ['Document draft']);
      const select = row('approved.md')?.querySelector('select') as HTMLSelectElement | undefined;
      check('word is menu', !!select && select.parentElement?.querySelector('[data-el="design.docs.state"]')?.textContent, 'Document approved');
      if (select) await act(async () => { select.value = 'review'; select.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
      // source: src/ux-sim/sim-world/design/docs-state-of-each-document-c1.ts — wait for the state write to finish.
      for (let turn = 0; turn < 350 && !readFileSync(join(folder, 'approved.md'), 'utf8').includes('status: review'); turn++) await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
      check('menu updates document', readFileSync(join(folder, 'approved.md'), 'utf8'), '---\nstatus: review\n---\n# Approved\n');
      check('unrelated file unchanged', readFileSync(join(folder, 'unrelated.md'), 'utf8'), '# Unrelated\n');
      check('draft file unchanged', readFileSync(join(folder, 'draft.md'), 'utf8'), '# Draft\n');
    } finally {
      await act(async () => { root.unmount(); });
      for (const [key, value] of saved) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
      dom.window.close();
    }
    return errors.length ? simWorldFailure(errors.join('\n'), errors[0]) : { ok: true };
  },
}];
