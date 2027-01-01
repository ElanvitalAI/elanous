import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type Node = { type: unknown; props: Record<string, any>; findAll(pred: (node: Node) => boolean): Node[] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PALETTE-REACHES-THE-BOARD', title: 'The picked palette reaches the board',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'palette-board');
    mkdirSync(root, { recursive: true });
    const store = createDesignStore({ projectRoot: root });
    const board = createDesignBoard({ id: 'board', projectId: 'project', title: 'Before', themeTokens: { '--keep': '#123456' } });
    store.saveBoard(board);
    const deps = { resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }) };
    let writes = 0;
    const client = { fetchResponse: (path: string, init?: RequestInit) => {
      if (init?.method === 'PUT') writes++;
      return handleDesignBoards(new Request(new URL(path, 'http://sim'), init), path.split('?')[0]!, deps);
    } };
    const { createElement } = requirePwa('react');
    const renderer = requirePwa('react-test-renderer') as { act(fn: () => Promise<void>): Promise<void>; create(el: unknown): { root: Node; unmount(): void } };
    const { DesignBoardScreen } = await import('../../../../apps/pwa/src/components/design/DesignBoardScreen.js');
    let view!: { root: Node; unmount(): void };
    const previousDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { documentElement: { lang: 'en' } };
    try {
      await renderer.act(async () => { view = renderer.create(createElement(DesignBoardScreen, { id: board.id, client, onOpenFrame: () => {} })); });
      const find = (id: string) => view.root.findAll(n => typeof n.type === 'string' && n.props['data-el'] === id)[0];
      assert.ok(find('design.palette.hex'), 'board loaded');
      const current = store.loadBoard(board.id)!;
      store.saveBoard({ ...current, title: 'Changed elsewhere' });
      await renderer.act(async () => { find('design.palette.hex')!.props.onChange({ target: { value: '#ffffff, #eeeeee, #000000, #cccccc, #123456' } }); });
      await renderer.act(async () => { find('design.palette.apply')!.props.onClick(); });
      const saved = store.loadBoard(board.id)!;
      assert.equal(writes, 1, 'one board save');
      assert.equal(saved.title, 'Changed elsewhere', 'other change survives');
      assert.deepEqual(saved.themeTokens, { '--keep': '#123456', '--bg': '#FFFFFF', '--surface': '#EEEEEE', '--fg': '#000000', '--border': '#CCCCCC', '--accent': '#123456' });
      ctx.recorder.event('palette.board.applied', { writes, title: saved.title, tokens: saved.themeTokens });
      return { ok: true };
    } finally {
      if (view) await renderer.act(async () => view.unmount());
      if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = previousDocument;
    }
  },
}];
