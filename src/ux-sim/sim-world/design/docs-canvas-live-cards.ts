// The shipped tabs and map over a temporary project; only browser geometry and the outside filesystem are played.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart } from './docs-screen.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type ReactApi = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type RootApi = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-CANVAS-LIVE-CARDS',
  title: 'The map renders the requirements and follows a changing sequence',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    const requirements = '# Requirements\n\nOpening **important** lines.\n\n![outside](https://outside.invalid/tracker.png)\n';
    const sequence = 'sequenceDiagram\n  Alice->>Bob: First message\n';
    const map = JSON.stringify({ nodes: [
      { id: 'req', type: 'file', file: 'docs/requirements.md', x: 0, y: 0, width: 300, height: 200 },
      { id: 'seq', type: 'file', file: 'docs/sequence.mmd', x: 320, y: 0, width: 300, height: 200 },
    ], edges: [] });
    const files: Record<string, string> = { 'docs/requirements.md': requirements, 'docs/sequence.mmd': sequence, 'docs/map.canvas': map };
    for (let i = 0; i < 9; i += 1) files[`docs/extra-${i}.md`] = `# Extra ${i}\n`;
    const client = madeUp(folder, files), requests: string[] = [];
    const seen = { fetchResponse: (path: string, init?: RequestInit) => { requests.push(path); return client.fetchResponse(path, init); } };
    const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
    const React = requirePwa('react') as ReactApi, { createRoot } = requirePwa('react-dom/client') as RootApi;
    const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/docs/?path=docs%2Fmap.canvas', pretendToBeVisual: true });
    const quiet = class { observe() {} unobserve() {} disconnect() {} };
    const outside: string[] = [];
    const played: Record<string, unknown> = { window, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: quiet,
      fetch: async (input: unknown) => { outside.push(String(input)); throw new Error('Unexpected outside request'); } };
    for (const name of ['document', 'navigator', 'Window', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'NodeFilter', 'Event', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'getSelection', 'localStorage', 'DOMParser', 'CSSStyleSheet', 'requestAnimationFrame', 'cancelAnimationFrame']) played[name] = (window as unknown as Record<string, unknown>)[name];
    Object.assign(window, { ResizeObserver: quiet });
    // jsdom has no SVG layout; Mermaid needs browser geometry (docs-markdown-one-surface.ts).
    Object.assign(window.SVGElement.prototype, { getBBox: () => ({ x: 0, y: 0, width: 200, height: 60 }), getComputedTextLength: () => 80 });
    Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 });
    Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
    const globals = globalThis as unknown as Record<string, unknown>;
    const before = new Map(Object.keys(played).map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)]));
    for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
    const host = window.document.getElementById('root')!, root = createRoot(host);
    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const until = async (name: string, ready: () => boolean) => {
      // source: src/ux-sim/sim-world/design/docs-markdown-one-surface.ts
      for (let turn = 0; turn < 350 && !ready(); turn++) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait-reason: document polling and Mermaid rendering
      check(name, ready(), true);
    };
    const picture = () => {
      const src = host.querySelector('[data-node="seq"] img')?.getAttribute('src') ?? '';
      return src.startsWith('data:image/svg+xml;charset=utf-8,') ? decodeURIComponent(src.slice('data:image/svg+xml;charset=utf-8,'.length)) : '';
    };
    try {
      await React.act(async () => { root.render(React.createElement(DocTabs, { client: seen })); });
      await until('requirements show opening lines', () => (host.querySelector('[data-node="req"]')?.textContent ?? '').includes('Opening important lines.'));
      check('Markdown emphasis is rendered', [...host.querySelectorAll('[data-node="req"] strong')].map((el) => el.textContent), ['important']);
      await until('sequence card shows first diagram', () => picture().includes('First message'));
      check('sequence preview is a rendered SVG', picture().includes('<svg'), true);
      check('external picture is not loaded', [host.querySelectorAll('[data-node="req"] img').length, requests.some((path) => path.includes('outside.invalid'))], [0, false]);
      check('viewing leaves both documents unchanged', [readFileSync(join(folder, 'docs/requirements.md'), 'utf8'), readFileSync(join(folder, 'docs/sequence.mmd'), 'utf8')], ['# Requirements\n\nOpening **important** lines.\n\n![outside](https://outside.invalid/tracker.png)\n', 'sequenceDiagram\n  Alice->>Bob: First message\n']);
      client.put('docs/sequence.mmd', 'sequenceDiagram\n  Alice->>Bob: Changed message\n');
      await until('edited sequence updates its picture', () => picture().includes('Changed message'));
      check('old message is gone from new picture', picture().includes('First message'), false);
      const unsafe = '%%{init: {"securityLevel":"loose"}}%%\nsequenceDiagram\n  Alice->>Bob: <img src="https://outside.invalid/tracker">\n';
      client.put('docs/sequence.mmd', unsafe);
      await until('unsafe source is not rendered as a picture', () => !!host.querySelector('[data-node="seq"]')?.textContent?.includes('outside.invalid'));
      check('unsafe source makes no outside request', [picture(), outside], ['', []]);
      check('preview never rewrites unsafe source', readFileSync(join(folder, 'docs/sequence.mmd'), 'utf8'), '%%{init: {"securityLevel":"loose"}}%%\nsequenceDiagram\n  Alice->>Bob: <img src="https://outside.invalid/tracker">\n');
    } finally {
      await React.act(async () => { root.unmount(); });
      for (const [name, was] of before) { if (was) Object.defineProperty(globals, name, was); else Reflect.deleteProperty(globals, name); }
      window.close();
    }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
