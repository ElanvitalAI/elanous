// The shipped document viewer reads a real temporary project through the design documents route.
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { deflateRawSync } from 'node:zlib';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const VIEWER = new URL('../../../../apps/pwa/src/components/design/docs/DrawioDoc.tsx', import.meta.url).href;
type ReactApi = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type DomApi = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };

const node = (id: number, name: string, x: number, y: number, style = '') => `<mxCell id="${id}" vertex="1" parent="1" value="${name}" style="${style}"><mxGeometry x="${x}" y="${y}" width="100" height="60"/></mxCell>`;
const edge = (id: number, source: number, target: number, name: string) => `<mxCell id="${id}" edge="1" parent="1" source="${source}" target="${target}" value="${name}"><mxGeometry relative="1"/></mxCell>`;
const model = (contents: string) => `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${contents}</root></mxGraphModel>`;
const first = model(node(2, 'Alpha', 30, 30) + node(3, 'Beta', 240, 30, 'shape=ellipse') + node(4, 'Gamma', 450, 30, 'shape=rhombus') + edge(10, 2, 3, 'First') + edge(11, 3, 4, 'Second') + edge(12, 2, 4, 'Third'));
const second = model(node(5, 'Delta', 30, 160, 'rounded=1') + node(6, 'Epsilon', 240, 160, 'shape=cylinder') + node(7, 'Zeta', 450, 160, 'shape=swimlane') + edge(13, 5, 6, 'Fourth') + edge(14, 6, 7, 'Fifth'));
const packed = deflateRawSync(Buffer.from(encodeURIComponent(first))).toString('base64');
const twoPages = `<mxfile><diagram name="First page">${first}</diagram><diagram name="Second page">${second}</diagram></mxfile>`;
const comparison = `<mxfile><diagram name="Plain">${first}</diagram><diagram name="Compressed">${packed}</diagram></mxfile>`;
const hostile = `<mxfile><diagram name="Safety">${model(node(2, '&lt;script&gt;globalThis.drawioRan = true&lt;/script&gt;', 30, 30) + node(3, 'Mystery', 240, 30, 'shape=made.up.shape'))}</diagram></mxfile>`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-DRAWIO-VIEW',
  title: 'A person sees all pages of a drawio document without running its contents',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.drawio', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const client = madeUp(join(ctx.universeRoot, 'project'), { 'docs/two.drawio': twoPages, 'docs/comparison.drawio': comparison, 'docs/safety.drawio': hostile });
    const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
    const React = requirePwa('react') as ReactApi;
    const { createRoot } = requirePwa('react-dom/client') as DomApi;
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/docs/', pretendToBeVisual: true, runScripts: 'dangerously' });
    const { window } = dom, globals = globalThis as unknown as Record<string, unknown>;
    const played: Record<string, unknown> = { window, document: window.document, navigator: window.navigator, IS_REACT_ACT_ENVIRONMENT: true };
    for (const name of ['HTMLElement', 'SVGElement', 'Element', 'Node', 'Event', 'DOMParser', 'localStorage', 'MutationObserver']) played[name] = (window as unknown as Record<string, unknown>)[name];
    const before = new Map(Object.keys(played).map(name => [name, Object.getOwnPropertyDescriptor(globals, name)]));
    for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
    const host = window.document.getElementById('root')!, root = createRoot(host);
    const { default: DrawioDoc } = await import(VIEWER) as { default: unknown };
    const onDirty = () => undefined, onOpen = () => undefined;
    const until = async (name: string, ready: () => boolean) => {
      for (let i = 0; i < 400 && !ready(); i += 1) await React.act(async () => { await new Promise(done => setTimeout(done, 10)); }); // wait-reason: the route and compressed page finish asynchronously
      check(name, ready(), true);
    };
    const open = async (path: string) => {
      await React.act(async () => { root.render(React.createElement(DrawioDoc, { key: path, client, path, onDirty, onOpen })); });
      await until(`${path} shows its picture`, () => !!host.querySelector('[data-el="design.docs.picture"] svg'));
    };
    const switchTo = async (index: number) => {
      const select = host.querySelector('select');
      if (!select) { check('page selector exists', false, true); return; }
      await React.act(async () => { select.value = String(index); select.dispatchEvent(new window.Event('change', { bubbles: true })); });
    };
    const picture = () => host.querySelector('[data-el="design.docs.picture"] svg');
    const labels = () => [...(picture()?.querySelectorAll('text') ?? [])].map(el => el.textContent);
    const at = (name: string) => { const t = [...(picture()?.querySelectorAll('text') ?? [])].find(el => el.textContent === name); return t ? [t.getAttribute('x'), t.getAttribute('y')] : null; };
    try {
      await open('docs/two.drawio');
      check('two page names', [...host.querySelectorAll('option')].map(o => o.textContent), ['First page', 'Second page']);
      check('first page labels', labels(), ['First', 'Second', 'Third', 'Alpha', 'Beta', 'Gamma']);
      check('first page shape places', ['Alpha', 'Beta', 'Gamma'].map(at), [['80', '60'], ['290', '60'], ['500', '60']]);
      check('first page arrows', [...(picture()?.querySelectorAll('polyline') ?? [])].map(e => e.getAttribute('points')), ['80,60 290,60', '290,60 500,60', '80,60 500,60']);
      await switchTo(1);
      check('second page labels', labels(), ['Fourth', 'Fifth', 'Delta', 'Epsilon', 'Zeta']);
      check('second page shape places', ['Delta', 'Epsilon', 'Zeta'].map(at), [['80', '190'], ['290', '190'], ['500', '190']]);
      check('second page arrows', [...(picture()?.querySelectorAll('polyline') ?? [])].map(e => e.getAttribute('points')), ['80,190 290,190', '290,190 500,190']);
      await open('docs/comparison.drawio');
      const plain = picture()?.outerHTML;
      await switchTo(1);
      check('compressed page selected', host.querySelector('select')?.value, '1');
      await until('compressed page is displayed', () => labels().includes('Alpha'));
      check('compressed and plain pages have the same picture', picture()?.outerHTML, plain);
      await open('docs/safety.drawio');
      check('script markup is visible as text', labels().includes('<script>globalThis.drawioRan = true</script>'), true);
      check('script did not run', [(window as unknown as Record<string, unknown>).drawioRan, globals.drawioRan], [undefined, undefined]);
      check('no script element in picture', picture()?.querySelectorAll('script').length, 0);
      check('unknown shape is named', labels().includes('made.up.shape: Mystery'), true);
      const mystery = [...(picture()?.querySelectorAll('text') ?? [])].find(el => el.textContent?.includes('made.up.shape'))?.parentElement;
      check('unknown shape is grey', mystery?.querySelector('rect')?.getAttribute('fill'), '#dddddd');
      check('unknown shape count is shown', host.textContent?.includes('1'), true);
    } finally {
      await React.act(async () => { root.unmount(); });
      dom.window.close();
      for (const [name, descriptor] of before) { if (descriptor) Object.defineProperty(globals, name, descriptor); else delete globals[name]; }
    }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
