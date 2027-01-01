// DESIGN-KEEPS-ITSELF — C1 an unsaved edit outlives a killed page, C2 it comes back with one line and the saved drawing is one press away,
// C3 the saved drawing is written only by «save», E1 a drawing saved elsewhere since is not covered by the kept one.
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { DesignCanvasEditor } from '../../../../apps/pwa/src/components/design/DesignCanvasEditor.js';
import type { DrawingShelf, KeptDrawing } from '../../../../apps/pwa/src/lib/design/kept-drawing.js';
import { createDesignBoard, type DesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import type { SimWorldScenario } from '../types.js';

const pwaRequire = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = pwaRequire('react') as typeof import('../../../../apps/pwa/node_modules/@types/react');
const { createRoot } = pwaRequire('react-dom/client') as typeof import('../../../../apps/pwa/node_modules/@types/react-dom/client');
const AT = '2026-12-29T00:00:00.000Z', LINE = '저장하지 않은 그림을 되살렸어요.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-KEEPS-ITSELF',
  title: 'A drawing that is not saved comes back after the app died, and the saved one stays',
  async run(ctx) {
    const projectRoot = join(ctx.universeRoot, `project-${ctx.seed}`), disk = join(ctx.universeRoot, `kept-${ctx.seed}.json`);
    const store = createDesignStore({ projectRoot });
    store.saveBoard(createDesignBoard({ id: 'bakery', projectId: 'shop', title: 'Bakery', updatedAt: AT, frames: [{ id: 'home', title: 'Home', stepId: null, device: 'web', width: 390, height: 844,
      layers: [{ id: 'title', name: 'Title', kind: 'text', tokenRefs: {}, text: 'Bread of today' }] }] }));
    const words = (board: DesignBoard) => board.frames[0]!.layers[0]!.text;
    let version = 1, alive = true;
    const shelf: DrawingShelf = {
      get: async () => existsSync(disk) ? JSON.parse(readFileSync(disk, 'utf8')) as KeptDrawing : null,
      put: async (_key, drawing) => { if (alive) writeFileSync(disk, JSON.stringify(drawing)); },
      drop: async () => { if (alive) rmSync(disk, { force: true }); },
    };
    const names = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    /** One life of the page: it reads the saved drawing of the project, like the app does. */
    const open = async () => {
      alive = true;
      const app = new JSDOM('<main></main>', { url: 'http://localhost/' });
      Object.defineProperty(app.window.navigator, 'language', { value: 'ko-KR', configurable: true });
      for (const [name, value] of Object.entries({ window: app.window, document: app.window.document, navigator: app.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, name, { value, configurable: true });
      const host = app.window.document.querySelector('main')!, root = createRoot(host), saved = { ...store.loadBoard('bakery')!, revision: `v${version}` } as DesignBoard;
      const settle = (ms = 0) => act(async () => { await new Promise<void>((done) => { setTimeout(done, ms); }); });
      await act(async () => { root.render(createElement(DesignCanvasEditor, { board: saved, frameId: 'home', shelf,
        onSave: (board: DesignBoard) => { const { revision: _r, ...own } = board as DesignBoard & { revision?: string }; store.saveBoard(own); version += 1; return { ...own, revision: `v${version}` } as DesignBoard; } })); });
      await settle();
      const one = (name: string) => host.querySelector(`[data-el="design.canvas.${name}"]`);
      return {
        settle, line: () => one('kept')?.textContent ?? null, state: () => one('kept')?.getAttribute('data-state') ?? null, shown: () => one('frame')!.textContent,
        press: async (name: string) => { const button = one(name); assert.ok(button, name); await act(async () => { button.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true })); }); await settle(); },
        write: async (text: string) => { const field = one('prop.text') as HTMLInputElement; field.value = text; await act(async () => { field.closest('form')!.dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true })); }); },
        kill: async () => { alive = false; await act(async () => { root.unmount(); }); app.window.close(); },
        leave: async () => { await act(async () => { root.unmount(); }); app.window.close(); },
      };
    };
    try {
      let page = await open();
      assert.equal(page.line(), null);
      await page.write('Bread of tomorrow');
      await page.settle(1000);
      await page.kill();
      assert.equal(words(store.loadBoard('bakery')!), 'Bread of today'); // C3

      page = await open();
      assert.deepEqual([page.state(), page.line()?.startsWith(LINE)], ['back', true], `${page.state()}: ${page.line()}`); // C1, C2
      assert.ok(page.shown()?.includes('Bread of tomorrow'));
      await page.press('kept.swap');
      assert.ok(page.shown()?.includes('Bread of today'));
      await page.press('kept.swap');
      await page.press('save');
      assert.equal(words(store.loadBoard('bakery')!), 'Bread of tomorrow');
      assert.equal(existsSync(disk), false);
      ctx.recorder.event('design-kept', { back: true, saved: 'by the person' });

      await page.write('Bread of Sunday');
      await page.leave(); // sooner than the wait: leaving keeps it
      const other = store.loadBoard('bakery')!;
      store.saveBoard({ ...other, frames: other.frames.map((frame) => ({ ...frame, layers: frame.layers.map((layer) => ({ ...layer, text: 'Bread from another computer' })) })) });
      version += 1;
      page = await open(); // E1
      assert.equal(page.state(), 'newer');
      assert.ok(page.shown()?.includes('Bread from another computer'));
      await page.press('kept.swap');
      assert.ok(page.shown()?.includes('Bread of Sunday'));
      assert.equal(words(store.loadBoard('bakery')!), 'Bread from another computer');
      await page.leave();
      return { ok: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, diff: reason, reason };
    } finally {
      for (const [name, was] of before) { if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); }
    }
  },
}];
