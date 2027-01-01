import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
const pwaDir = resolve(import.meta.dir, '../../../../apps/pwa');
const requirePwa = createRequire(resolve(pwaDir, 'package.json'));
const { DesktopHome } = requirePwa(resolve(pwaDir, 'src/components/home/DesktopHome.tsx')) as { DesktopHome: unknown };
const { takeHomeChatSubmit } = requirePwa(resolve(pwaDir, 'src/lib/home-chat-submit.ts')) as { takeHomeChatSubmit(id: string, projectId: string | null): string | undefined };
const ProjectPage = (requirePwa(resolve(pwaDir, 'src/app/project/page.tsx')) as { default: unknown }).default;
const { DaemonContext } = requirePwa(resolve(pwaDir, 'src/components/providers/DaemonProvider.tsx')) as { DaemonContext: { Provider: unknown } };
const React = requirePwa('react') as { act(callback: () => void | Promise<void>): Promise<void>; createElement(type: unknown, props?: unknown, ...children: unknown[]): unknown };
const { createRoot } = requirePwa('react-dom/client') as { createRoot(host: Element): { render(element: unknown): void; unmount(): void } };

export async function observeDesktopHome(home: unknown, projectFile?: string) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' });
  dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
  const routes: { input: string; route: string | null; payload: string | null }[] = [];
  const destinations: string[] = [];
  const window = new Proxy(dom.window, {
    get(target, key) {
      if (key === 'location') return { search: '?id=alpha', hash: dom.window.location.hash, assign: (url: string) => destinations.push(url) };
      return Reflect.get(target, key, target);
    },
  });
  const names = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const descriptors = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  Object.assign(globalThis, { window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  const client = { fetchJson: async (path: string) => {
    if (path === '/v1/desktop/home') return home;
    if (path === '/v1/usage') return { ok: true, rows: [] };
    if (path === '/v1/projects') return { projects: [{ id: 'alpha', name: 'Alpha' }] };
    if (path === '/v1/sessions/store') return { sessions: [] };
    throw new Error(`unexpected home request: ${path}`);
  }, fetchResponse: async (path: string) => {
    if (path === '/v1/projects') return Response.json({ projects: [{ id: 'alpha', name: 'Alpha' }] });
    if (path === '/v1/projects/alpha/knowledge' && projectFile) return Response.json(JSON.parse(readFileSync(projectFile, 'utf8')));
    throw new Error(`unexpected project request: ${path}`);
  } };
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  try {
    const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
    await React.act(async () => root.render(React.createElement(DaemonContext.Provider, { value: value as never }, React.createElement(DesktopHome))));
    const sections = Array.from(dom.window.document.querySelectorAll('section')).map(section => ({ label: section.getAttribute('aria-label'), text: section.textContent ?? '' }));
    for (const input of ['Hello there', 'Open https://example.com in the browser', 'Run pwd in the terminal', 'Work on project alpha']) {
      await React.act(async () => root.render(null));
      await React.act(async () => root.render(React.createElement(DaemonContext.Provider, { value: value as never }, React.createElement(DesktopHome))));
      const textarea = dom.window.document.querySelector('textarea');
      const send = dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
      if (!textarea || !send) throw new Error('Desktop Home composer is missing');
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, input);
      const propKey = Object.keys(textarea).find(key => key.startsWith('__reactProps$'));
      if (!propKey) throw new Error('Desktop Home input handler is missing');
      const props = (textarea as unknown as Record<string, { onChange(event: { target: HTMLTextAreaElement }): void }>)[propKey]!;
      await React.act(async () => props.onChange({ target: textarea }));
      destinations.length = 0;
      dom.window.sessionStorage.removeItem('elanous.pwa.sharePrefill');
      await React.act(async () => { send.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); });
      const route = destinations[0] ?? null;
      const destination = route ? new URL(route, 'http://localhost') : null;
      const id = destination?.searchParams.get('homeSend');
      const payload = id ? takeHomeChatSubmit(id, destination?.searchParams.get('project') ?? null) ?? null : null;
      routes.push({ input, route, payload });
    }
    let projectBefore: string | undefined;
    let projectAfter: string | undefined;
    if (projectFile) {
      await React.act(async () => root.render(React.createElement(DaemonContext.Provider, { value: value as never }, React.createElement(ProjectPage))));
      projectBefore = host.textContent ?? '';
      const state = JSON.parse(readFileSync(projectFile, 'utf8')) as { tasks: { id: string; status: string }[] };
      state.tasks[0]!.status = 'complete';
      writeFileSync(projectFile, JSON.stringify(state));
      await React.act(async () => {
        dom.window.dispatchEvent(new dom.window.Event('focus'));
        dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
      });
      projectAfter = host.textContent ?? '';
    }
    return { sections, routes, projectBefore, projectAfter };
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    names.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
}
