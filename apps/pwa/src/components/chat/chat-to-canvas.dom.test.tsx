// CANVAS-CHAT-TO-CANVAS — the whole path as a person drives it, in one DOM (jsdom + react-dom), nothing stubbed between
// the chat line and the applied version: the chat runtime's real turn (runChatTurnStreaming → the daemon's
// /v1/prompt/stream → the core `author_weave` tool → the author engine) — only the LLM is the test fake at its boundary —
// → the assistant message rendered by the real ChatMessageView (Weave draft card) → a click on «Open in Weave» → its link
// read by the real GraphEditor (the editor route's search params) → WorkflowsPanel opens the kept draft unapplied → a
// click on Save → the daemon's v2 apply door. The daemon is the real router (routeRequest) over a test-universe root.
// Asserted in the result: no active version before the click, one new version after it, one apply request (none before).
import { afterAll, beforeAll, expect, test } from 'bun:test';
import '@/lib/testing/button-library-first';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { act, createElement, type ReactNode } from 'react';
import type { Root } from 'react-dom/client';
import { QueryClient } from '@tanstack/react-query';
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import { createNexusClient } from '@/nexus/client';
import { DaemonClient } from '@/lib/daemon-client';
import { runChatTurnStreaming } from '@/lib/chat-runtime';
import { routeRequest } from '../../../../../src/nexus/api/http-server';
import { createDevProxyRuntimeRef } from '../../../../../src/nexus/api/admin-dev-proxy';
import { DaemonSessionHistory } from '../../../../../src/boot/daemon-runtime';
import { toolSurface } from '../../../../../src/boot/daemon-tools/index';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../../../src/elanous-config-dir';
import { getActiveGraphVersion } from '../../../../../src/graph-runner/graph-publish';
import { readFixture } from '../../../../../src/graph-v2/author/scenarios';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const DAEMON = 'http://daemon.chat-to-canvas.test';
const TOKEN = 'chat-to-canvas-owner';
const LINE = '텔레그램 링크 요약해서 슬랙으로 보내는 위브 만들어 줘';
const REQUEST = '텔레그램 링크를 요약해서 슬랙에';
const GRAPH = 'telegram-link-to-slack';
const ENV_KEYS = ['ELANOUS_TEST_FAKE_LLM', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES', 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL'] as const;
const DOM_KEYS = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'ResizeObserver', 'DOMMatrixReadOnly', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;

let root = '';
let priorConfig: string | undefined;
const savedEnv: Record<string, string | undefined> = {};
const savedDom = Object.fromEntries(DOM_KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
const originalFetch = globalThis.fetch;
let applyRequests = 0;
let createRoot!: typeof import('react-dom/client').createRoot;
let ChatMessageView!: typeof import('./ChatMessage').ChatMessageView;
let GraphEditor!: typeof import('@/components/editor/GraphEditor').GraphEditor;

beforeAll(async () => {
  // react-dom decides «is there a DOM» when it loads: load it (and the screens) once, after the DOM globals exist.
  installDom('http://localhost/');
  ({ createRoot } = await import('react-dom/client'));
  ({ ChatMessageView } = await import('./ChatMessage'));
  ({ GraphEditor } = await import('@/components/editor/GraphEditor'));
  root = mkdtempSync(join(tmpdir(), 'chat-to-canvas-dom-'));
  // The canvas door (v2 read · apply) takes the operator gate of «run»: the owner's own daemon has the operator area on.
  writeFileSync(join(root, 'config.json'), JSON.stringify({ operator: { enabled: true } }));
  priorConfig = getElanousConfigDirOverride();
  setElanousConfigDir(root);
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  // The LLM boundary (test fake): the chat turn calls `author_weave` for a line that asks for a Weave; the author
  // engine's own LLM call answers with the scenario fixture. Everything between the line and the version is real.
  process.env.ELANOUS_TEST_FAKE_LLM = '1';
  process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER = '1';
  process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = `\`\`\`yaml\n${readFixture(`${GRAPH}.yaml`)}\`\`\``;
  delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES;
  process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: '위브 만들어', name: 'author_weave', args: { request: REQUEST } });
  const opts = { metaApi: { history: new DaemonSessionHistory({ diskDir: join(root, 'sessions') }), bearerToken: TOKEN, toolCwd: root, toolSurface: toolSurface('chat') } } as never;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(DAEMON)) return originalFetch(input, init);
    const request = input instanceof Request ? input : new Request(url, init);
    if (request.method === 'POST' && new URL(url).pathname === `/v1/graphs/${GRAPH}/v2/apply`) applyRequests++;
    return (await routeRequest(request, opts, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, createDevProxyRuntimeRef()))
      ?? new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  }) as typeof fetch;
}, 60_000);

afterAll(() => {
  globalThis.fetch = originalFetch;
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  if (priorConfig) setElanousConfigDir(priorConfig); else resetElanousConfigDir();
  for (const k of DOM_KEYS) { const d = savedDom[k]; if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; }
  rmSync(root, { recursive: true, force: true });
});

function installDom(url: string): JSDOM {
  const dom = new JSDOM('<!doctype html><html><body><div id="r"></div></body></html>', { url, pretendToBeVisual: true });
  const win = dom.window as unknown as Record<string, unknown>;
  // React Flow measures its nodes (the recipe in its testing guide): sized elements, a ResizeObserver that reports once,
  // DOMMatrixReadOnly for the zoom. Without sizes every node stays «unmeasured» and the flow re-renders forever.
  class ResizeObserverStub {
    constructor(private readonly callback: (entries: unknown[], observer: unknown) => void) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 1200, height: 800 } }], this); }
    unobserve() {}
    disconnect() {}
  }
  class DOMMatrixStub { m22: number; constructor(transform?: string) { const scale = /scale\(([\d.]+)\)/.exec(transform ?? '')?.[1]; this.m22 = scale ? Number(scale) : 1; } }
  const proto = (dom.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype;
  Object.defineProperties(proto, {
    offsetHeight: { configurable: true, get() { return 60; } },
    offsetWidth: { configurable: true, get() { return 200; } },
  });
  const svg = (dom.window as unknown as { SVGElement: { prototype: object } }).SVGElement.prototype as { getBBox?: () => unknown };
  svg.getBBox = () => ({ x: 0, y: 0, width: 200, height: 60 });
  (win as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;
  (win as { DOMMatrixReadOnly?: unknown }).DOMMatrixReadOnly = DOMMatrixStub;
  (win as { matchMedia?: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  for (const k of DOM_KEYS) {
    const value = k === 'window' ? dom.window : k === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : win[k];
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
  }
  return dom;
}

async function mount(dom: JSDOM, node: ReactNode): Promise<Root> {
  const r = createRoot(dom.window.document.getElementById('r')!);
  await act(async () => { r.render(node); });
  return r;
}

const settle = async (dom: JSDOM, until: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !until(); i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  if (!until()) throw new Error(`timed out: ${label} · ${dom.window.document.body.textContent?.slice(-1500)}`);
};

test('a chat line → Weave card → «Open in Weave» click → canvas → Save click = the only apply (none before · one version after)', async () => {
  // 1) The chat entry: the same runtime ChatPanel uses, over the daemon's prompt stream.
  const chat = await runChatTurnStreaming(LINE, {
    client: new DaemonClient({ baseUrl: DAEMON, token: TOKEN, provider: '' }), sessionId: 'chat-to-canvas-dom', provider: '', setSessionId: () => {},
  } as never);
  const kinds = (chat.message.blocks ?? []).map((b) => b.kind);
  expect(kinds).toContain('tool_use');
  expect(kinds).toContain('weave_draft');
  expect(getActiveGraphVersion(GRAPH, root)).toBeNull();

  // 2) The assistant message as the chat shows it, and a person's click on «Open in Weave».
  const chatDom = installDom('http://localhost/app/chat/');
  const nexus = createNexusClient({ baseUrl: DAEMON, token: TOKEN, timeoutMs: 0 });
  const chatRoot = await mount(chatDom, createElement(ChatMessageView, { message: chat.message }));
  const doc = chatDom.window.document;
  const card = doc.querySelector('[data-elanous-weave-draft-card]')!;
  expect(card.getAttribute('data-status')).toBe('ready');
  expect(card.querySelector('[data-weave-node-count]')?.getAttribute('data-weave-node-count')).toBe('5');
  expect([...card.querySelectorAll('[data-weave-check][data-pass="true"]')]).toHaveLength(5);
  const open = card.querySelector<HTMLAnchorElement>('[data-weave-open]')!;
  let navigatedTo = '';
  open.addEventListener('click', (event) => { event.preventDefault(); navigatedTo = open.href; });
  await act(async () => { open.dispatchEvent(new chatDom.window.MouseEvent('click', { bubbles: true, cancelable: true })); });
  expect(navigatedTo).toContain('weaveDraft=');
  await act(async () => { chatRoot.unmount(); });

  // 3) The editor route opens at that address: GraphEditor reads its search params → WorkflowsPanel opens the draft.
  const editorDom = installDom(navigatedTo);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const params = new URL(navigatedTo).searchParams;
  const editorRoot = await mount(editorDom, createElement(SearchParamsContext.Provider, { value: params },
    createElement(NexusProvider, { client: nexus, queryClient }, createElement(GraphEditor))));
  const edoc = editorDom.window.document;
  const draftHeader = () => edoc.querySelector('[aria-label="Draft of graph.yaml v2"]');
  await settle(editorDom, () => !!draftHeader()?.textContent?.includes(GRAPH), 'the chat draft opened on the canvas');
  expect(edoc.querySelector('[data-weave-chat-draft]')?.textContent).toContain(REQUEST);
  expect(draftHeader()!.textContent).toContain('not applied yet');
  expect(applyRequests).toBe(0);
  expect(getActiveGraphVersion(GRAPH, root)).toBeNull();

  // 4) A person's click on Save — the only way the draft becomes a version.
  const save = [...edoc.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Save' && !b.closest('.hidden'))!; // the shared canvas behind the list has one too
  expect(save.disabled).toBe(false);
  await act(async () => { save.dispatchEvent(new editorDom.window.MouseEvent('click', { bubbles: true, cancelable: true })); });
  await settle(editorDom, () => getActiveGraphVersion(GRAPH, root) !== null, 'apply after the Save click');
  expect(applyRequests).toBe(1);
  const active = getActiveGraphVersion(GRAPH, root)!;
  await settle(editorDom, () => !!draftHeader()?.textContent?.includes(active.activeVersion.slice(0, 12)), 'the header shows the new version');
  await act(async () => { editorRoot.unmount(); });
  queryClient.clear();
}, 60_000);
