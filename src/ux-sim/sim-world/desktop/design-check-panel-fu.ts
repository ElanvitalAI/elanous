import { createRequire } from 'node:module';
import { createDesignBoard } from '../../../design/design-model.js';
import { DesignBoardScreen } from '../../../../apps/pwa/src/components/design/DesignBoardScreen.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: unknown) => unknown };
type Node = { type: unknown; props: Record<string, any>; findAll(fn: (node: Node) => boolean): Node[] };
const renderer = requirePwa('react-test-renderer') as { act(fn: () => Promise<void>): Promise<void>; create(el: unknown): { root: Node; unmount(): void } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-CHECK-PANEL-FU',
  title: 'Nested frame checks follow the page language',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('frame-check', { name, actual, expected });
      if (actual !== expected) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    const board = createDesignBoard({ id: 'check', projectId: 'project', title: 'Checks', activeDevice: 'web', themeTokens: {}, frames: [
      { id: 'inside', title: 'Inside', stepId: null, device: 'web', width: 100, height: 100, layers: [
        { id: 'parent', name: 'Parent', kind: 'container', tokenRefs: {}, bounds: { x: 60, y: 10, width: 30, height: 50 }, children: [
          { id: 'child', name: 'Child', kind: 'container', tokenRefs: {}, bounds: { x: 10, y: 5, width: 20, height: 20 } },
        ] },
      ] },
      { id: 'outside', title: 'Outside', stepId: null, device: 'web', width: 100, height: 100, layers: [
        { id: 'parent2', name: 'Parent', kind: 'container', tokenRefs: {}, bounds: { x: 60, y: 10, width: 30, height: 50 }, children: [
          { id: 'child2', name: 'Child', kind: 'container', tokenRefs: {}, bounds: { x: 25, y: 5, width: 20, height: 20 } },
        ] },
      ] },
      { id: 'empty', title: 'Empty', stepId: null, device: 'web', width: 100, height: 100, layers: [] },
    ] });
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { value: { documentElement: { lang: 'ko' } }, configurable: true });
    let view: { root: Node; unmount(): void } | undefined;
    try {
      const client = { fetchResponse: async () => Response.json({ ok: true, board }) };
      await renderer.act(async () => { view = renderer.create(createElement(DesignBoardScreen, { id: board.id, client, onOpenFrame: () => {} })); });
      await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const node = (id: string) => view!.root.findAll(n => typeof n.type === 'string' && n.props['data-el'] === id)[0];
      const text = (id: string) => JSON.stringify(node(id)?.props.children) ?? '';
      await renderer.act(async () => { node('design.check.select').props.onChange({ target: { value: 'inside' } }); node('design.check.tab').props.onClick(); });
      check('Korean panel title', node('design.check.frame').props['aria-label'], '프레임 점검');
      check('inside overflow', text('design.check.overflow').includes('경고 0개'), true);
      check('Korean overflow label', text('design.check.overflow').includes('영역 벗어남'), true);
      await renderer.act(async () => { node('design.check.select').props.onChange({ target: { value: 'outside' } }); });
      check('outside overflow', text('design.check.overflow').includes('경고 1개'), true);
      await renderer.act(async () => { node('design.check.select').props.onChange({ target: { value: 'empty' } }); });
      check('nothing to measure explains why', text('design.check.overflow').includes('측정할 대상이 없거나 필요한 정보가 없습니다.'), true);
    } finally {
      if (view) await renderer.act(async () => { view!.unmount(); });
      if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
      else Reflect.deleteProperty(globalThis, 'document');
    }
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
