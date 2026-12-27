import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createDesignBoard, DESIGN_DEVICE_SPECS } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { resolveLayerVisual } from '../../../design/layer-style-edit.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { desktopRailRows, desktopRailTarget, parseDesktopMenuTree } from '../../../maturity/desktop-menu-tree.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type Node = { type: unknown; props: Record<string, any>; findAll(pred: (n: Node) => boolean): Node[] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PALETTE-ED4-SCREEN',
  title: 'Choose and apply a palette to a design board',
  async run(ctx) {
    const root = join(ctx.universeRoot, `palette-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const store = createDesignStore({ projectRoot: root });
    const board = createDesignBoard({ id: 'palette-board', projectId: 'project', title: 'Palette board', themeTokens: { '--bg': '#000000' }, frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'desktop', width: DESIGN_DEVICE_SPECS.desktop.width, height: DESIGN_DEVICE_SPECS.desktop.height, layers: [{ id: 'layer', name: 'Layer', kind: 'container', dataEl: 'palette.layer', tokenRefs: { fill: '--bg' } }] }] });
    store.saveBoard(board);
    const deps = { resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }) };
    const client = { fetchResponse: (path: string, init?: RequestInit) => handleDesignBoards(new Request(new URL(path, 'file:///'), init), path.split('?')[0]!, deps) };
    const { createElement } = requirePwa('react');
    const renderer = requirePwa('react-test-renderer') as { act(fn: () => Promise<void>): Promise<void>; create(el: unknown): { root: Node; unmount(): void } };
    const { DesignHomeView } = await import('../../../../apps/pwa/src/components/design/DesignHome.js');
    const { DesignBoardScreen } = await import('../../../../apps/pwa/src/components/design/DesignBoardScreen.js');
    const menu = parseDesktopMenuTree(parse(readFileSync(new URL('../../../../graphs/policies/desktop-menu-tree.yaml', import.meta.url), 'utf8')));
    const rows = desktopRailRows(menu, { advanced: false });
    const rail = [...rows.top, ...rows.bottom].find(r => r.entry.label === 'Design');
    assert.deepEqual(rail && desktopRailTarget(rail.entry), { kind: 'link', href: '/design' });
    let home!: { root: Node; unmount(): void };
    await renderer.act(async () => { home = renderer.create(createElement(DesignHomeView, { boards: [{ id: board.id, title: board.title, device: 'desktop', frameCount: 1, stepCount: 0, updatedAt: board.updatedAt }], reason: null })); });
    const find = (view: { root: Node }, id: string) => view.root.findAll(n => typeof n.type === 'string' && n.props['data-el'] === id)[0];
    const link = find(home, 'design.home.palette.palette-board');
    assert.equal(link?.props.href, '/design/board?id=palette-board#palette');
    await renderer.act(async () => home.unmount());
    let view!: { root: Node; unmount(): void };
    const previousDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { documentElement: { lang: 'en' } };
    try {
      await renderer.act(async () => { view = renderer.create(createElement(DesignBoardScreen, { id: board.id, client, onOpenFrame: () => {} })); });
      for (let i = 0; i < 3; i++) await renderer.act(async () => { await new Promise(r => setTimeout(r, 0)); });
      assert.ok(find(view, 'design.palette'));
      assert.equal(find(view, 'design.check.tab')?.props.children, 'Check', 'board checks use the browser document language');
      await renderer.act(async () => { find(view, 'design.palette.bundle').props.onChange({ target: { value: 'Night' } }); });
      assert.equal(find(view, 'design.palette.roles').findAll(n => n.type === 'dd')[0]?.props.children, '#171923');
      await renderer.act(async () => { find(view, 'design.palette.hex').props.onChange({ target: { value: '#ffffff, #ffffff, #ffffff, #cccccc, #ff0000' } }); });
      const roleRows = find(view, 'design.palette.roles').props.children;
      assert.equal(roleRows.length, 5);
      assert.ok(find(view, 'design.palette.warnings'));
      await renderer.act(async () => { find(view, 'design.palette.apply').props.onClick(); });
      assert.ok(find(view, 'design.palette.confirm'), 'low contrast requires confirmation');
      assert.equal(store.loadBoard(board.id)?.themeTokens['--bg'], '#000000', 'no silent apply');
      await renderer.act(async () => { find(view, 'design.palette.apply').props.onClick(); });
      for (let i = 0; i < 3; i++) await renderer.act(async () => { await new Promise(r => setTimeout(r, 0)); });
      const saved = store.loadBoard(board.id)!;
      assert.deepEqual(saved.themeTokens, { '--bg': '#FFFFFF', '--surface': '#FFFFFF', '--fg': '#FFFFFF', '--border': '#CCCCCC', '--accent': '#FF0000' });
      assert.equal(resolveLayerVisual(saved, saved.frames[0]!.layers[0]!).fill, '#FFFFFF');
      ctx.recorder.event('palette.applied', { roles: 5, confirmed: true, canvasMatches: true });
      return { ok: true };
    } finally {
      try { if (view) await renderer.act(async () => view.unmount()); }
      finally {
        if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document;
        else (globalThis as { document?: unknown }).document = previousDocument;
      }
    }
  },
}];
