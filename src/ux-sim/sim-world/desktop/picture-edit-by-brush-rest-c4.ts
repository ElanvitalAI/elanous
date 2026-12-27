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
    return { ok: true };
  },
}];
