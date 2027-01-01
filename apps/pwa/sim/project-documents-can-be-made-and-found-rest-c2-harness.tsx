// The SimKit scene drives the shipped document screen against a real project folder.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { parseHTML } from 'linkedom';
import { handleDesignDocs } from '../../../src/nexus/api/design-docs';
import { DocTabs } from '../src/components/design/docs/DocTabs';

export async function exerciseProjectDocs(folder: string, beforeRequest?: (where: string, init?: RequestInit) => Promise<void>): Promise<{ created: string | null; found: string | null; listed: boolean; table: string; receiver: string | null }> {
  await mkdir(join(folder, 'docs'), { recursive: true });
  await writeFile(join(folder, 'docs', 'notes.puml'), 'A unique canary sentence.');
  await writeFile(join(folder, 'docs', 'table.md'), '| Name | 값 |\n| --- | --- |\n| long | x |');
  const names = ['window', 'document', 'navigator', 'Window', 'HTMLElement', 'Node', 'Event', 'MutationObserver', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  // CodeMirror measures on animation frames; linkedom does not provide a frame clock or focus query.
  Object.defineProperty(window.document, 'hasFocus', { value: () => false, configurable: true });
  Object.defineProperty(window.document, 'getSelection', { value: () => ({ anchorNode: null, focusNode: null, rangeCount: 0, removeAllRanges() {}, addRange() {} }), configurable: true });
  Object.defineProperty(window, 'getComputedStyle', { value: () => ({ getPropertyValue: () => '' }), configurable: true });
  Object.defineProperty(window.Element.prototype, 'getClientRects', { value: () => [], configurable: true });
  Object.defineProperty(window, 'requestAnimationFrame', { value: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0), configurable: true });
  Object.defineProperty(window, 'cancelAnimationFrame', { value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id), configurable: true });
  let address = 'http://here.test/app/design/docs/';
  Object.defineProperty(window, 'location', { value: { get href() { return address; }, get search() { return new URL(address).search; } }, configurable: true });
  Object.defineProperty(window, 'history', { value: { state: null, replaceState: (_: unknown, __: string, to: URL | string) => { address = String(to); } }, configurable: true });
  set('window', window); set('document', window.document); set('navigator', window.navigator); set('Window', window.constructor);
  set('HTMLElement', window.HTMLElement); set('Node', window.Node); set('Event', window.Event); set('MutationObserver', window.MutationObserver);
  const storage = new Map<string, string>();
  storage.set('design.export.receiver:docs%2Fnotes.puml', 'pdf');
  storage.set('design.export.receiver:docs%2Ftable.md', 'pdf');
  set('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } });
  set('IS_REACT_ACT_ENVIRONMENT', true);
  const host = window.document.getElementById('root') as unknown as HTMLElement;
  const root = createRoot(host);
  let searchRequest: Promise<Response> | undefined;
  const pending = new Set<Promise<Response>>();
  const requestErrors: unknown[] = [];
  const client = { fetchResponse: (where: string, init?: RequestInit) => {
    const url = new URL(where, 'http://here.test');
    const request = (async () => {
      if (beforeRequest) await beforeRequest(where, init);
      return handleDesignDocs(new Request(url, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'config' }) });
    })();
    pending.add(request);
    void request.then(() => pending.delete(request), (error: unknown) => { pending.delete(request); requestErrors.push(error); });
    if (url.searchParams.get('action') === 'search') searchRequest = request;
    return request;
  } };
  // Source: apps/pwa/src/components/design/docs/DocTabs.test.tsx — flush React after real filesystem requests settle between actions.
  const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.allSettled([...pending]); await new Promise((done) => setTimeout(done, 5)); }); };
  const all = (selector: string): Element[] => [...host.querySelectorAll(selector)];
  const props = (element: Element) => (element as unknown as Record<string, Record<string, (event: unknown) => void>>)[Object.keys(element).find((key) => key.startsWith('__reactProps'))!]!;
  try {
    await act(async () => { root.render(<DocTabs client={client} />); }); await settle();
    const name = all('input').find((element) => element.getAttribute('placeholder') === 'requirements');
    if (!name) throw new Error('New document name input is missing');
    await act(async () => { props(name).onChange!({ target: { value: 'scene-new' } }); });
    const create = all('button').find((element) => element.textContent === 'Create document');
    if (!create) throw new Error('Create document button is missing');
    await act(async () => { props(create).onClick!({}); }); await settle();
    const created = new URL(address).searchParams.get('path');
    const listed = all('[data-el="design.docs.file"]').some((element) => element.getAttribute('title') === 'docs/scene-new.md');
    const search = all('input').find((element) => element.getAttribute('aria-label') === 'Search all documents');
    if (!search) throw new Error('Search all documents input is missing');
    await act(async () => { props(search).onChange!({ target: { value: 'canary' } }); });
    if (!searchRequest) throw new Error('Search request was not made');
    // The real filesystem search must finish before React can render its result.
    await act(async () => { await searchRequest; }); await settle();
    const result = all('button').find((element) => element.textContent?.includes('docs/notes.puml:1'));
    if (!result) throw new Error('Search result is missing');
    await act(async () => { props(result).onClick!({}); }); await settle();
    const found = new URL(address).searchParams.get('path');
    const tableFile = all('[data-el="design.docs.file"]').find((element) => element.getAttribute('title') === 'docs/table.md');
    if (!tableFile) throw new Error('Table document is missing');
    await act(async () => { props(tableFile).onClick!({}); }); await settle();
    const receiver = all('[data-el="design.docs.markdown"]').map((element) => element.getAttribute('data-export-receiver') ?? '').join('|') || null;
    const align = all('button').find((element) => element.textContent === 'Align table');
    if (!align) throw new Error('Align table button is missing');
    await act(async () => { props(align).onClick!({}); }); await settle();
    const editor = all('.cm-editor').map((element) => EditorView.findFromDOM(element as HTMLElement)).find((view) => view?.state.doc.toString().includes('| Name |'));
    if (!editor) throw new Error('Table editor is missing');
    if (requestErrors.length) throw requestErrors[0];
    return { created, found, listed, table: editor.state.doc.toString(), receiver };
  } finally {
    // wait-reason: CodeMirror schedules a final measurement after the last editor action; drain it before restoring globals.
    await settle();
    await act(async () => { root.unmount(); });
    // wait-reason: React may flush the unmount through a scheduled callback; keep the DOM globals until it is done.
    await settle();
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete (globalThis as Record<string, unknown>)[name];
    }
  }
}
