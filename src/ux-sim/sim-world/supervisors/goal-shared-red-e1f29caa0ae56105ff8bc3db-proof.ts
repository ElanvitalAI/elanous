// GOAL-SHARED-RED-E1F29CAA0AE56105FF8BC3DB-PROOF — the real document screen and a fake project device.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-E1F29CAA0AE56105FF8BC3DB-PROOF',
  title: 'New document action creates and opens a document in the project list',
  async run(ctx) {
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'localStorage', 'location', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT'];
    const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    const { JSDOM } = pwa('jsdom');
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/design/docs/?project=alpha', pretendToBeVisual: true });
    let root: { render(node: unknown): void; unmount(): void } | undefined;
    try {
      for (const key of keys.slice(0, -1)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : dom.window[key] });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
      const { act, createElement } = pwa('react');
      const { createRoot } = pwa('react-dom/client');
      const { DocTabs } = pwa('../../apps/pwa/src/components/design/docs/DocTabs.tsx');
      const folder = join(ctx.universeRoot, 'alpha');
      await mkdir(join(folder, 'docs'), { recursive: true });
      const unchanged = join(folder, 'docs', 'keep.md');
      const created = join(folder, 'docs', 'new.md');
      await writeFile(unchanged, '# Keep this document\n');
      let made = false;
      let createdSignal!: () => void;
      const creationFinished = new Promise<void>((resolve) => { createdSignal = resolve; });
      const requests: Array<{ method: string; url: string; body?: string }> = [];
      const client = { async fetchResponse(where: string, init?: RequestInit) {
        const method = init?.method ?? 'GET';
        requests.push({ method, url: where, ...(init?.body === undefined ? {} : { body: String(init.body) }) });
        const url = new URL(where, 'http://localhost');
        if (url.searchParams.get('action') === 'new') {
          assert.equal(url.searchParams.get('project'), 'alpha', 'the action uses the current project');
          await writeFile(created, '# New document\n');
          made = true;
          createdSignal();
          return Response.json({ ok: true, path: 'docs/new.md' });
        }
        if (url.searchParams.has('path')) {
          const path = url.searchParams.get('path');
          const file = path === 'docs/new.md' ? created : unchanged;
          return Response.json({ ok: true, path, kind: 'markdown', text: await readFile(file, 'utf8'), version: 'v1' });
        }
        return Response.json({ ok: true, folder, files: [
          { path: 'docs/keep.md', kind: 'markdown', bytes: 20, changedAt: '', editable: true },
          ...(made ? [{ path: 'docs/new.md', kind: 'markdown', bytes: 15, changedAt: '', editable: true }] : []),
        ] });
      } };
      root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => { root!.render(createElement(DocTabs, { client })); });
      const button = [...dom.window.document.querySelectorAll('button')].find((el: Element) => el.textContent === 'Create document') as HTMLButtonElement | undefined;
      assert.ok(button, 'the project list offers the new document action');
      await act(async () => { button.click(); });
      await act(async () => { await creationFinished; }); // wait for the list refresh after the create response

      // C1: the action creates the document, adds it to the list, and opens it.
      assert.equal(await readFile(created, 'utf8'), '# New document\n', 'the new document was created in the current project');
      assert.equal(new URL(dom.window.location.href).searchParams.get('path'), 'docs/new.md', 'the created document is opened');
      assert.ok(dom.window.document.querySelector('[data-el="design.docs.file"][title="docs/new.md"]'), 'the created document is in the project list');

      // E1: the unrelated document remains present and unchanged after the action.
      assert.equal(await readFile(unchanged, 'utf8'), '# Keep this document\n', 'the unrelated document was not changed');
      assert.ok(dom.window.document.querySelector('[data-el="design.docs.file"][title="docs/keep.md"]'), 'the unrelated document remains in the project list');

      // U1: the real action was checked through its project-scoped create request.
      const create = requests.find((request) => request.method === 'POST' && new URL(request.url, 'http://localhost').searchParams.get('action') === 'new');
      assert.deepEqual(JSON.parse(create?.body ?? 'null'), { kind: 'requirements', name: 'requirements', language: 'en' }, 'the checked action sent the expected create request');
      assert.equal(requests.filter((request) => request.method === 'POST').length, 1, 'the action made one create request');
      ctx.recorder.event('new-document-action', { created: true, opened: true, listed: true, unrelatedPreserved: true, project: 'alpha' });
      return { ok: true } as const;
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'new document action creates and opens a document in the project list');
    } finally {
      if (root) { const { act } = pwa('react'); await act(async () => { root!.unmount(); }); }
      dom.window.close();
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
