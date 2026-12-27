import { join } from 'node:path';

// The extension ships plain JavaScript (no build, no .d.ts): load it by path and type only what the scene uses.
interface ExtPolicy { port: number; groupTitle: string; groupColor: string; refusedUrlPrefixes: string[]; cdpDeniedMethods: string[]; cdpDeniedDomains: string[] }
interface ExtCompanion {
  connect(code?: string): Promise<void>;
  disconnect(): void;
  share(tabId: number): Promise<{ ok: boolean; error?: string }>;
  stop(): Promise<void>;
  handleRequest(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  status(): { connected: boolean; paired: boolean; browser: string; error: string; consent: null | { requestId: string; tabId: number; host: string; message: string; detail: string; buttons: { once: string; always: string; deny: string } } };
  subscribe(l: (s: ReturnType<ExtCompanion['status']>) => void): () => void;
  answerConsent(requestId: string, answer: string): Promise<boolean>;
  disconnect(): void;
  onTabUpdated(tabId: number, info: Record<string, unknown>): void;
}
export const EXT_DIR = join(import.meta.dir, '../../apps/browser-extension');
export const { createCompanion } = require(join(EXT_DIR, 'core.js')) as { createCompanion(o: Record<string, unknown>): ExtCompanion };
export const { POLICY } = require(join(EXT_DIR, 'policy.js')) as { POLICY: ExtPolicy };

export type Tab = { id: number; url: string; title: string; groupId: number; windowId: number; active: boolean; incognito?: boolean };

/** A sign-in form per tab: what the page's username/password fields hold and whether the form was submitted. */
export type Form = { username: string; password: string; submitted: boolean };

export function fakeChrome(tabs: Tab[], forms: Record<number, Form> = {}) {
  const groups: Array<{ id: number; title: string; windowId: number; color?: string }> = [];
  const store: Record<string, unknown> = {};
  const cdpSent: string[] = [];
  const attachedLog: number[] = [];
  const detachedLog: number[] = [];
  const updatedListeners = new Set<(id: number, info: { status?: string }) => void>();
  const chrome = {
    storage: { local: { get: async (k: string) => ({ [k]: store[k] }), set: async (o: Record<string, unknown>) => { Object.assign(store, o); } } },
    tabGroups: {
      query: async (q: { title?: string; windowId?: number }) => groups.filter((g) => (q.title === undefined || g.title === q.title) && (q.windowId === undefined || g.windowId === q.windowId)),
      update: async (id: number, p: { title: string; color: string }) => { const g = groups.find((x) => x.id === id)!; g.title = p.title; g.color = p.color; },
    },
    tabs: {
      query: async (q: { groupId?: number }) => tabs.filter((t) => q.groupId === undefined || t.groupId === q.groupId),
      get: async (id: number) => { const t = tabs.find((x) => x.id === id); if (!t) throw new Error('no tab'); return t; },
      group: async (o: { tabIds: number[]; groupId?: number; createProperties?: { windowId: number } }) => {
        let id = o.groupId;
        if (id === undefined) { id = 100 + groups.length; groups.push({ id, title: '', windowId: o.createProperties!.windowId }); }
        for (const t of tabs) if (o.tabIds.includes(t.id)) t.groupId = id;
        return id;
      },
      ungroup: async (ids: number[]) => { for (const t of tabs) if (ids.includes(t.id)) t.groupId = -1; },
      update: async (id: number, p: { url: string }) => {
        const t = tabs.find((x) => x.id === id)!;
        t.url = p.url; t.title = 'Opened';
        setTimeout(() => { for (const l of updatedListeners) l(id, { status: 'complete' }); }, 5);
      },
      onUpdated: { addListener: (l: (id: number, info: { status?: string }) => void) => updatedListeners.add(l), removeListener: (l: (id: number, info: { status?: string }) => void) => updatedListeners.delete(l) },
    },
    debugger: {
      attach: async (t: { tabId: number }) => { attachedLog.push(t.tabId); },
      detach: async (t: { tabId: number }) => { detachedLog.push(t.tabId); },
      sendCommand: async (t: { tabId: number }, method: string, params: Record<string, unknown>) => {
        cdpSent.push(`${t.tabId} ${method}`);
        // The sign-in form (isolated world → password field → host check → username field → fill → submit).
        const form = forms[t.tabId];
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: `frame-${t.tabId}` } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
        // A step removes its own drawing by id (elanousCursorRemovers[token]); a full hide removes every drawing.
        if (method === 'Runtime.evaluate' && /^globalThis\.elanousCursorRemovers\?\.\[\d+\]\?\.\(\)$|removeElanousCursor\?\.\(\)$/.test(String(params.expression))) { cdpSent.push(`${t.tabId} cursor-removed`); return {}; }
        if (method === 'Runtime.evaluate' && params.contextId === 42 && String(params.expression).includes('attachShadow')) {
          return { result: { value: true } };
        }
        if (method === 'Runtime.evaluate' && params.contextId === 42) return form ? { result: { objectId: 'pw', subtype: 'node' } } : { result: { subtype: 'null', type: 'object' } };
        if (method === 'Runtime.callFunctionOn' && form) {
          const fn = String(params.functionDeclaration);
          if (fn.includes('location.hostname')) return { result: { value: new URL(tabs.find((x) => x.id === t.tabId)!.url).hostname } };
          if (fn.includes('compareDocumentPosition')) return { result: { objectId: 'user', subtype: 'node' } };
          if (fn.includes('dispatchEvent')) {
            const value = String((params.arguments as Array<{ value: unknown }>)[0]!.value);
            if (params.objectId === 'pw') form.password = value; else form.username = value;
            return { result: { value: true } };
          }
          if (fn.includes('requestSubmit')) { form.submitted = true; return { result: { value: true } }; }
        }
        if (method === 'Runtime.releaseObject') return {};
        if (method === 'Accessibility.getFullAXTree') {
          const fields = form
            ? [['textbox', 'Username', form.username], ['textbox', 'Password', form.password]]
            : [['heading', 'Pull requests', '']];
          return {
            nodes: fields.map(([role, name, value], index) => ({
              nodeId: String(index + 1), role: { value: role }, name: { value: name }, value: { value },
            })),
          };
        }
        // The post-preview identity check (`const check = "<key>"`) finds the same element in this fake page.
        if (method === 'Runtime.evaluate' && String(params.expression).includes('querySelector')) return { result: { value: { x: 10, y: 20, w: 5, h: 5, tag: 'a', type: '', editable: false, kind: 'navigation', ...(/const check = "/.test(String(params.expression)) ? { same: true } : {}) } } };
        return {};
      },
    },
  };
  return { chrome, groups, store, cdpSent, attachedLog, detachedLog };
}

export const waitFor = async (cond: () => boolean, ms = 3000) => {
  const start = Date.now();
  while (!cond()) { if (Date.now() - start > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 10)); }
};

export class ExtSocket extends WebSocket {
  constructor(url: string) {
    super(url, { headers: { origin: 'chrome-extension://elanous-test' } } as unknown as string[]);
  }
}
