// A part of STUDIO-SWITCHER: the studio list opens each studio in its own window, the conversation under it stays, and «Basic» goes back
// to the chat. Nothing applies a studio's own menu or look to this window yet, or puts it back, so that part of the promise stays open.
// Only the desktop's answer is made up: the studio address of the server, the list and the way a window is asked for are the shipped ones.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { StudioSwitcher } from '../../../../apps/pwa/src/components/shell/StudioSwitcher.js';
import { FEATURE_CLOSED_EVENT, parseFeatureOpenLine } from '../../../maturity/desktop-features.js';
import { handleStudiosGet } from '../../../nexus/api/plugins-market.js';
import type { SimWorldScenario } from '../types.js';

interface Found { props: Record<string, any> }
interface Tree { root: { findByType(type: string): Found; findByProps(props: Record<string, unknown>): Found; findAllByProps(props: Record<string, unknown>): Found[] }; toJSON(): unknown; unmount(): void }
const requirePage = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePage('react') as { createElement: (...args: unknown[]) => unknown };
const { act, create } = requirePage('react-test-renderer') as { act: (fn: () => void | Promise<void>) => Promise<void>; create: (element: unknown) => Tree };
const { AppRouterContext } = requirePage('next/dist/shared/lib/app-router-context.shared-runtime') as { AppRouterContext: { Provider: unknown } };
const { PathnameContext } = requirePage('next/dist/shared/lib/hooks-client-context.shared-runtime') as { PathnameContext: { Provider: unknown } };

const studio = (id: string, name: string, tool: string) => ({ id, name: { en: name }, packs: [], look: { theme: id, icon: id }, home: 'chat',
  menu: [{ id: 'chat', label: { en: 'Chat' }, open: 'chat' }], elans: [tool], weaves: [], access: { mode: 'free' } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-LIST-OPENS-EACH-STUDIO',
  title: 'The studio list opens each studio, keeps the conversation and goes back to the chat',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'studios');
    const write = (id: string, value: unknown) => { mkdirSync(join(root, id), { recursive: true }); writeFileSync(join(root, id, 'plugin.json'), JSON.stringify({ id, studio: value })); };
    write('personal', studio('personal', 'Personal', 'conversation-tool'));
    write('atelier', studio('atelier', 'Atelier', 'storyboard-tool'));
    write('broken', { ...studio('broken', 'Broken', 'x'), menu: [{ id: 'bad', label: 'wrong shape', open: 7 }] });
    const client = { fetchResponse: async (path: string) => handleStudiosGet(new Request(`http://localhost${path}`, { headers: { authorization: 'Bearer sample' } }),
      { bearerToken: 'sample' }, ctx.universeRoot, [root]) };

    const page = new EventTarget();
    const opened: string[] = [], went: string[] = [], sides: unknown[] = [];
    page.addEventListener('elanous:select-desktop-mode', event => sides.push((event as CustomEvent).detail));
    const own = { info: console.info, error: console.error, window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
      agent: Object.getOwnPropertyDescriptor(navigator, 'userAgent'), act: Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT') };
    const back = (target: object, key: string, value: PropertyDescriptor | undefined) => { if (value) Object.defineProperty(target, key, value); else Reflect.deleteProperty(target, key); };
    let tree: Tree | undefined;
    try {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
      Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 Electron/31.0.0' });
      console.error = (...args: unknown[]) => { if (!String(args[0]).includes('react-test-renderer is deprecated')) own.error(...args); };
      console.info = (line: string) => { // the desktop: it opens the window that is asked for
        const asked = parseFeatureOpenLine(line);
        if (!asked) return;
        opened.push(asked.feature);
        page.dispatchEvent(new CustomEvent(FEATURE_CLOSED_EVENT, { detail: { n: asked.n, result: { ok: true } } }));
      };
      await act(async () => {
        tree = create(createElement(AppRouterContext.Provider, { value: { push: (route: string) => went.push(route) } },
          createElement(PathnameContext.Provider, { value: '/chat/' },
            createElement(DaemonContext.Provider, { value: { client } },
              createElement('main', null, createElement('p', { 'data-message': 'person' }, 'Keep this conversation'), createElement(StudioSwitcher))))));
      });
      const shown = () => JSON.stringify(tree!.toJSON());
      const names = tree!.root.findAllByProps({ type: 'button' }).map(button => button.props['data-studio']).filter(Boolean);
      ctx.recorder.event('studios.listed', { names });
      assert.deepEqual([...names].sort(), ['atelier', 'basic', 'personal'], 'the list must hold each valid studio of the server once');
      assert.doesNotMatch(shown(), /conversation-tool|storyboard-tool|Broken/u, 'a broken studio or an inner tool name is on the list');
      const message = tree!.root.findByProps({ 'data-message': 'person' });
      for (const id of ['personal', 'atelier', 'personal', 'basic']) {
        await act(async () => { await tree!.root.findByProps({ 'data-studio': id }).props.onClick(); });
        assert.equal(tree!.root.findByProps({ 'data-message': 'person' }), message, `the conversation was built again after ${id}`);
        assert.equal(tree!.root.findAllByProps({ role: 'alert' }).length, 0, `${id} gave an error: ${shown()}`);
      }
      ctx.recorder.event('studios.pressed', { opened, sides, went });
      assert.deepEqual(opened, ['personal', 'atelier', 'personal'], 'each studio opens in its own window');
      assert.deepEqual(sides, ['chat'], '«Basic» must go back to the chat');
      assert.deepEqual(went, [], 'the page with the conversation must not be left');
      return { ok: true };
    } finally {
      if (tree) await act(async () => tree!.unmount());
      console.info = own.info; console.error = own.error;
      back(globalThis, 'window', own.window); back(navigator, 'userAgent', own.agent); back(globalThis, 'IS_REACT_ACT_ENVIRONMENT', own.act);
    }
  },
}];
