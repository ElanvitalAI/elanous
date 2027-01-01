// The shipped tabs and route over a temporary project. Only the browser and the other program are played.
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  id: 'DOCS-CHANGED-OUTSIDE',
  title: 'Open documents follow other programs without losing unsaved text',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.versions', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'), file = join(folder, 'docs', 'plan.md');
    mkdirSync(join(folder, 'docs'), { recursive: true });
    const initial = '# Plan\nFirst line\n', outside = 'Outside line\n', mine = 'My unsaved line\n';
    writeFileSync(file, initial);
    const client = { fetchResponse: (path: string, init?: RequestInit) => handleDesignDocs(new Request(`http://pc${path}`, init), {
      resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null,
    }) };
    const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
    const React = requirePwa('react') as ReactApi, { createRoot } = requirePwa('react-dom/client') as RootApi;
    const { EditorView } = requirePwa('@codemirror/view') as { EditorView: EditorApi };
    const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/docs/?path=docs%2Fplan.md', pretendToBeVisual: true });
    Object.defineProperty(window.navigator, 'language', { value: 'ko-KR', configurable: true });
    const quiet = class { observe() {} unobserve() {} disconnect() {} };
    const played: Record<string, unknown> = { window, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: quiet };
    for (const name of ['document', 'navigator', 'Window', 'HTMLElement', 'Element', 'Node', 'NodeFilter', 'Event', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'getSelection', 'localStorage', 'DOMParser', 'requestAnimationFrame', 'cancelAnimationFrame']) played[name] = (window as unknown as Record<string, unknown>)[name];
    Object.assign(window, { ResizeObserver: quiet });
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
      appendFileSync(file, outside);
      await until('the external line appears without a press', () => text().includes('Outside line'));
      check('the reload is announced in Korean', host.textContent?.includes('바뀐 내용을 불러왔어요'), true);
      await React.act(async () => { const view = editor(); if (view) view.dispatch({ changes: { from: view.state.doc.length, insert: mine }, userEvent: 'input.type' }); });
      await until('the tab marks its own text unsaved', () => host.textContent?.includes('저장') === true && text().includes('My unsaved line'));
      appendFileSync(file, 'Another outside line\n');
      await until('the concurrent change is announced', () => !!host.querySelector('[data-el="design.docs.version-other"]'));
      check('the editor keeps its own text and does not load the second outside line', [text().includes('My unsaved line'), text().includes('Another outside line')], [true, false]);
      rmSync(file);
      await until('the missing file is announced without closing the tab', () => host.textContent?.includes('파일이 없어졌어요') === true);
      check('the tab and unsaved text remain', [host.querySelectorAll('[role="tab"]').length, text().includes('My unsaved line')], [1, true]);
      const save = host.querySelector('[data-el="design.docs.version-keep"]') as HTMLButtonElement | null;
      check('save the text again is offered', !!save, true);
      if (save) await React.act(async () => { save.click(); });
      await until('the missing file is saved again', () => { try { return readFileSync(file, 'utf8').includes(mine); } catch { return false; } });
      check('saving again does not invent the other program’s later line', readFileSync(file, 'utf8').includes('Another outside line'), false);
    } finally {
      await React.act(async () => { root.unmount(); });
      for (const [name, was] of before) { if (was) Object.defineProperty(globals, name, was); else Reflect.deleteProperty(globals, name); }
      window.close();
    }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
