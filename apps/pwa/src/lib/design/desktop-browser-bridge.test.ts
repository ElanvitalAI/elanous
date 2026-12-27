import { expect, test } from 'bun:test';
import { createDesktopBrowserBridge, type BridgeEnv } from './desktop-browser-bridge';
import { DESIGN_BROWSER_EVENT } from '../../../../../src/design/browser-link';

function env() {
  const listeners = new Map<string, Array<(e: { detail?: unknown }) => void>>();
  const said: string[] = [];
  let rectChange: (() => void) | null = null;
  let stopped = 0;
  const e: BridgeEnv = {
    addEventListener: (t, l) => { listeners.set(t, [...(listeners.get(t) ?? []), l]); },
    removeEventListener: (t, l) => { listeners.set(t, (listeners.get(t) ?? []).filter((x) => x !== l)); },
    say: (line) => { said.push(line); },
    watchRect: (_slot, onChange) => { rectChange = onChange; return () => { stopped++; rectChange = null; }; },
  };
  const fire = (t: string, detail: unknown) => { for (const l of listeners.get(t) ?? []) l({ detail }); };
  return { e, said, fire, moved: () => rectChange?.(), stopped: () => stopped, listenerCount: () => [...listeners.values()].reduce((n, a) => n + a.length, 0) };
}
const slot = (r: { left: number; top: number; width: number; height: number }) => ({ getBoundingClientRect: () => ({ ...r }) }) as unknown as HTMLElement;

test('refresh waits for the matching computed response and disconnect fails closed', async () => {
  const x = env();
  const b = createDesktopBrowserBridge(x.e);
  b.mount!(slot({ left: 0, top: 0, width: 9, height: 9 }));
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'ready', browserOpen: false });
  const url = new URL('/preview', 'http://example.test').href;
  const answer = b.refreshComputed!('.button', 'border-radius', url);
  expect(x.said.at(-1)).toContain('"kind":"refresh"');
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'refreshed', id: 1, value: '16px' });
  expect(await answer).toBe('16px');
  const interrupted = b.refreshComputed!('.button', 'border-radius', url);
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'gone' });
  expect(await interrupted).toBeNull();
  b.dispose();
});

test('refresh sends fill through the wire, rejects unsupported properties, and ignores stale answers', async () => {
  const x = env();
  const b = createDesktopBrowserBridge(x.e);
  b.mount!(slot({ left: 0, top: 0, width: 9, height: 9 }));
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'ready', browserOpen: false });
  const url = 'http://example.test/preview';
  const first = b.refreshComputed!('.button', 'background', url);
  expect(x.said.at(-1)).toContain('"property":"background"');
  const second = b.refreshComputed!('.button', 'color', url);
  expect(await first).toBeNull();
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'refreshed', id: 1, value: 'old' });
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'refreshed', id: 2, value: 'rgb(1, 2, 3)' });
  expect(await second).toBe('rgb(1, 2, 3)');
  expect(await b.refreshComputed!('.button', 'background;evil', url)).toBeNull();
  b.dispose();
});

test('mount speaks the cells wire (hello · rect · open) and the design hello; connected only after main answers ready', () => {
  const x = env();
  const b = createDesktopBrowserBridge(x.e);
  const seen: boolean[] = [];
  b.onConnected!((c) => seen.push(c));
  b.mount!(slot({ left: 10, top: 20, width: 300, height: 200 }));
  expect(x.said).toEqual([
    'elanous-cells hello',
    'elanous-design-browser {"kind":"hello"}',
    'elanous-cells rects {"browser":{"x":10,"y":20,"width":300,"height":200},"files":null}',
    'elanous-cells open browser',
  ]);
  expect(b.connected).toBe(false);
  b.highlight('h1');
  expect(x.said).toHaveLength(4); // not connected: nothing is said
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'ready', browserOpen: false });
  expect(b.connected).toBe(true);
  expect(seen).toEqual([true]);
});

test('highlight is deduplicated and only while mounted and connected; selected events reach listeners validated', () => {
  const x = env();
  const b = createDesktopBrowserBridge(x.e);
  b.mount!(slot({ left: 0, top: 0, width: 5, height: 5 }));
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'ready', browserOpen: false });
  x.said.length = 0;
  b.highlight('h1'); b.highlight('h1'); b.highlight(null);
  expect(x.said).toEqual(['elanous-design-browser {"kind":"highlight","selector":"h1"}', 'elanous-design-browser {"kind":"highlight","selector":null}']);
  const got: unknown[] = [];
  const off = b.onElementSelected((el) => got.push(el));
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'selected', selector: 'h1', dataEl: 'a.b', url: 'http://localhost:3000/' });
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'selected', selector: 'a{b}', dataEl: null, url: 'http://localhost:3000/' });
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'selected', selector: 'h1', dataEl: null, url: 'javascript:alert(1)' });
  x.fire(DESIGN_BROWSER_EVENT, 'junk');
  expect(got).toEqual([{ selector: 'h1', dataEl: 'a.b', url: 'http://localhost:3000/' }]);
  off();
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'selected', selector: 'h1', dataEl: null, url: 'http://localhost:3000/' });
  expect(got).toHaveLength(1);
});

test('the rect follows the slot but only changes are sent; a zero-size slot gives the view back as null', () => {
  const x = env();
  const b = createDesktopBrowserBridge(x.e);
  let r = { left: 1, top: 2, width: 100, height: 50 };
  b.mount!({ getBoundingClientRect: () => ({ ...r }) } as unknown as HTMLElement);
  x.said.length = 0;
  x.moved(); // unchanged
  expect(x.said).toEqual([]);
  r = { left: 1, top: 2, width: 120, height: 50 };
  x.moved();
  expect(x.said).toEqual(['elanous-cells rects {"browser":{"x":1,"y":2,"width":120,"height":50},"files":null}']);
  r = { left: 0, top: 0, width: 0, height: 0 };
  x.moved();
  expect(x.said.at(-1)).toBe('elanous-cells rects {"browser":null,"files":null}');
});

test('unmount closes what the editor opened (bye · rect null · close browser) and stops watching; remount works again', () => {
  const x = env();
  const b = createDesktopBrowserBridge(x.e);
  b.mount!(slot({ left: 0, top: 0, width: 9, height: 9 }));
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'ready', browserOpen: false });
  x.said.length = 0;
  b.mount!(null);
  expect(x.said).toEqual(['elanous-design-browser {"kind":"bye"}', 'elanous-cells rects {"browser":null,"files":null}', 'elanous-cells close browser']);
  expect(x.stopped()).toBe(1);
  expect(b.connected).toBe(false);
  x.said.length = 0;
  b.mount!(slot({ left: 0, top: 0, width: 9, height: 9 }));
  expect(x.said[0]).toBe('elanous-cells hello');
});

test('a browser that was already open is handed back to the side place, not closed', () => {
  const x = env();
  const b = createDesktopBrowserBridge(x.e);
  b.mount!(slot({ left: 0, top: 0, width: 9, height: 9 }));
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'ready', browserOpen: true });
  x.fire('elanous:cells-native', { browser: { open: true, poppedOut: false }, opensSide: true });
  x.said.length = 0;
  b.mount!(null);
  expect(x.said).toContain('elanous-cells open browser side');
  expect(x.said).not.toContain('elanous-cells close browser');
});

test('an older desktop that never answers stays «not connected» and a gone event disconnects; dispose removes every listener', () => {
  const x = env();
  const b = createDesktopBrowserBridge(x.e);
  b.mount!(slot({ left: 0, top: 0, width: 9, height: 9 }));
  expect(b.connected).toBe(false);
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'ready', browserOpen: false });
  x.fire(DESIGN_BROWSER_EVENT, { kind: 'gone' });
  expect(b.connected).toBe(false);
  b.dispose();
  expect(x.listenerCount()).toBe(0);
});
