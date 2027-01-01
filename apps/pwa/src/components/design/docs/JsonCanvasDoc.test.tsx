// DESIGN-DOC-CANVAS — a map is drawn with its cards inside their groups and its arrows between them; a press on a card opens the document;
// a moved card is saved as one change.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import JsonCanvasDoc from './JsonCanvasDoc';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const g = globalThis as Record<string, unknown>;
const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
let root: import('react-dom/client').Root;
let host: HTMLElement;
let store: Map<string, string>;
let address: string;
const set = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };

async function mount(): Promise<void> {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const location = { get href() { return address; }, get search() { return new URL(address).search; } };
  const history = { state: null, replaceState: (_: unknown, __: string, to: URL | string) => { address = String(to); } };
  Object.defineProperty(window, 'location', { value: location, configurable: true });
  Object.defineProperty(window, 'history', { value: history, configurable: true });
  set('window', window); set('document', window.document); set('navigator', window.navigator);
  set('HTMLElement', window.HTMLElement); set('Node', window.Node); set('Event', window.Event);
  host = window.document.getElementById('root') as unknown as HTMLElement;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
}

beforeEach(async () => {
  store = new Map(); address = 'http://here.test/app/design/docs/';
  set('IS_REACT_ACT_ENVIRONMENT', true);
  set('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } });
  await mount();
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  for (const [name, was] of saved) { if (was) Object.defineProperty(globalThis, name, was); else delete g[name]; }
});

const map = JSON.stringify({ nodes: [
  { id: 'g1', type: 'group', label: '요구사항', x: 0, y: 0, width: 400, height: 600 },
  { id: 'g2', type: 'group', label: 'UX', x: 440, y: 0, width: 400, height: 600 },
  { id: 'n1', type: 'file', file: 'docs/a.md', x: 20, y: 60, width: 300, height: 200 },
  { id: 'n2', type: 'file', file: 'docs/b.md', x: 460, y: 60, width: 300, height: 200 },
  { id: 'n3', type: 'text', text: 'memo', x: 20, y: 300, width: 300, height: 100 },
  { id: 'n4', type: 'link', url: 'https://example.com/', x: 460, y: 300, width: 300, height: 100 },
], edges: [
  { id: 'e1', fromNode: 'n1', toNode: 'n2', label: 'REQ-1' }, { id: 'e2', fromNode: 'n1', toNode: 'n3' }, { id: 'e3', fromNode: 'n2', toNode: 'n4' },
] });

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); };
const all = (selector: string): Element[] => [...host.querySelectorAll(selector)];
const props = (el: Element): Record<string, (event: unknown) => void> => (el as unknown as Record<string, Record<string, (event: unknown) => void>>)[Object.keys(el).find((k) => k.startsWith('__reactProps'))!]!;

test('cards in groups and arrows are drawn, a press opens the document, a drag moves only that card', async () => {
  const opened: string[] = [], dirty: boolean[] = [];
  const client = { async fetchResponse(where: string): Promise<Response> {
    const path = new URL(where, 'http://here.test').searchParams.get('path')!;
    return Response.json({ ok: true, path, kind: path.endsWith('.canvas') ? 'canvas' : 'markdown', text: path.endsWith('.canvas') ? map : `# ${path}`, version: 'v1' });
  } };
  await act(async () => { root.render(<JsonCanvasDoc client={client} path="docs/architecture.canvas" onDirty={(d) => dirty.push(d)} onOpen={(p) => opened.push(p)} />); });
  await settle();
  expect(all('[data-group]').length).toBe(2);
  expect(all('[data-node]').length).toBe(4);
  expect(all('[data-edge]').length).toBe(3);
  expect(host.textContent).toContain('docs/a.md');
  expect(all('[data-edge-label]').length).toBe(0); // no name on a line while no card is chosen
  expect(all('[href="https://example.com/"], [src^="https://"]').length).toBe(0);

  const surface = all('[data-el="design.docs.canvas.surface"]')[0]!;
  const card = all('[data-node="n1"]')[0]!;
  const target = { closest: (s: string) => (s === '[data-node]' ? card : null) };
  const send = async (name: string, x: number, y: number, type: string) => { await act(async () => { props(surface)[name]!({ pointerId: 1, clientX: x, clientY: y, type, target }); }); };
  await send('onPointerDown', 10, 10, 'pointerdown');
  await send('onPointerUp', 11, 10, 'pointerup');
  // The first press on a card with lines shows them; the next opens the document.
  expect(opened).toEqual([]);
  expect(all('[data-own-edge]').length).toBe(2);
  expect(all('[data-edge-label]').map((one) => one.textContent)).toEqual(['REQ-1']);
  await send('onPointerDown', 10, 10, 'pointerdown');
  await send('onPointerUp', 11, 10, 'pointerup');
  expect(opened).toEqual(['docs/a.md']);

  await send('onPointerDown', 10, 10, 'pointerdown');
  await send('onPointerMove', 60, 40, 'pointermove');
  await send('onPointerUp', 60, 40, 'pointerup');
  expect(opened.length).toBe(1);
  expect(dirty.at(-1)).toBe(true);
  const kept = JSON.parse((JSON.parse([...store.values()][0]!) as { text: string }).text) as { nodes: { id: string; x: number; y: number }[] };
  expect(kept.nodes.find((n) => n.id === 'n1')).toMatchObject({ x: 70, y: 90 });
  expect(kept.nodes.find((n) => n.id === 'n2')).toMatchObject({ x: 460, y: 60 });
});
