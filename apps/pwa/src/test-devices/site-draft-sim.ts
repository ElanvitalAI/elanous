import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { JSDOM } from 'jsdom';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { DesignCanvasEditor } from '../components/design/DesignCanvasEditor';
import { createDesignBoard } from '../../../../src/design/design-model';
import { createDesignStore } from '../../../../src/design/design-store';
import { handleDesignBoards } from '../../../../src/nexus/api/design-boards';
import { createDesktopBrowserBridge } from '../lib/design/desktop-browser-bridge';
import { DesignBrowserLink } from '../../../../src/design/desktop-browser-link';
import { rig } from '../../../../src/ux-sim/sim-world/desktop/fake-desktop-browser';

export async function runSiteDraftScene(home: string, edge: string): Promise<void> {
  const facts = parse(readFileSync(new URL('../../../../src/ux-sim/worlds/design-site-draft.yaml', import.meta.url), 'utf8')) as { url: string };
  const ui = parseHTML('<html><body><div id="root"></div></body></html>');
  const site = new JSDOM('<html><head></head><body><button data-el="submit" style="background: red !important">Send</button></body></html>', { url: facts.url, runScripts: 'outside-only' });
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const globals = globalThis as unknown as Record<string, unknown>;
  const previous = Object.fromEntries(keys.map(k => [k, globals[k]]));
  Object.assign(globals, { window: ui.window, document: ui.document, navigator: ui.window.navigator, HTMLElement: ui.window.HTMLElement, Node: ui.window.Node, Event: ui.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  const root = (await import('react-dom/client')).createRoot(ui.document.getElementById('root')!);
  const { pane, views } = rig(join(home, 'browser'));
  pane.show(false);
  const wc = views[1]!.webContents;
  wc.url = facts.url;
  let release: (() => void) | undefined;
  wc.executeJavaScript = async code => {
    if (edge === 'stale' && code.includes('const preview =') && !code.includes('if (null === null)')) await new Promise<void>(resolve => { release = resolve; });
    return site.window.eval(code) === true;
  };
  const listeners = new Map<string, (event: { detail: unknown }) => void>();
  const link = new DesignBrowserLink({ pane: () => pane, appPage: () => ({ executeJavaScript: async code => {
    new Function('window', 'CustomEvent', code)({ dispatchEvent: (event: { type: string; detail: unknown }) => listeners.get(event.type)?.(event) }, class { constructor(readonly type: string, readonly detailArg: { detail: unknown }) {} get detail() { return this.detailArg.detail; } });
  } }) });
  const bridge = createDesktopBrowserBridge({ addEventListener: (t, l) => { listeners.set(t, l); }, removeEventListener: t => { listeners.delete(t); }, say: line => { link.handleConsole(line); }, watchRect: () => () => {} });
  const board = createDesignBoard({ id: 'site', projectId: 'project', title: 'Site', updatedAt: '2026-12-21T00:00:00Z', themeTokens: { '--accent': '#0000FF', '--green': '#00FF00' }, frames: [{ id: 'frame', title: 'Page', stepId: null, device: 'web', width: 900, height: 700, layers: [{ id: 'button', kind: 'button', name: 'Send', dataEl: 'submit', tokenRefs: {}, pickedFrom: { selector: '[data-el="submit"]', url: facts.url }, source: { file: 'site.css', selector: '.submit' } }] }] });
  createDesignStore({ projectRoot: home }).saveBoard(board);
  const css = '.submit { background: red; }\n';
  writeFileSync(join(home, 'site.css'), css);
  let drafts = 0;
  const check = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
  const color = () => site.window.document.querySelector('button')!.style.background;
  const client = { fetchResponse: async (path: string, init?: RequestInit) => {
    check(color() === 'rgb(0, 0, 255)', 'Draft requested before the browser rendered the canvas change');
    drafts++;
    return (await handleDesignBoards(new Request(new URL(path, facts.url), init), path, { resolveRepository: () => ({ repoRoot: home, repoSource: 'config' }) }))!;
  } };
  const q = (key: string) => ui.document.querySelector(`[data-el="${key}"]`) as HTMLElement;
  const click = async (key: string) => act(async () => { q(key).dispatchEvent(new ui.window.Event('click', { bubbles: true })); });
  const edit = async (value: string) => act(async () => {
    const input = q('design.canvas.prop.fill') as HTMLInputElement;
    input.value = value;
    input.closest('form')!.dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
  });
  try {
    await act(async () => root.render(createElement(DesignCanvasEditor, { board, frameId: 'frame', onSave() {}, applyClient: client, browser: bridge, storage: { getItem: () => 'split', setItem() {} } })));
    await edit('--accent');
    if (edge === 'missing') site.window.document.querySelector('button')!.remove();
    await click('design.canvas.apply.preview');
    if (edge === 'stale') {
      check(release, 'Preview did not reach the browser');
      await edit('--green');
      await act(async () => { release!(); });
    }
    if (edge === 'happy') {
      check(drafts === 1, 'Expected exactly one draft');
      check(q('design.canvas.apply.confirm')?.textContent?.includes('background: #0000FF'), 'Draft does not contain the canvas style');
      check(color() === 'rgb(0, 0, 255)', 'Browser preview missing');
    } else {
      check(drafts === 0 && !q('design.canvas.apply.confirm'), 'An unavailable or stale preview produced a draft');
      if (edge === 'missing') check(ui.document.body.textContent?.includes('Browser preview unavailable'), 'No recovery message');
    }
    check(readFileSync(join(home, 'site.css'), 'utf8') === css, 'Draft wrote the site stylesheet');
  } finally {
    await act(async () => { root.unmount(); bridge.dispose(); });
    await pane.previewDesignStyles(null, {});
    if (edge === 'happy') check(color() === 'red', 'Leaving the canvas did not restore the site');
    site.window.close();
    for (const key of keys) { if (previous[key] === undefined) delete globals[key]; else globals[key] = previous[key]; }
  }
}
