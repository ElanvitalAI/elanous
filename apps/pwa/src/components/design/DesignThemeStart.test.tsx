import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';

const calls: { path: string; body: any }[] = [];
let code = true;
const available = Array.from({ length: 52 }, (_, i) => ({ id: `theme-${i}` }));
const roles = { primary: '#123456', secondary: '#456789', accent: '#abcdef', surface: '#ffffff', text: '#000000' };
mock.module('@/nexus/hooks/use-nexus-context', () => ({ useOptionalNexusClient: () => ({}) }));
mock.module('@/nexus/hooks/use-design-check', () => ({
  useDesignCheck: () => ({ data: code ? { ok: true, directions: { declared: null, available } } : { ok: false, blockedOn: 'no-repository' } }),
  useSetDesignDirection: () => ({ isError: false, isPending: false, mutate: () => {} }),
  describePickFailure: () => '', groupDirections: (rows: unknown[]) => ({ systems: rows, themes: [] }),
}));
mock.module('@/components/providers/DaemonProvider', () => ({ useOptionalDaemon: () => ({ client: {
  fetchResponse: async (path: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null; calls.push({ path, body });
    if (path.endsWith('?themes=1')) return Response.json({ ok: true, themes: available.map(({ id }) => ({ id, name: id, category: 'c', swatch: { bg: '#ffffff', fg: '#000000', accent: '#ff0000' }, fonts: { display: 'serif', body: 'serif' } })) });
    if (init?.method === 'PUT') return Response.json({ ok: true, board: body });
    if (path.includes('/boards/')) return Response.json({ ok: true, board: { id: 'board-1', revision: 'rev-1', themeTokens: { '--existing': '#123456' } } });
    if (init?.method !== 'POST') return Response.json({ ok: true, boards: [{ id: 'board-1', title: 'My board' }] });
    return Response.json({ ok: true, palettes: [{ name: 'Work', roles }] });
  },
} }) }));
mock.module('./DirectionCards', () => ({ DirectionCards: (props: { available: readonly { id: string }[]; onPick?: unknown; onStart?: (id: string) => void }) => <ol data-pick={String(Boolean(props.onPick))}>{props.available.map((row) => <li key={row.id} data-start={row.id} onClick={() => props.onStart?.(row.id)}>{row.id}</li>)}</ol> }));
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
let DesignPalette: typeof import('./DesignPalette').DesignPalette;
beforeAll(async () => {
  ({ window } = parseHTML('<html><body><div id="root"></div></body></html>'));
  Object.assign(globalThis, { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, location: { search: '?project=project-a' }, IS_REACT_ACT_ENVIRONMENT: true });
  ({ createRoot } = await import('react-dom/client'));
  ({ DesignThemeStart } = await import('./DesignThemeStart'));
  ({ DesignPalette } = await import('./DesignPalette'));
}, 120_000);

const press = async (selector: string) => { await act(async () => { document.querySelector(selector)!.dispatchEvent(new window.Event('click', { bubbles: true })); }); };

test('palette renders English and Korean according to the app language', async () => {
  const { client } = (await import('@/components/providers/DaemonProvider')).useOptionalDaemon()!;
  const root = createRoot(document.getElementById('root')!);
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  await act(async () => root.render(<DesignPalette client={client} onTheme={async () => {}} onApply={async () => {}} />));
  expect(document.querySelector('[data-el="design.palette"] h2')?.textContent).toBe('Theme and colors');
  expect(document.querySelector('[data-el="design.palette"]')?.textContent).not.toMatch(/[가-힣]/u);
  await act(async () => root.unmount());
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'ko-KR' });
  const koreanRoot = createRoot(document.getElementById('root')!);
  await act(async () => koreanRoot.render(<DesignPalette client={client} onTheme={async () => {}} onApply={async () => {}} />));
  expect(document.querySelector('[data-el="design.palette"] h2')?.textContent).toBe('테마와 색');
  await act(async () => koreanRoot.unmount());
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
});

test('the home offers every theme, a few first', async () => {
  const root = createRoot(document.getElementById('root')!);
  await act(async () => root.render(<DesignThemeStart />));
  expect(document.querySelectorAll('li')).toHaveLength(3);
  await press('[data-el="design.home.themes.all"]');
  expect(document.querySelectorAll('li')).toHaveLength(52);
  expect(document.querySelector('[aria-label="Saved palettes"]')).toBeNull();
  await act(async () => root.unmount());
});

test('without code to write to, the same themes come from the boards, and one starts a document', async () => {
  code = false;
  const { client } = (await import('@/components/providers/DaemonProvider')).useOptionalDaemon()!;
  const root = createRoot(document.getElementById('root')!), started: unknown[] = [];
  await act(async () => root.render(<DesignThemeStart boards={client} onStart={(theme) => { started.push([theme.id, theme.swatch.bg, theme.swatch.accent]); }} />));
  expect(document.querySelectorAll('li')).toHaveLength(3);
  expect(document.querySelector('ol')!.getAttribute('data-pick')).toBe('false');
  await press('[data-start="theme-1"]');
  expect(started).toEqual([['theme-1', '#ffffff', '#ff0000']]);
  await act(async () => root.unmount());
  code = true;
});

test('the board applies any theme with one press, and saves and loads the person\'s own colors', async () => {
  const { client } = (await import('@/components/providers/DaemonProvider')).useOptionalDaemon()!;
  const root = createRoot(document.getElementById('root')!);
  const themes: string[] = [];
  const applied: unknown[] = [];
  await act(async () => root.render(<DesignPalette client={client} onTheme={async (id) => { themes.push(id); }} onApply={async (next) => { applied.push(next); }} />));
  expect(document.querySelectorAll('[data-el="design.palette.themes"] li')).toHaveLength(12);
  await press('[data-el="design.palette.all"]');
  expect(document.querySelectorAll('[data-el="design.palette.themes"] li')).toHaveLength(52);
  await press('[data-el="design.palette.theme.theme-51"]');
  expect(themes).toEqual(['theme-51']);
  expect(document.querySelector('[data-el="design.palette.theme.theme-51"]')!.getAttribute('aria-pressed')).toBe('true');
  const scope = document.querySelector('[data-el="design.palette.scope"]')!;
  await act(async () => { Object.defineProperty(scope, 'value', { configurable: true, value: 'project' }); scope.dispatchEvent(new window.Event('change', { bubbles: true })); });
  await press('[data-el="design.palette.load"]');
  expect(calls.at(-1)).toEqual({ path: '/v1/design/boards?project=project-a', body: { action: 'load-palettes', scope: 'project' } });
  const work = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Work')!;
  await act(async () => { work.dispatchEvent(new window.Event('click', { bubbles: true })); });
  await press('[data-el="design.palette.save"]');
  expect(calls.at(-1)).toEqual({ path: '/v1/design/boards?project=project-a', body: { action: 'save-palette', scope: 'project', name: 'Work', roles: { primary: '#ABCDEF', secondary: '#456789', accent: '#ABCDEF', surface: '#FFFFFF', text: '#000000' } } });
  await press('[data-el="design.palette.apply"]');
  expect(applied).toEqual([{ '--bg': '#FFFFFF', '--surface': '#FFFFFF', '--fg': '#000000', '--border': '#456789', '--accent': '#ABCDEF' }]);
  await act(async () => root.unmount());
});
