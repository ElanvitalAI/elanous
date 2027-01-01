// Partial C4: real property-panel guidance and the existing masked-image path.
// A brush interaction on design layers does not yet exist here; this scene does not claim to test it.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { simWorldScenarios as prior } from './picture-edit-by-brush-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PICTURE-EDIT-BY-BRUSH-REST-C4',
  title: 'Text and button property panels explain their editing controls',
  async run(ctx) {
    const runOnce = async (injectFailure: boolean) => {
    const { createElement } = pwa('react');
    const { renderToStaticMarkup } = pwa('react-dom/server');
    const { DesignCanvasEditor } = pwa('./src/components/design/DesignCanvasEditor.tsx');
    const store = createDesignStore({ projectRoot: join(ctx.universeRoot, 'design') });
    const render = (kind: 'text' | 'button' | 'image') => {
      const board = createDesignBoard({
        id: `brush-${kind}`, projectId: 'shop', title: 'Brush', updatedAt: '2026-12-12T00:00:00Z',
        frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'web', width: 800, height: 600,
          layers: [{ id: 'target', name: 'Target', kind, tokenRefs: {} }] }],
      });
      store.saveBoard(board);
      return renderToStaticMarkup(createElement(DesignCanvasEditor, { board: store.loadBoard(board.id), frameId: 'frame', onSave: () => {} }));
    };
    // Mount the actual editor and send pointer input to each selected preview layer.
    // Restore global DOM bindings even if an assertion throws: later scenes share this process.
    const exercise = async (failAfterInput = false) => {
      const { parseHTML } = await import('linkedom');
      const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
      const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
      const descriptors = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
      let root: { render: (element: unknown) => void; unmount: () => void } | undefined;
      try {
        const values = [window, window.document, window.navigator, window.HTMLElement, window.Node, window.Event, true];
        keys.forEach((key, index) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: values[index] }));
        const { act } = pwa('react');
        const { createRoot } = pwa('react-dom/client');
        root = createRoot(window.document.getElementById('root')!);
        for (const kind of ['text', 'button'] as const) {
          const board = createDesignBoard({ id: `interaction-${kind}`, projectId: 'shop', title: 'Brush', updatedAt: '2026-12-12T00:00:00Z',
            frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'web', width: 800, height: 600,
              layers: [{ id: 'target', name: 'Target', kind, tokenRefs: {} }] }] });
          let saves = 0;
          await act(async () => { root!.render(createElement(DesignCanvasEditor, { key: kind, board, frameId: 'frame', onSave: () => { saves++; } })); });
          const target = window.document.querySelector('[data-el="design.canvas.preview-layer"][data-layer-id="target"]');
          assert.ok(target);
          await act(async () => {
            for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
              const event = new window.Event(type, { bubbles: true, cancelable: true });
              Object.assign(event, { pointerId: 1, clientX: 20, clientY: 20 });
              target.dispatchEvent(event);
            }
          });
          if (failAfterInput) throw new Error('injected brush check failure');
          assert.equal(window.document.querySelector('[data-el="design.picture.brush"]'), null);
          assert.equal(window.document.querySelector('[data-el="design.picture.apply"]'), null);
          assert.equal(saves, 0);
          const guidance = window.document.querySelector('[data-el="design.canvas.brush-guidance"]')?.textContent;
          assert.equal(guidance, kind === 'text'
            ? 'Text layers are not images and cannot be painted. Use Text content, Text color and Font below to change them.'
            : 'Buttons are not images and cannot be painted. Use Text content, Fill, Text color and Corners below to change them.');
        }
      } finally {
        try { if (root) await pwa('react').act(async () => { root!.unmount(); }); }
        finally { keys.forEach((key, index) => { const descriptor = descriptors[index]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }); }
      }
    };
    await exercise(injectFailure);
    const text = render('text');
    assert.ok(text.includes('Text layers are not images and cannot be painted. Use Text content, Text color and Font below to change them.'));
    assert.ok(text.includes('id="design-canvas-text"') && text.includes('id="design-canvas-color"'));
    const button = render('button');
    assert.ok(button.includes('Buttons are not images and cannot be painted. Use Text content, Fill, Text color and Corners below to change them.'));
    assert.ok(button.includes('id="design-canvas-text"') && button.includes('id="design-canvas-fill"') && button.includes('id="design-canvas-radius"'));
    assert.ok(!render('image').includes('design.canvas.brush-guidance'));
    const existing = await prior[0]!.run(ctx);
    assert.equal(existing.ok, true, JSON.stringify(existing));
    ctx.recorder.event('brush.partial-guidance', { text: true, button: true, existingImageEdit: true });
    return { ok: true as const };
    };
    const globals = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const before = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
    await assert.rejects(runOnce(true), /injected brush check failure/);
    assert.deepEqual(globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key)), before);
    const result = await runOnce(false);
    assert.equal(result.ok, true);
    assert.deepEqual(globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key)), before);
    return result;
  },
}];
