// The shipped tabs and route over a temporary project. Only the browser and the other program are played.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const PAGE = new URL('../../../../apps/pwa/src/components/design/docs/DocTabs.tsx', import.meta.url).href;
type ReactApi = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type RootApi = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };
type EditorApi = { findFromDOM(el: Element): { state: { doc: { length: number; toString(): string } }; dispatch(spec: unknown): void } | null };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-MARKDOWN-ONE-SURFACE',
  title: 'Conflicting markdown is saved as a separate copy',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.versions', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'), file = join(folder, 'docs', 'plan.md');
    mkdirSync(join(folder, 'docs'), { recursive: true });
    const initial = '\ufeff---\r\ntitle: Plan\n---\r\n# Plan\nFirst line\r\n\n| Item | Owner |\r\n| --- | --- |\n| Booking | Team |\r\n\n- [ ] Schedule\r\n\n```mermaid\r\nsequenceDiagram\n  Alice->>Bob: Hello\r\n```\n\tTail\r\n', outside = 'Outside line\n', mine = 'My unsaved line\n';
    writeFileSync(file, initial);
    let releaseFirstSave!: () => void;
    const firstSaveResponse = new Promise<void>((resolve) => { releaseFirstSave = resolve; });
    let holdFirstSave = true;
    const client = { fetchResponse: async (path: string, init?: RequestInit) => {
      const response = await handleDesignDocs(new Request(`http://pc${path}`, init), {
        resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null,
      });
      if (init?.method === 'PUT' && holdFirstSave) {
        holdFirstSave = false;
        // The disk write can finish before its response reaches the editor.
        await firstSaveResponse;
      }
      return response;
    } };
    const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
    const React = requirePwa('react') as ReactApi, { createRoot } = requirePwa('react-dom/client') as RootApi;
    const { EditorView } = requirePwa('@codemirror/view') as { EditorView: EditorApi };
    const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/docs/?path=docs%2Fplan.md', pretendToBeVisual: true });
    Object.defineProperty(window.navigator, 'language', { value: 'ko-KR', configurable: true });
    const quiet = class { observe() {} unobserve() {} disconnect() {} };
    const played: Record<string, unknown> = { window, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: quiet };
    for (const name of ['document', 'navigator', 'Window', 'HTMLElement', 'Element', 'Node', 'NodeFilter', 'Event', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'getSelection', 'localStorage', 'DOMParser', 'CSSStyleSheet', 'requestAnimationFrame', 'cancelAnimationFrame']) played[name] = (window as unknown as Record<string, unknown>)[name];
    Object.assign(window, { ResizeObserver: quiet });
    // jsdom has no SVG layout; Mermaid needs browser geometry to draw its diagram.
    Object.assign(window.SVGElement.prototype, { getBBox: () => ({ x: 0, y: 0, width: 200, height: 60 }), getComputedTextLength: () => 80 });
    const globals = globalThis as unknown as Record<string, unknown>;
    const before = new Map(Object.keys(played).map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)]));
    for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
    const host = window.document.getElementById('root')!;
    const root = createRoot(host);
    const { DocTabs } = await import(PAGE) as { DocTabs: unknown };
    const editor = () => { const content = host.querySelector('.cm-content'); return content ? EditorView.findFromDOM(content) : null; };
    const text = () => editor()?.state.doc.toString() ?? '';
    const until = async (name: string, ready: () => boolean) => {
      for (let turn = 0; turn < 350 && !ready(); turn++) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait-reason: file polling and the editor's asynchronous render
      check(name, ready(), true);
    };
    try {
      await React.act(async () => { root.render(React.createElement(DocTabs, { client })); });
      await until('the open markdown shows its original text', () => text().includes('First line'));
      await until('the table is rendered as a table', () => !!host.querySelector('.md-drawn table'));
      check('table headers and row are visible', [...host.querySelectorAll('.md-drawn table th, .md-drawn table td')].map((el) => el.textContent?.trim()), ['Item', 'Owner', 'Booking', 'Team']);
      check('the task list has an unchecked checkbox', (host.querySelector('.cm-content input[type=checkbox]') as HTMLInputElement | null)?.checked, false);
      await until('the sequence diagram is rendered', () => !!host.querySelector('[data-elanous-mermaid="ok"] svg'));
      check('the sequence diagram contains its message', host.querySelector('[data-elanous-mermaid="ok"] svg')?.textContent?.includes('Hello'), true);
      await React.act(async () => { const view = editor(); if (view) { const start = text().indexOf('First line'); view.dispatch({ changes: { from: start, to: start + 'First line'.length, insert: 'A sentence was edited.' }, userEvent: 'input.type' }); } });
      const firstSave = host.querySelector('[data-el="design.docs.save"]') as HTMLButtonElement | null;
      check('save is available after typing', !!firstSave, true);
      if (firstSave) await React.act(async () => { firstSave.click(); });
      await until('the typed sentence reaches the file', () => readFileSync(file, 'utf8').includes('A sentence was edited.'));
      check('every other byte is preserved', readFileSync(file, 'utf8'), '\ufeff---\r\ntitle: Plan\n---\r\n# Plan\nA sentence was edited.\r\n\n| Item | Owner |\r\n| --- | --- |\n| Booking | Team |\r\n\n- [ ] Schedule\r\n\n```mermaid\r\nsequenceDiagram\n  Alice->>Bob: Hello\r\n```\n\tTail\r\n');
      check('the first save is still waiting for its response', (host.querySelector('[data-el="design.docs.save"]') as HTMLButtonElement | null)?.disabled, true);
      releaseFirstSave();
      await until('the first save has finished', () => !host.querySelector('[data-el="design.docs.save"]'));
      await React.act(async () => { const view = editor(); if (view) view.dispatch({ changes: { from: view.state.doc.length, insert: mine }, userEvent: 'input.type' }); });
      await until('edited text appears', () => text().includes('My unsaved line'));
      writeFileSync(file, outside);
      const save = host.querySelector('[data-el="design.docs.save"]') as HTMLButtonElement | null;
      check('save is available', !!save, true);
      if (save) await React.act(async () => { save.click(); });
      await until('conflict appears', () => !!host.querySelector('[data-el="design.docs.keep-mine"]'));
      check('disk remains the other version', readFileSync(file, 'utf8'), 'Outside line\n');
      check('editor retains edits', text().endsWith('My unsaved line\n'), true);
      const copy = host.querySelector('[data-el="design.docs.keep-mine"]') as HTMLButtonElement | null;
      if (copy) await React.act(async () => { copy.click(); });
      const copyFile = join(folder, 'docs', 'plan (내 것).md');
      await until('copy is saved', () => { try { return readFileSync(copyFile, 'utf8').includes('My unsaved line'); } catch { return false; } });
      let savedCopy: string | null = null;
      try { savedCopy = readFileSync(copyFile, 'utf8'); } catch { /* Missing copy is a failed check, not an infrastructure error. */ }
      check('copy contains the exact edited text', savedCopy, '\ufeff---\r\ntitle: Plan\n---\r\n# Plan\nA sentence was edited.\r\n\n| Item | Owner |\r\n| --- | --- |\n| Booking | Team |\r\n\n- [ ] Schedule\r\n\n```mermaid\r\nsequenceDiagram\n  Alice->>Bob: Hello\r\n```\n\tTail\r\nMy unsaved line\r\n');
      check('saving the copy leaves disk unchanged', readFileSync(file, 'utf8'), 'Outside line\n');

    } finally {
      await React.act(async () => { root.unmount(); });
      for (const [name, was] of before) { if (was) Object.defineProperty(globals, name, was); else Reflect.deleteProperty(globals, name); }
      window.close();
    }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
