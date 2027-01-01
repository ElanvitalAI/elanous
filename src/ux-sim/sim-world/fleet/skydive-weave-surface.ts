// The browser is synthetic; the card, navigation target, editor, graph and daemon routes are the shipped ones.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import type { OutputCard } from '../../../rtcu/output-card-types.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetUserConfig } from '../../../user-config/reader.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const keys = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'ResizeObserver', 'DOMMatrixReadOnly', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT'] as const;

export async function checkScreenWeaveSurface(instance: string, card: OutputCard, expectedDraft: string, stepIds: string[], inputCount: () => number) {
  const prior = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const oldFetch = globalThis.fetch;
  const oldDir = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
  const { createElement, act } = pwa('react');
  const { create } = pwa('react-test-renderer');
  const { JSDOM } = pwa('jsdom');
  let chat: any, editor: any, dom: any, queryClient: any;
  const requests: Array<{ method: string; path: string; status: number; body?: any }> = [];
  let destination = '';
  try {
    setElanousConfigDir(instance);
    writeFileSync(join(instance, 'config.json'), JSON.stringify({ operator: { enabled: true } }));
    resetUserConfig();
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { location: { search: '', assign: (url: string) => { destination = url; } }, addEventListener() {}, removeEventListener() {} } });
    const opts = { metaApi: { bearerToken: 'sim-owner' }, outputCardRoot: join(instance, 'rtcu') } as never;
    const proxy = createDevProxyRuntimeRef();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      // Browser-provided same-origin metadata on a local connection (jsdom does not add it).
      request.headers.set('sec-fetch-site', 'same-origin');
      const path = new URL(request.url).pathname;
      const response = await routeRequest(request, opts, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, proxy) ?? new Response('{}', { status: 404 });
      const body = path.endsWith('/play') ? await response.clone().json().catch(() => undefined) : undefined;
      requests.push({ method: request.method, path, status: response.status, body });
      return response;
    }) as typeof fetch;
    const [{ ChatMessageView }, { DaemonContext }, { DaemonClient }] = await Promise.all([
      import('../../../../apps/pwa/src/components/chat/ChatMessage.js'),
      import('../../../../apps/pwa/src/components/providers/DaemonProvider.js'),
      import('../../../../apps/pwa/src/lib/daemon-client.js'),
    ]);
    const message = { id: 'screen', role: 'assistant', text: card.result, timestamp: 0, blocks: [{ kind: 'output_card', card }] };
    const daemon = new DaemonClient({ baseUrl: 'http://sim.invalid', token: 'sim-owner', provider: '' });
    await act(async () => { chat = create(createElement(DaemonContext.Provider, { value: { client: daemon } }, createElement(ChatMessageView, { message }))); });
    const door = chat.root.findByProps({ 'data-output-card-door': 'weave' });
    assert.equal(door.props.disabled, false, 'expected enabled weave door');
    await act(async () => { await door.props.onClick(); });
    assert.ok(destination, 'expected weave navigation, observed none');
    const url = new URL(destination, 'http://sim.invalid');
    assert.equal(url.pathname, '/app/editor/', `expected editor navigation, observed ${destination}`);
    assert.equal(url.searchParams.get('mode'), 'workflow');
    assert.equal(url.searchParams.get('weaveDraft'), expectedDraft, 'expected the recorded run draft in navigation');
    assert.ok(requests.some(r => r.method === 'POST' && r.path === '/v1/rtcu/output-card/action' && r.status === 200), 'expected successful card action through daemon route');
    await act(async () => chat.unmount()); chat = null;

    dom = new JSDOM('<!doctype html><html><body><div id="r"></div></body></html>', { url: url.href, pretendToBeVisual: true });
    class ResizeObserverStub { constructor(private cb: (entries: unknown[], observer: unknown) => void) {} observe(target: Element) { this.cb([{ target, contentRect: { width: 1200, height: 800 } }], this); } unobserve() {} disconnect() {} }
    class DOMMatrixStub { m22: number; constructor(transform?: string) { this.m22 = Number(/scale\(([\d.]+)\)/.exec(transform ?? '')?.[1] ?? 1); } }
    Object.defineProperties(dom.window.HTMLElement.prototype, { offsetHeight: { configurable: true, get: () => 60 }, offsetWidth: { configurable: true, get: () => 200 } });
    dom.window.SVGElement.prototype.getBBox = () => ({ x: 0, y: 0, width: 200, height: 60 });
    dom.window.ResizeObserver = ResizeObserverStub;
    dom.window.DOMMatrixReadOnly = DOMMatrixStub;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    for (const key of keys) {
      if (key === 'IS_REACT_ACT_ENVIRONMENT') continue;
      const value = key === 'window' ? dom.window : key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : dom.window[key];
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const { createRoot } = pwa('react-dom/client');
    const { QueryClient } = pwa('@tanstack/react-query');
    const { SearchParamsContext } = pwa('next/dist/shared/lib/hooks-client-context.shared-runtime');
    const [{ GraphEditor }, { NexusProvider }, { createNexusClient }] = await Promise.all([
      import('../../../../apps/pwa/src/components/editor/GraphEditor.js'),
      import('../../../../apps/pwa/src/nexus/hooks/use-nexus-context.js'),
      import('../../../../apps/pwa/src/nexus/client.js'),
    ]);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const nexus = createNexusClient({ baseUrl: 'http://sim.invalid', token: 'sim-owner', timeoutMs: 0 });
    editor = createRoot(dom.window.document.getElementById('r'));
    await act(async () => { editor.render(createElement(SearchParamsContext.Provider, { value: url.searchParams }, createElement(NexusProvider, { client: nexus, queryClient }, createElement(GraphEditor)))); });
    const doc = dom.window.document;
    const wait = async (predicate: () => boolean, expected: string) => {
      for (let i = 0; i < 300 && !predicate(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      assert.ok(predicate(), `expected ${expected}; observed ${doc.body.textContent?.slice(-1600)}`);
    };
    await wait(() => doc.querySelectorAll('.react-flow__node').length === stepIds.length, `${stepIds.length} screen cards on canvas`);
    const nodes = [...doc.querySelectorAll('.react-flow__node')] as Element[];
    assert.deepEqual(nodes.map(node => node.getAttribute('data-id')).sort(), [...stepIds].sort(), 'expected one canvas card per screen step');
    for (const node of nodes) assert.match(node.textContent ?? '', /computer-use/, `expected a screen card for ${node.getAttribute('data-id')}, observed ${node.textContent}`);
    assert.ok(requests.some(r => r.method === 'GET' && r.path === `/v1/graphs/author/drafts/${expectedDraft}` && r.status === 200), 'expected draft loaded by daemon route');
    const playButton = () => [...doc.querySelectorAll('button')].find((b: any) => b.textContent?.trim() === 'Play') as HTMLButtonElement | undefined;
    await wait(() => !!playButton(), 'Play button on recorded draft');
    const before = inputCount();
    await act(async () => { playButton()!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    await wait(() => requests.some(r => r.method === 'POST' && r.path.endsWith('/play')), 'Play request to daemon');
    await wait(() => !![...doc.querySelectorAll('[role=status]')].find((n: any) => n.textContent?.includes(' · Step ')), 'named missed step on canvas');
    const played = requests.find(r => r.method === 'POST' && r.path.endsWith('/play'))!;
    assert.equal(played.status, 200, `expected successful Play, observed ${JSON.stringify(played.body)}`);
    assert.equal(played.body?.ok, true);
    assert.ok(played.body?.play?.outputs?.some((output: any) => output.contract === 'computer-use.run@1'), 'expected recorded screen replay from canvas Play');
    assert.equal(played.body?.play?.costUsd, 0, 'expected no Play cost');
    assert.equal(played.body?.play?.llmCalls?.live, 0, 'expected no live model calls during Play');
    const named = played.body?.edges?.repairs?.find((row: any) => stepIds.includes(row.target) && row.suggestion.includes(row.target) && row.suggestion.includes(' · Step '));
    assert.ok(named, 'expected Play to name a recorded step that would miss');
    assert.ok(doc.body.textContent?.includes(named.suggestion), `expected named miss ${named.suggestion} on canvas`);
    assert.equal(inputCount(), before, 'expected zero device input during canvas Play');
  } finally {
    if (editor) await act(async () => editor.unmount());
    if (chat) await act(async () => chat.unmount());
    queryClient?.clear(); dom?.window.close();
    globalThis.fetch = oldFetch;
    for (const key of keys) { const descriptor = prior[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    if (oldDir) setElanousConfigDir(oldDir, oldSource); else resetElanousConfigDir();
    resetUserConfig();
  }
}
