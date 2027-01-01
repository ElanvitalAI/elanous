// An empty project is opened through the actual documents page; the daemon is a fake device.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROJECT-DOCUMENTS-CAN-BE-MADE-AND-FOUND-REST-E1',
  title: 'Create the first project document',
  async run(ctx) {
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'localStorage', 'location', 'IS_REACT_ACT_ENVIRONMENT'];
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
      await mkdir(folder, { recursive: true });
      const file = join(folder, 'first.md');
      let created = false;
      const requests: string[] = [];
      const client = { async fetchResponse(where: string, init?: RequestInit) {
        requests.push(`${init?.method ?? 'GET'} ${where}`);
        const url = new URL(where, 'http://localhost');
        if (url.searchParams.get('action') === 'new') {
          assert.equal(url.searchParams.get('project'), 'alpha');
          assert.deepEqual(JSON.parse(String(init?.body)), { kind: 'requirements', name: 'requirements', language: 'en' });
          await writeFile(file, '# First\n');
          created = true;
          return Response.json({ ok: true, path: 'first.md' });
        }
        if (url.searchParams.has('path')) return Response.json({ ok: true, path: 'first.md', kind: 'markdown', text: await readFile(file, 'utf8'), version: 'v1' });
        return Response.json({ ok: true, folder, files: created ? [{ path: 'first.md', kind: 'markdown', bytes: 8, changedAt: '', editable: true }] : [] });
      } };
      root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => { root!.render(createElement(DocTabs, { client })); });
      const summary = dom.window.document.querySelector('summary');
      assert.equal(summary?.textContent, 'New document', 'empty project offers New document');
      await act(async () => { summary!.click(); });
      assert.equal(summary!.parentElement!.open, true, 'new document form opens');
      const button = [...dom.window.document.querySelectorAll('button')].find((el: Element) => el.textContent === 'Create document') as HTMLButtonElement | undefined;
      assert.ok(button, 'create action is available');
      await act(async () => { button.click(); });
      assert.equal(await readFile(file, 'utf8'), '# First\n', 'first document is created');
      assert.equal(new URL(dom.window.location.href).searchParams.get('path'), 'first.md', 'created document is opened');
      assert.ok(dom.window.document.querySelector('[data-el="design.docs.file"][title="first.md"]'), 'created document appears in the list');
      assert.equal(requests.filter((r) => r.startsWith('POST ')).length, 1, 'one create request');
      await act(async () => { root!.unmount(); });
      root = createRoot(dom.window.document.getElementById('root'));
      const readonlyClient = { ...client, lookOnly: true };
      dom.window.history.replaceState(null, '', '/app/design/docs/?project=alpha');
      created = false;
      await act(async () => { root!.render(createElement(DocTabs, { client: readonlyClient })); });
      assert.equal(dom.window.document.querySelector('summary'), null, 'look-only project cannot create');
      assert.ok(dom.window.document.body.textContent.includes('There is no document in this project yet.'));
      await act(async () => { root!.unmount(); });
      root = createRoot(dom.window.document.getElementById('root'));
      const missing = { fetchResponse: async () => Response.json({ ok: true, folder: null, files: [] }) };
      await act(async () => { root!.render(createElement(DocTabs, { client: missing })); });
      assert.ok(dom.window.document.body.textContent.includes('No project folder is open here.'));
      assert.equal(dom.window.document.querySelector('summary'), null, 'no folder offers no creation');
      await act(async () => { root!.unmount(); });
      root = createRoot(dom.window.document.getElementById('root'));
      const failing = { fetchResponse: async () => new Response('unavailable', { status: 500 }) };
      await act(async () => { root!.render(createElement(DocTabs, { client: failing })); });
      assert.ok(dom.window.document.body.textContent.includes('The documents could not be read. Try again.'));
      assert.equal([...dom.window.document.querySelectorAll('summary')].some((el: Element) => el.textContent === 'New document'), false, 'read failure is not an empty project');
      ctx.recorder.event('first-document', { created: true, opened: true, listed: true });
      return { ok: true } as const;
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'first document can be created and opened');
    } finally {
      if (root) { const { act } = pwa('react'); await act(async () => { root!.unmount(); }); }
      dom.window.close();
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
