// Drive the shipped document screen and route over a project inside the simulation universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as shared } from './docs-state-of-each-document.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const page = new URL('../../../../apps/pwa/src/components/design/docs/DocTabs.tsx', import.meta.url).href;
type ReactApi = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type RootApi = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };
type EditorApi = { findFromDOM(el: Element): { state: { doc: { length: number; toString(): string } }; dispatch(spec: unknown): void } | null };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-STATE-OF-EACH-DOCUMENT-C1',
  title: 'The document screen shows approval and reports its return to review',
  async run(ctx) {
    const base = await shared[0]!.run(ctx);
    if (!base.ok) return base;
    const folder = join(ctx.universeRoot, 'ui-project'), file = join(folder, 'plan.md');
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, '# Plan\n');
    const client = { fetchResponse: (path: string, init?: RequestInit) => handleDesignDocs(new Request(`http://pc${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }) }) };
    const { JSDOM } = pwa('jsdom') as typeof import('jsdom');
    const React = pwa('react') as ReactApi, { createRoot } = pwa('react-dom/client') as RootApi;
    const { EditorView } = pwa('@codemirror/view') as { EditorView: EditorApi };
    const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/docs/?path=plan.md', pretendToBeVisual: true });
    Object.defineProperty(window.navigator, 'language', { value: 'en-US', configurable: true });
    const quiet = class { observe() {} unobserve() {} disconnect() {} };
    const played: Record<string, unknown> = { window, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: quiet };
    for (const name of ['document', 'navigator', 'Window', 'HTMLElement', 'Element', 'Node', 'NodeFilter', 'Event', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'getSelection', 'localStorage', 'DOMParser', 'CSSStyleSheet', 'requestAnimationFrame', 'cancelAnimationFrame']) played[name] = (window as unknown as Record<string, unknown>)[name];
    Object.assign(window, { ResizeObserver: quiet });
    const globals = globalThis as unknown as Record<string, unknown>;
    const before = new Map(Object.keys(played).map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)]));
    for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
    const host = window.document.getElementById('root')!, root = createRoot(host);
    const { DocTabs } = await import(page) as { DocTabs: unknown };
    const editor = () => { const content = host.querySelector('.cm-content'); return content ? EditorView.findFromDOM(content) : null; };
    const failures: string[] = [];
    const check = (name: string, value: unknown, expected: unknown) => {
      ctx.recorder.event('document-screen', { name, value, expected });
      if (value !== expected) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`);
    };
    const until = async (name: string, ready: () => boolean) => {
      // source: src/ux-sim/sim-world/design/docs-markdown-one-surface.ts — wait for async reads and React rendering.
      for (let turn = 0; turn < 350 && !ready(); turn++) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); });
      check(name, ready(), true);
    };
    try {
      await React.act(async () => { root.render(React.createElement(DocTabs, { client })); });
      await until('draft and editor visible', () => !!editor() && !!host.querySelector('select[aria-label^="Change document state"]'));
      const select = host.querySelector('select[aria-label^="Change document state"]') as HTMLSelectElement | null;
      if (select) await React.act(async () => { select.value = 'approved'; select.dispatchEvent(new window.Event('change', { bubbles: true })); });
      await until('approved chip visible', () => host.querySelector('[data-el="design.docs.state"]')?.textContent === 'Document approved');
      check('approved file bytes', readFileSync(file, 'utf8'), '---\nstatus: approved\n---\n# Plan\n');
      await until('editor reflects approval', () => editor()?.state.doc.toString().includes('status: approved') === true);
      await React.act(async () => { const view = editor(); if (view) view.dispatch({ changes: { from: view.state.doc.length, insert: 'Changed\n' }, userEvent: 'input.type' }); });
      const save = host.querySelector('[data-el="design.docs.save"]') as HTMLButtonElement | null;
      check('save offered', !!save, true);
      if (save) await React.act(async () => { save.click(); });
      await until('review notification appears', () => host.textContent?.includes('This document was moved to review because it changed.') === true);
      await until('review chip visible', () => host.querySelector('[data-el="design.docs.state"]')?.textContent === 'Document in review');
      check('review file bytes', readFileSync(file, 'utf8'), '---\nstatus: review\n---\n# Plan\nChanged\n');
      const alert = [...host.querySelectorAll('[role="alert"]')].find((el) => el.textContent?.includes('This document was moved to review because it changed.'));
      check('one notification', host.querySelectorAll('[role="alert"]').length, 1);
      const close = alert?.querySelector('button') as HTMLButtonElement | null;
      if (close) await React.act(async () => { close.click(); });
      await until('editor reflects review', () => editor()?.state.doc.toString().includes('status: review') === true);
      await React.act(async () => { const view = editor(); if (view) view.dispatch({ changes: { from: view.state.doc.length, insert: 'Again\n' }, userEvent: 'input.type' }); });
      const saveAgain = host.querySelector('[data-el="design.docs.save"]') as HTMLButtonElement | null;
      if (saveAgain) await React.act(async () => { saveAgain.click(); });
      await until('second edit saved', () => readFileSync(file, 'utf8').endsWith('Changed\nAgain\n'));
      await until('second save finished', () => !host.querySelector('[data-el="design.docs.save"]'));
      check('no repeated notification', host.textContent?.includes('This document was moved to review because it changed.'), false);
    } finally {
      await React.act(async () => { root.unmount(); });
      for (const [name, was] of before) { if (was) Object.defineProperty(globals, name, was); else Reflect.deleteProperty(globals, name); }
      window.close();
    }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
