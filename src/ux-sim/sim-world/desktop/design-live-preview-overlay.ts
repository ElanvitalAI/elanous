// DESIGN-LIVE-PREVIEW-OVERLAY — the real LivePreview overlay on a jsdom page (the Electron webContents stand-in).
import { JSDOM } from 'jsdom';
import { LivePreview, openLivePreview, type StylePatch } from '../../../../apps/desktop/src/design/live-preview.js';
import type { SimWorldScenario } from '../types.js';

export interface PreviewApplyEvent {
  type: 'apply';
  patches: readonly StylePatch[];
}

/** The only path from a synthetic apply event into the document: the real module. */
export function handlePreviewEvent(preview: LivePreview, event: PreviewApplyEvent): void {
  if (event.type !== 'apply') return;
  preview.apply(event.patches);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-LIVE-PREVIEW-EVENT',
  title: 'A synthetic apply event reaches handlePreviewEvent and changes the target document',
  async run(ctx) {
    const dom = new JSDOM('<head><style>.target { color: red }</style></head><body><p class="target">text</p></body>');
    try {
      const doc = dom.window.document;
      const color = () => dom.window.getComputedStyle(doc.querySelector('p')!).color;
      const before = color();
      const preview = new LivePreview(doc);
      handlePreviewEvent(preview, { type: 'apply', patches: [{ selector: '.target', properties: { color: 'blue' } }] });
      const after = color();
      const ok = before === 'rgb(255, 0, 0)' && preview.state === 'preview' && after === 'rgb(0, 0, 255)';
      ctx.recorder.event('preview-event', { ok, before, state: preview.state, after });
      return ok
        ? { ok: true }
        : { ok: false, diff: `before ${before} state ${preview.state} after ${after}` };
    } finally { dom.window.close(); }
  },
}, {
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
}, {
  id: 'DESIGN-LIVE-PREVIEW-UNMATCHED',
  title: 'An unmatched selector is reported without changing the page',
  async run(ctx) {
    const dom = new JSDOM('<head><style>.target { color: red }</style></head><body><p class="target">text</p></body>');
    try {
      const doc = dom.window.document;
      const before = doc.documentElement.outerHTML;
      const result = openLivePreview({ designLink: { ref: 'demo' }, devServerUrl: 'http://localhost:3000', windows: [{ id: 'dev', url: 'http://localhost:3000' }], patches: [{ selector: '.missing', properties: { color: 'blue' } }] }, () => doc);
      const reason = result.status === 'refused' ? result.reason : '';
      const unchanged = doc.documentElement.outerHTML === before && dom.window.getComputedStyle(doc.querySelector('p')!).color === 'rgb(255, 0, 0)';
      const ok = reason === 'Unmatched selectors: .missing' && unchanged;
      ctx.recorder.event('preview-unmatched', { ok, reason, unchanged });
      return ok ? { ok: true } : { ok: false, diff: `reason ${reason}, unchanged ${unchanged}` };
    } finally { dom.window.close(); }
  },
}];
