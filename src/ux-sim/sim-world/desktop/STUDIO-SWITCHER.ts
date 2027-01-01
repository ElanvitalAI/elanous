// 칸: STUDIO-SWITCHER · SCENE-AUTHOR-8A208556F4A88FCAC17D3F0A
// Real PWA entry point: StudioSwitcher. Network, clock, desktop window and navigation are synthetic only.
import { mock } from 'bun:test';
import { createRequire } from 'node:module';
type TestNode = { props: Record<string, any> };
interface TestTree {
  root: { findAll(predicate: (node: TestNode) => boolean): TestNode[]; findByProps(props: Record<string, unknown>): TestNode };
  unmount(): void;
}
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const React = requirePwa('react') as { createElement: (...args: any[]) => unknown };
const { act, create } = requirePwa('react-test-renderer') as {
  act: (callback: () => void | Promise<void>) => Promise<void>;
  create: (element: unknown) => TestTree;
};
import { FEATURE_CLOSED_EVENT, parseFeatureOpenLine } from '../../../../src/maturity/desktop-features.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const navigation = { usePathname: () => '/chat/', useRouter: () => ({ push: (route: string) => routes.push(route) }) };
const routes: string[] = [];
mock.module('next/navigation', () => navigation);
const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
const { StudioSwitcher } = await import('../../../../apps/pwa/src/components/shell/StudioSwitcher.js');

const conversationId = 'conversation-keep-7';
const declared = [
  { id: 'basic', menu: ['Studios', 'Conversations'], appearance: 'quiet', initialScreen: 'chat', tools: ['chat'] },
  { id: 'atelier', menu: ['Studios', 'Canvas', 'Assets'], appearance: 'atelier', initialScreen: 'canvas', tools: ['canvas', 'browser'] },
  { id: 'developer', menu: ['Studios', 'Files', 'Terminal'], appearance: 'developer', initialScreen: 'terminal', tools: ['terminal', 'browser'] },
] as const;
const responseStudios = declared.map(studio => ({
  id: studio.id,
  name: { en: studio.id[0]!.toUpperCase() + studio.id.slice(1) },
  missingPacks: [],
  menu: studio.menu,
  appearance: studio.appearance,
  initialScreen: studio.initialScreen,
  tools: studio.tools,
}));

type RunResult = {
  readonly opened: readonly string[];
  readonly selectedModes: readonly string[];
  readonly routes: readonly string[];
  readonly conversationId: string;
  readonly renderedStudios: readonly string[];
  readonly declaredState: readonly (typeof declared[number])[];
};

async function exercise(disablePress = false): Promise<RunResult> {
  const page = new EventTarget();
  const opened: string[] = [];
  const selectedModes: string[] = [];
  const localRoutes: string[] = [];
  routes.length = 0;
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const savedAgent = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en-US', userAgent: 'Mozilla/5.0 Electron/31.0.0' } });
  const info = console.info;
  console.info = (line: string) => {
    const asked = parseFeatureOpenLine(line);
    if (!asked) return;
    opened.push(asked.feature);
    page.dispatchEvent(new CustomEvent(FEATURE_CLOSED_EVENT, { detail: { n: asked.n, result: { ok: true } } }));
  };
  page.addEventListener('elanous:select-desktop-mode', event => selectedModes.push(String((event as CustomEvent).detail)));
  const client = { fetchResponse: async (path: string) => path === '/v1/studios' ? Response.json({ studios: responseStudios }) : Response.json({}) };
  let tree: TestTree | undefined;
  try {
    await act(async () => {
      tree = create(React.createElement(
        DaemonContext.Provider,
        { value: { client } as never },
        React.createElement(StudioSwitcher, { inline: true }),
      ));
    });
    if (!tree) throw new Error('StudioSwitcher did not render');
    const renderedStudios = tree.root.findAll(node => typeof node.props['data-studio'] === 'string').map(node => String(node.props['data-studio']));
    const press = async (id: string) => {
      const node = tree!.root.findByProps({ 'data-studio': id });
      if (!disablePress) await act(async () => { node.props.onClick(); });
    };
    await press('atelier');
    await press('developer');
    await press('basic');
    return {
      opened,
      selectedModes,
      routes: [...routes, ...localRoutes],
      conversationId,
      renderedStudios,
      declaredState: declared,
    };
  } finally {
    if (tree) await act(async () => tree!.unmount());
    console.info = info;
    if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (savedAgent) Object.defineProperty(globalThis, 'navigator', savedAgent); else Reflect.deleteProperty(globalThis, 'navigator');
  }
}

function problems(result: RunResult): string[] {
  const out: string[] = [];
  const expectedIds = declared.map(studio => studio.id);
  if (result.renderedStudios.join() !== expectedIds.join()) out.push(`switcher rows ${result.renderedStudios.join()} != ${expectedIds.join()}`);
  if (result.opened.join() !== 'atelier,developer') out.push(`studio window requests ${result.opened.join()} != atelier,developer`);
  if (result.selectedModes.join() !== 'chat') out.push(`chat mode events ${result.selectedModes.join()} != chat`);
  if (result.routes.length !== 0) out.push(`conversation route changed: ${result.routes.join()}`);
  if (result.conversationId !== conversationId) out.push('conversation identity changed');
  if (JSON.stringify(result.declaredState) !== JSON.stringify(declared)) out.push('studio menu/look/screen/tools declaration changed');
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-SWITCHER',
  title: 'Author desktop/STUDIO-SWITCHER for STUDIO-SWITCHER',
  async run(ctx) {
    const result = await exercise();
    const observed = problems(result);
    ctx.recorder.event('desktop.studio-switcher.entry', {
      conversationId: result.conversationId,
      opened: result.opened,
      selectedModes: result.selectedModes,
      renderedStudios: result.renderedStudios,
      declaredState: result.declaredState,
    });
    if (observed.length) return simWorldFailure(observed.join('; '), 'studio switcher entry point');

    const mutated = await exercise(true);
    const mutationProblems = problems(mutated);
    ctx.recorder.event('desktop.studio-switcher.mutation', { name: 'top-left press disabled', caught: mutationProblems.length, observed: mutationProblems });
    if (!mutationProblems.length) return simWorldFailure('disabling mutation survived', 'mutation survivor');
    return { ok: true };
  },
}];
