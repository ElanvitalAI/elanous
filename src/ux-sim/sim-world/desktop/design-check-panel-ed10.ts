import { createRequire } from 'node:module';
import { createDesignBoard } from '../../../design/design-model.js';
import { DesignBoardScreen } from '../../../../apps/pwa/src/components/design/DesignBoardScreen.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: unknown) => unknown };
type Node = { type: unknown; props: Record<string, any>; findAll(fn: (node: Node) => boolean): Node[] };
const renderer = requirePwa('react-test-renderer') as { act(fn: () => Promise<void>): Promise<void>; create(el: unknown): { root: Node; unmount(): void } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-CHECK-PANEL-ED10',
  title: 'Check selected frame with independent measurements',
  async run(ctx) {
    const board = createDesignBoard({ id: 'check', projectId: 'project', title: 'Checks', activeDevice: 'web',
      themeTokens: { '--fg': '#777777', '--bg': '#ffffff' },
      frames: [{ id: 'frame', title: 'Screen', stepId: null, device: 'web', width: 100, height: 100, layers: [
        { id: 'text', name: 'Text', kind: 'text', text: 'Example', tokenRefs: { foreground: '--fg', fill: '--bg' }, bounds: { x: 0, y: 0, width: 50, height: 20 } },
        { id: 'button', name: 'Button', kind: 'button', tokenRefs: {}, bounds: { x: 90, y: 0, width: 20, height: 30 } },
      ] }],
    });
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('frame-check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    async function runCase(b: typeof board, compare: boolean) {
      const client = { fetchResponse: async () => Response.json({ ok: true, board: b }) };
      let view!: { root: Node; unmount(): void };
      await renderer.act(async () => { view = renderer.create(createElement(DesignBoardScreen, { id: b.id, client, onOpenFrame: () => {} })); });
      await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const node = (id: string) => view.root.findAll(n => typeof n.type === 'string' && n.props['data-el'] === id)[0];
      if (compare) {
        const input = node('design.compare.import');
        const json = JSON.stringify({ alternatives: [{ label: 'A', design: b }, { label: 'B', design: b }], receipt: { verdict: 'b-better' } });
        await renderer.act(async () => { input.props.onChange({ currentTarget: { files: [{ text: async () => json }], value: '' } }); await new Promise(resolve => setTimeout(resolve, 0)); });
      }
      await renderer.act(async () => { node('design.check.select').props.onChange({ target: { value: 'frame' } }); });
      await renderer.act(async () => { node('design.check.tab').props.onClick(); });
      const content = (id: string) => node(id)?.props.children;
      const text = (id: string) => JSON.stringify(content(id)) ?? '';
      check(compare ? 'contrast warning' : 'unmeasured contrast', text('design.check.contrast').includes(compare ? '1 warnings' : 'Unmeasured'), true);
      check('overflow retained', text('design.check.overflow').includes('1 warnings'), true);
      check('touch retained', text('design.check.touch').includes('1 warnings'), true);
      check('badge', compare ? text('design.check.ab').includes('b-better') : node('design.check.ab') === undefined, true);
      await renderer.act(async () => { view.unmount(); });
    }
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { value: { documentElement: { lang: 'en' } }, configurable: true });
    try {
      await runCase(board, true);
      await runCase({ ...board, themeTokens: {} }, false);
    } finally {
      if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
      else Reflect.deleteProperty(globalThis, 'document');
    }
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
