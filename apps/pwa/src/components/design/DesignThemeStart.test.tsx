import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';

const calls: { path: string; body: any }[] = [];
const roles = { primary: '#123456', secondary: '#456789', accent: '#abcdef', surface: '#ffffff', text: '#000000' };
mock.module('@/nexus/hooks/use-nexus-context', () => ({ useOptionalNexusClient: () => ({}) }));
mock.module('@/nexus/hooks/use-design-check', () => ({
  useDesignCheck: () => ({ data: { ok: true, directions: { declared: null, available: [] } } }),
  useSetDesignDirection: () => ({ isError: false, isPending: false, mutate: () => {} }),
  describePickFailure: () => '', groupDirections: () => ({ systems: [], themes: [] }),
}));
mock.module('@/components/providers/DaemonProvider', () => ({ useOptionalDaemon: () => ({ client: {
  fetchResponse: async (path: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null; calls.push({ path, body });
    if (init?.method === 'PUT') return Response.json({ ok: true, board: body });
    if (path.includes('/boards/')) return Response.json({ ok: true, board: { id: 'board-1', revision: 'rev-1', themeTokens: { '--existing': '#123456' } } });
    if (init?.method !== 'POST') return Response.json({ ok: true, boards: [{ id: 'board-1', title: 'My board' }] });
    return Response.json({ ok: true, palettes: [{ name: 'Work', roles }] });
  },
} }) }));
mock.module('./DirectionCards', () => ({ DirectionCards: () => null }));
const globals = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
  HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  location: globalThis.location, act: (globalThis as any).IS_REACT_ACT_ENVIRONMENT };
afterAll(() => {
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'location'] as const) {
    if (globals[key] === undefined) delete (globalThis as any)[key]; else (globalThis as any)[key] = globals[key];
  }
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = globals.act;
  mock.restore();
});

let window: ReturnType<typeof parseHTML>['window'];
let createRoot: typeof import('react-dom/client').createRoot;
let DesignThemeStart: typeof import('./DesignThemeStart').DesignThemeStart;
beforeAll(async () => {
  ({ window } = parseHTML('<html><body><div id="root"></div></body></html>'));
  Object.assign(globalThis, { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, location: { search: '?project=project-a' }, IS_REACT_ACT_ENVIRONMENT: true });
  ({ createRoot } = await import('react-dom/client'));
  ({ DesignThemeStart } = await import('./DesignThemeStart'));
}, 120_000);

test('loads a project palette and saves the selected values through the real screen', async () => {
  const root = createRoot(document.getElementById('root')!);
  await act(async () => root.render(<DesignThemeStart />));
  const select = document.querySelector('select')!;
  await act(async () => { Object.defineProperty(select, 'value', { configurable: true, value: 'project' }); select.dispatchEvent(new window.Event('change', { bubbles: true })); });
  const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent === text)!;
  await act(async () => { button('Load palettes').dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(calls[0]).toEqual({ path: '/v1/design/boards?project=project-a', body: { action: 'load-palettes', scope: 'project' } });
  await act(async () => { button('Work').dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect((document.querySelector('[aria-label="primary"]') as HTMLInputElement).value).toBe('#123456');
  await act(async () => { button('Save palette').dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(calls[1]).toEqual({ path: '/v1/design/boards?project=project-a', body: { action: 'save-palette', scope: 'project', name: 'Work', roles } });
  await act(async () => { button('Apply to a board').dispatchEvent(new window.Event('click', { bubbles: true })); });
  const boardSelect = [...document.querySelectorAll('select')][1]!;
  await act(async () => { Object.defineProperty(boardSelect, 'value', { configurable: true, value: 'board-1' }); boardSelect.dispatchEvent(new window.Event('change', { bubbles: true })); });
  await act(async () => { button('Apply palette').dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(calls[2]).toEqual({ path: '/v1/design/boards?project=project-a', body: null });
  expect(calls[3]).toEqual({ path: '/v1/design/boards/board-1?project=project-a', body: null });
  expect(calls[4].path).toBe('/v1/design/boards/board-1?project=project-a');
  expect(calls[4].body.revision).toBe('rev-1');
  expect(calls[4].body.themeTokens).toEqual({ '--existing': '#123456', '--primary': '#123456', '--secondary': '#456789', '--accent': '#abcdef', '--surface': '#ffffff', '--text': '#000000', '--bg': '#ffffff', '--fg': '#000000', '--border': '#456789' });
  expect(document.querySelector('[role="status"]')?.textContent).toBe('Palette applied to board.');
  (globalThis as any).location = { search: '?project=project-b' };
  await act(async () => root.render(<DesignThemeStart />));
  expect([...document.querySelectorAll('button')].some(b => b.textContent === 'Work')).toBe(false);
  expect(document.querySelector('[aria-label="primary"]')).toBeNull();
  await act(async () => root.unmount());
});
