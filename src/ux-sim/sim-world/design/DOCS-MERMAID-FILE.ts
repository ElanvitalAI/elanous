// A mermaid file in the tab of a project's documents: the shipped page component, its client and the real route over a real folder; mermaid itself draws.
// Only the wire between them and the sizes of letters (this world has no fonts) are played.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Loaded by address: the root type check does not know the packages of the page.
const VIEWER = new URL('../../../../apps/pwa/src/components/design/docs/MermaidDoc.tsx', import.meta.url).href;
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
// The root type check has no React types: only what this scene calls.
type PwaReact = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type PwaDomClient = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };

const SEQUENCE = 'sequenceDiagram\n    actor 사용자\n    participant 앱 as 엘라누스 앱\n    사용자->>앱: 문서를 연다\n    앱-->>사용자: 그림을 보여 준다\n';
const CLICK = '%% 누르면 밖으로\nflowchart TD\n    A[누르기] --> B["<img src=https://outside.example/b.png>사진"]\n    click A "https://outside.example/click" _blank\n    click B call run("no")\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-MERMAID-FILE',
  title: 'A mermaid file is a picture that follows its text, says the line of a fault, and opens nothing outside',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.mermaid', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(join(folder, 'docs'), { recursive: true });
    writeFileSync(join(folder, 'docs/순서.mmd'), SEQUENCE);
    writeFileSync(join(folder, 'docs/click.mermaid'), CLICK);
    const client = { fetchResponse: async (path: string, init?: RequestInit) =>
      handleDesignDocs(new Request(`http://pc${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null }) };

    const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
    const React = requirePwa('react') as PwaReact, { createRoot } = requirePwa('react-dom/client') as PwaDomClient;
    const asked: string[] = [];
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/docs/', pretendToBeVisual: true });
    const { window } = dom;
    const size = function (this: Element) { return { x: 0, y: 0, width: Math.max(8, (this.textContent ?? '').length * 9), height: 18, top: 0, left: 0, right: 0, bottom: 0 }; };
    Object.assign(window.SVGElement.prototype, { getBBox: size, getComputedTextLength(this: Element) { return (this.textContent ?? '').length * 9; } });
    window.open = (() => { asked.push('a window'); return null; }) as typeof window.open;
    const globals = globalThis as unknown as Record<string, unknown>;
    const played: Record<string, unknown> = { window, document: window.document, navigator: window.navigator, IS_REACT_ACT_ENVIRONMENT: true };
    for (const name of ['HTMLElement', 'SVGElement', 'Element', 'Node', 'Event', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'localStorage', 'DOMParser', 'XMLSerializer', 'NodeFilter', 'CSSStyleSheet']) played[name] = (window as unknown as Record<string, unknown>)[name];
    const before = new Map(Object.keys(played).map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)]));
    for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
    const host = window.document.getElementById('root')!, dirty: boolean[] = [];
    const { default: MermaidDoc } = await import(VIEWER) as { default: unknown };
    const root = createRoot(host);
    const show = (path: string) => React.act(async () => { root.render(React.createElement(MermaidDoc, { key: path, client, path, onDirty: (on: boolean) => { dirty.push(on); }, onOpen: () => {} })); });
    /** Until it is so, at most eight seconds. */
    const until = async (name: string, so: () => boolean): Promise<void> => {
      for (let i = 0; i < 400 && !so(); i += 1) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait-reason: the picture is made a moment after typing stops
      check(name, so(), true);
    };
    const picture = () => host.querySelector('[data-el="design.docs.picture"] svg');
    const arrows = () => host.querySelectorAll('[data-el="design.docs.picture"] :is(.messageLine0, .messageLine1)').length;
    const type = (text: string) => React.act(async () => {
      const area = host.querySelector('textarea')!;
      // The library reads what the browser can do when it is first loaded, which may be before this page: its own handler is called.
      const props = Object.entries(area).find(([name]) => name.startsWith('__reactProps$'))![1] as { onChange(event: unknown): void };
      props.onChange({ target: { value: text } });
    });
    const fault = () => host.querySelector('[data-el="design.docs.mermaid.fault"]')?.textContent ?? '';
    try {
      await show('docs/순서.mmd');
      await until('the sequence is a picture', () => arrows() === 2);
      check('its Korean words are whole in it', ['엘라누스 앱', '문서를 연다', '그림을 보여 준다'].filter((word) => !picture()?.textContent?.includes(word)), []);
      const more = `${SEQUENCE}    사용자->>앱: 다시 연다\n`;
      await type(more);
      await until('one more message is one more arrow', () => arrows() === 3);
      await type(`${more}    alt 고장\n`);
      await until('the line of the fault is said', () => fault().includes('7'));
      check('the last good picture stays', arrows(), 3);
      await type(more);
      await until('without the fault nothing is said', () => fault() === '');
      await React.act(async () => { host.querySelector('[data-el="design.docs.text"]')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })); });
      await until('it is saved', () => dirty.at(-1) === false);
      check('the changed text is in the file', readFileSync(join(folder, 'docs/순서.mmd'), 'utf8'), more);

      await show('docs/click.mermaid');
      await until('a flow is a picture', () => (picture()?.textContent ?? '').includes('사진'));
      const drawn = picture();
      check('no address and no handler is in it', [...(drawn?.querySelectorAll('*') ?? [])].flatMap((one) => [...one.attributes]).filter((a) => /^on/iu.test(a.name) || a.value.includes('outside.example')).map((a) => a.name), []);
      await React.act(async () => { for (const one of drawn?.querySelectorAll('.node, .node *') ?? []) one.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); });
      check('a press opens nothing', [asked, window.location.pathname], [[], '/app/design/docs/']);
      check('the file is as it was', readFileSync(join(folder, 'docs/click.mermaid'), 'utf8'), CLICK);
    } finally {
      await React.act(async () => { root.unmount(); });
      for (const [name, was] of before) { if (was) Object.defineProperty(globals, name, was); else Reflect.deleteProperty(globals, name); }
      window.close();
    }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
