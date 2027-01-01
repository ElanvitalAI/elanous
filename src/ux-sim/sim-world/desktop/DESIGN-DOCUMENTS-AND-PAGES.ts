// DESIGN-DOCUMENTS-AND-PAGES — a document made before pages opens on one page; a frame moved to another page is kept there by the store.
import { applyCanvasOps, pageOf } from '../../../design/canvas-ops.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-DOCUMENTS-AND-PAGES',
  title: 'Documents keep their frames on pages',
  async run(ctx) {
    const at = '2026-12-28T00:00:00.000Z', store = createDesignStore({ projectRoot: ctx.universeRoot });
    const old = applyCanvasOps(createDesignBoard({ id: 'board-old', projectId: 'p', title: 'Old' }), [{ op: 'add-frame', id: 'home', title: 'Home' }, { op: 'add-frame', id: 'cart', title: 'Cart' }], at).board;
    store.saveBoard(old);
    const opened = store.loadBoard('board-old')!, first = new Set(opened.frames.map((f) => pageOf(opened, f)));
    store.saveBoard(applyCanvasOps(opened, [{ op: 'add-page', id: 'two', title: 'Two' }, { op: 'add-page', id: 'three', title: 'Three' }, { op: 'move-frame-to-page', frame: 'cart', page: 'two' }], at).board);
    const again = store.loadBoard('board-old')!, on = (page: string): string => again.frames.filter((f) => pageOf(again, f) === page).map((f) => f.id).join();
    const seen = { firstPages: first.size, pages: again.pages?.length, one: on('default'), two: on('two'), three: on('three') };
    ctx.recorder.event('documents-and-pages', { seed: ctx.seed, ...seen });
    return seen.firstPages === 1 && seen.pages === 3 && seen.one === 'home' && seen.two === 'cart' && seen.three === '' // 출처: 내부 문서 `ELANOUS-DESIGN` §13
      ? { ok: true } : simWorldFailure('Frames are not on their pages', JSON.stringify(seen));
  },
}];
