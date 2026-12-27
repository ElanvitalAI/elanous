// A synthetic HQ page: real ChatLayout and React DOM, fake network and clipboard device.
import { createRequire } from 'node:module';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export async function openCaptureChatDevice() {
  const { JSDOM } = requirePwa('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://hq.example.ts.net/app/chat/', runScripts: 'outside-only' });
  const window = dom.window;
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'getComputedStyle', 'localStorage', 'sessionStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const previousFetch = globalThis.fetch;
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : (window as any)[key] });
  window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } });
  class Transfer {
    files: File[] = [];
    items: any = [];
    constructor() { this.items.add = (file: File) => { this.files.push(file); this.items.push({ kind: 'file', type: file.type, getAsFile: () => file }); }; }
  }
  class Paste extends window.Event {
    clipboardData: unknown;
    constructor(type: string, options: any) { super(type, options); this.clipboardData = options.clipboardData; }
  }
  window.DataTransfer = Transfer;
  window.ClipboardEvent = Paste;
  window.File = File;
  let uploads = 0;
  let uploadedBytes: number[] = [];
  let uploadedName = '';
  let sent = 0;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith('/v1/attachments') && init?.method === 'POST') {
      uploads++;
      const file = (init.body as FormData).get('file') as File;
      uploadedName = file.name;
      uploadedBytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      return Response.json({ id: 'picture-1', filename: 'picture.png', size: 4, mediaType: 'image/png', path: '/hq/attachments/picture.png', downloadUrl: '/v1/attachments/picture-1' });
    }
    throw new Error(`Unexpected network request: ${String(url)}`);
  }) as typeof fetch;
  const React = requirePwa('react');
  const { createRoot } = requirePwa('react-dom/client');
  const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout.js');
  const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
  const client = {
    voiceWsUrl: () => '', voiceCost: async () => ({}), connectAcp: () => { throw new Error('no ACP'); },
    fetchJson: async (_path: string, init?: RequestInit) => { if (init?.method === 'POST') sent++; return { messages: [] }; },
    fetchResponse: async (_path: string, init?: RequestInit) => { if (init?.method === 'POST') sent++; return Response.json({ items: [], messages: [], decisions: [], seats: [] }); },
    subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
    promptStream: async () => { sent++; return { sessionId: 'session-1', text: '', stopReason: 'end_turn' }; },
  };
  const daemon = { client, config: { baseUrl: 'https://hq.example.ts.net', token: '', provider: 'anthropic' }, sessionId: 'session-1', setSessionId() {}, setConfig() {} };
  const root = createRoot(window.document.getElementById('root'));
  await React.act(async () => { root.render(React.createElement(DaemonContext.Provider, { value: daemon }, React.createElement(ChatLayout))); });
  const textarea = window.document.querySelector('[data-hq-capture-chat] textarea');
  if (!textarea) throw new Error('HQ chat composer not mounted');
  textarea.focus();
  return {
    async evaluate(code: string) { let result: unknown; await React.act(async () => { result = window.eval(code); await new Promise(resolve => setTimeout(resolve, 30)); }); return result; },
    outcome: () => ({ uploads, uploadedName, uploadedBytes, sent, text: window.document.body.textContent ?? '', active: window.document.activeElement === textarea }),
    async close() {
      await React.act(async () => root.unmount());
      dom.window.close(); globalThis.fetch = previousFetch;
      for (const key of keys) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globals[key]; }
    },
  };
}
