import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import type { AppClient } from '../../../../apps/pwa/src/components/apps/InstantAppView.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63338-PROOF',
  title: 'Preview version selection keeps the live version',
  async run(ctx) {
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/apps/', pretendToBeVisual: true });
    const { act, createElement } = requirePwa('react');
    const { createRoot } = requirePwa('react-dom/client');
    let root: { render(element: unknown): void; unmount(): void } | undefined;
    let live = 1;
    const posts: string[] = [];
    try {
      for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
      const { InstantAppView } = await import('../../../../apps/pwa/src/components/apps/InstantAppView.js');
      const client: AppClient = {
        fetchResponse: async () => new Response(),
        fetchJson: async <T,>(path: string, init?: RequestInit): Promise<T> => {
          if (init?.method === 'POST') { posts.push(path); live = JSON.parse(String(init.body)).version; return {} as T; }
          const requested = new URL(path, 'http://localhost').searchParams.get('v');
          const n = requested ? Number(requested) : live;
          return { app: { slug: 'notes', title: 'Notes', current: live, versions: [{ n: 1 }, { n: 2 }] }, page: `<p>version ${n}</p>` } as T;
        },
      };
      root = createRoot(dom.window.document.getElementById('root')!);
      await act(async () => { root!.render(createElement(InstantAppView, { client, slug: 'notes', newestOnOpen: true })); });
      const select = dom.window.document.querySelector('select');
      const frame = dom.window.document.querySelector('iframe');
      if (!select || !frame || select.value !== '2' || !frame.srcdoc.includes('version 2') || live !== 1 || posts.length !== 0 || !select.classList.contains('min-w-0')) return simWorldFailure('Preview must show and select v2 without changing live v1, with the main responsive width constraint');
      await act(async () => { select.value = '1'; select.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
      if (dom.window.document.querySelector('select')?.value !== '1' || !dom.window.document.querySelector('iframe')?.srcdoc.includes('version 1') || live !== 1 || JSON.stringify(posts) !== JSON.stringify(['/v1/instant-apps/notes/use'])) return simWorldFailure('Selecting v1 must show v1 and keep v1 live');
      ctx.recorder.event('check', { id: 'C1-U1', preview: 2, live: 1 });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally {
      if (root) await act(async () => root!.unmount());
      dom.window.close();
      for (const key of keys) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
