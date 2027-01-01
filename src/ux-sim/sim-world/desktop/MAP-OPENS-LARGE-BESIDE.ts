import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const block = (title: string) => `\`\`\`map
title: ${title}
places:
  - name: First
    source: OpenStreetMap
    lat: 37.58
    lng: 126.98
  - name: Second
    source: OpenStreetMap
    lat: 37.59
    lng: 126.99
\`\`\``;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAP-OPENS-LARGE-BESIDE',
  title: 'A map opens beside chat and returns the previous place',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><html><body><div id="chat"></div><div id="previous">Design</div></body></html>', { url: 'http://localhost/chat', pretendToBeVisual: true });
    const win = dom.window;
    const names = ['window', 'document', 'navigator', 'localStorage', 'Node', 'Element', 'HTMLElement', 'CustomEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver', 'IS_REACT_ACT_ENVIRONMENT'];
    const saved = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    const g = globalThis as Record<string, unknown>;
    const w = win as unknown as Record<string, unknown>;
    for (const name of names) Object.defineProperty(g, name, { configurable: true, writable: true, value: name === 'IS_REACT_ACT_ENVIRONMENT' ? true : typeof w[name] === 'function' && /^[a-z]/.test(name) ? (w[name] as Function).bind(win) : w[name] });
    const { createElement, act } = pwa('react');
    const { createRoot } = pwa('react-dom/client');
    const { ChatMessageView } = await import('../../../../apps/pwa/src/components/chat/ChatMessage');
    const host = win.document.getElementById('chat')!;
    const root = createRoot(host);
    const check = (condition: unknown, expected: string, seen: unknown) => { if (!condition) throw new Error(`Expected ${expected}; saw ${JSON.stringify(seen)}`); };
    const click = async (node: Element | null, expected: string) => {
      check(node, expected, node?.outerHTML ?? null);
      await act(async () => node!.dispatchEvent(new win.MouseEvent('click', { bubbles: true })));
    };
    try {
      await act(async () => root.render(createElement(ChatMessageView, { message: { id: 'map-message', role: 'assistant', text: `${block('First map')}\n\n${block('Second map')}`, timestamp: 1 } })));
      const cards = [...host.querySelectorAll('[data-elanous-chat-map="card"]')];
      check(cards.length === 2, 'two map cards in the shipped chat message', cards.length);
      for (const width of [1440, 402]) {
        Object.defineProperty(win, 'innerWidth', { configurable: true, value: width });
        await click(cards[0]!.querySelector('[data-elanous-map-viewport]'), `pressing the small map at ${width}`);
        let panel = win.document.querySelector('[data-elanous-map-large]');
        check(panel, `large map at width ${width}`, panel?.outerHTML ?? null);
        check(panel!.querySelector('button'), 'a close button', panel!.innerHTML);
        await click(panel!.querySelector('[data-elanous-map-pin="2"]'), 'pin 2');
        check(panel!.querySelector('[aria-pressed="true"]')?.textContent?.includes('Second'), 'pin 2 selects its row', panel!.innerHTML);
        await click(cards[1]!.querySelector('[data-elanous-map-viewport]'), 'pressing the second map');
        panel = win.document.querySelector('[data-elanous-map-large]');
        check(win.document.querySelectorAll('[data-elanous-map-large]').length === 1 && panel?.textContent?.includes('Second map'), 'second map replaces the first', panel?.textContent);
        await act(async () => win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        check(!win.document.querySelector('[data-elanous-map-large]') && win.document.getElementById('previous')?.textContent === 'Design', 'Escape closes map and restores Design', win.document.body.innerHTML);
        ctx.recorder.step(`map opens and closes at ${width}`);
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'MAP-OPENS-LARGE-BESIDE');
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [name, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); }
    }
  },
}];
