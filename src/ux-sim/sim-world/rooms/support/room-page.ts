// The real Rooms page in front of the real program: what a person can press and read there.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { startOwnDaemon } from '../../browser/support/own-daemon.js';

const requirePwa = createRequire(new URL('../../../../../apps/pwa/package.json', import.meta.url));

export interface RoomsHands {
  readonly document: Document;
  all(selector: string): HTMLElement[];
  text(): string;
  until<T>(find: () => T | undefined | false | null, what: string, ms?: number): Promise<T>;
  press(el: HTMLElement): Promise<void>;
  button(words: string, inside?: ParentNode): HTMLElement | undefined;
  write(box: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void>;
  key(el: HTMLElement, name: string): Promise<void>;
  say(line: string): Promise<void>;
  /** The page opened anew, with nothing kept in the browser. */
  onAnotherDevice(): Promise<void>;
  /** What another screen of the app asks the same program. */
  call<T>(path: string, body?: unknown): Promise<T>;
}

export async function onTheRoomsPage<R>(root: string, brainUrl: string, bots: readonly (readonly [id: string, name: string, prompt: string])[], work: (hands: RoomsHands) => Promise<R>, before?: (universe: string) => Promise<void>, config: Record<string, unknown> = {}): Promise<R> {
  let daemon: Awaited<ReturnType<typeof startOwnDaemon>> | undefined;
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/rooms/', pretendToBeVisual: true });
  const win = dom.window;
  const values: Record<string, unknown> = { IS_REACT_ACT_ENVIRONMENT: true };
  for (const key of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) values[key] = (win as unknown as Record<string, unknown>)[key];
  const saved = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  let unmount: (() => Promise<void>) | undefined;
  try {
    await before?.(join(root, 'universe'));
    daemon = await startOwnDaemon(root, { ...config, llm: { provider: 'local', baseUrl: brainUrl, model: 'scripted' } }, (universe) => {
      mkdirSync(join(universe, 'personas'), { recursive: true });
      for (const [id, name, prompt] of bots) {
        writeFileSync(join(universe, 'personas', `${id}.yaml`), [`personaId: ${id}`, `displayName: ${name}`, `description: Helps like the ${id}`, `systemPrompt: ${prompt}`,
          'bot: {memory: true, connections: [], automations: [], callableBy: me}', ''].join('\n'));
      }
    });
    const own = daemon;
    for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    Object.defineProperty(win.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} });
    const { createElement, act } = requirePwa('react');
    const { createRoot } = requirePwa('react-dom/client');
    const { default: Page } = await import('../../../../../apps/pwa/src/app/rooms/page');
    const { DaemonContext } = await import('../../../../../apps/pwa/src/components/providers/DaemonProvider');
    const { DaemonClient } = await import('../../../../../apps/pwa/src/lib/daemon-client');
    const server = { baseUrl: own.origin, token: own.token, provider: '' };
    const client = new DaemonClient(server);
    const open = async (): Promise<void> => {
      const page = createRoot(win.document.getElementById('root')!);
      unmount = async () => { await act(async () => page.unmount()); };
      await act(async () => { page.render(createElement(DaemonContext.Provider, { value: { client, config: server } }, createElement(Page))); });
    };
    await open();
    const onAnotherDevice = async (): Promise<void> => { await unmount?.(); win.localStorage.clear(); await open(); };

    const call = <T>(path: string, body?: unknown): Promise<T> => client.fetchJson<T>(path, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });
    const all = (selector: string): HTMLElement[] => [...win.document.querySelectorAll<HTMLElement>(selector)];
    const text = (): string => win.document.body.textContent ?? '';
    const until = async <T>(find: () => T | undefined | false | null, what: string, ms = 25_000): Promise<T> => {
      for (const end = Date.now() + ms; ;) {
        const found = find();
        if (found) return found;
        assert.ok(Date.now() < end, `${what}; the page says: ${text().slice(-700)}`);
        await act(async () => { await Bun.sleep(40); });
      }
    };
    const press = async (el: HTMLElement): Promise<void> => {
      // A button that waits for an answer cannot be pressed; a person waits too.
      await until(() => !(el as HTMLButtonElement).disabled, `«${el.textContent}» can be pressed`);
      await act(async () => { el.click(); await Bun.sleep(10); });
    };
    const button = (words: string, inside: ParentNode = win.document): HTMLElement | undefined => [...inside.querySelectorAll<HTMLElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === words);
    const write = async (box: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => {
      const proto = box.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
      await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(box, value); if (box.type !== 'time') box.setSelectionRange(value.length, value.length); box.dispatchEvent(new win.Event('input', { bubbles: true })); });
    };
    const key = async (el: HTMLElement, name: string): Promise<void> => { await act(async () => { el.dispatchEvent(new win.KeyboardEvent('keydown', { key: name, bubbles: true })); }); };
    const say = async (line: string): Promise<void> => {
      await write(win.document.querySelector('textarea')!, line);
      await press(await until(() => { const b = button('Send'); return b && !(b as HTMLButtonElement).disabled ? b : undefined; }, 'Send cannot be pressed'));
    };
    return await work({ document: win.document as unknown as Document, all, text, until, press, button, write, key, say, onAnotherDevice, call });
  } finally {
    try { await unmount?.(); } catch { /* the page is going away */ }
    for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    win.close();
    await daemon?.stop();
  }
}
