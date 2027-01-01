import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DesignBoardScreen } from './DesignBoardScreen';

export async function driveRemovedNotes(client: { fetchResponse(path: string, init?: RequestInit): Promise<Response> }, id: string) {
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const global = globalThis as unknown as Record<string, unknown>;
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(global, key)]));
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const set = (key: string, value: unknown) => Object.defineProperty(global, key, { value, configurable: true, writable: true });
  set('window', window); set('document', window.document); set('navigator', { language: 'en-US', platform: 'Linux', userAgent: 'SimKit' });
  set('HTMLElement', window.HTMLElement); set('Node', window.Node); set('Event', window.Event); set('IS_REACT_ACT_ENVIRONMENT', true);
  let root: import('react-dom/client').Root | undefined;
  try {
    const { createRoot } = await import('react-dom/client');
    const host = window.document.getElementById('root')!;
    root = createRoot(host as unknown as HTMLElement);
    await act(async () => { root!.render(createElement(DesignBoardScreen, { id, client, onOpenFrame: () => {} })); });
    // wait-reason: one turn of the event loop lets the board request answer and the screen draw
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    return host.querySelector('[data-el="design.note.removed"]')?.textContent ?? '';
  } finally {
    if (root) await act(async () => { root!.unmount(); });
    for (const key of keys) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(global, key, descriptor); else delete global[key]; }
  }
}
