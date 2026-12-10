// DESIGN-LIVE-PREVIEW-OVERLAY-1 — the real LivePreview overlay on a jsdom page (the Electron webContents stand-in).
import { JSDOM } from 'jsdom';
import { LivePreview } from '../../../../apps/desktop/src/design/live-preview.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-LIVE-PREVIEW-TOGGLE',
  title: 'Applied patches change computed styles, toggle restores the original, and revert removes the overlay',
  async run(ctx) {
    const dom = new JSDOM('<head><style>.target { color: red }</style></head><body><p class="target">text</p></body>');
    try {
      const doc = dom.window.document;
      const original = doc.head.innerHTML;
      const preview = new LivePreview(doc);
      const color = () => dom.window.getComputedStyle(doc.querySelector('p')!).color;
      const observed: unknown[] = [color()];
      preview.apply([{ selector: '.target', properties: { color: 'blue' } }]);
      observed.push(preview.state, color());
      preview.showOriginal(); observed.push(preview.state, color(), doc.head.innerHTML === original);
      preview.showPreview(); observed.push(preview.state, color());
      preview.revert(); observed.push(preview.state, color(), doc.head.innerHTML === original);
      const expected = ['rgb(255, 0, 0)', 'preview', 'rgb(0, 0, 255)', 'original', 'rgb(255, 0, 0)', true, 'preview', 'rgb(0, 0, 255)', 'original', 'rgb(255, 0, 0)', true];
      const ok = JSON.stringify(observed) === JSON.stringify(expected);
      ctx.recorder.event('preview-toggle', { ok, observed });
      return ok ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
    } finally { dom.window.close(); }
  },
}];
