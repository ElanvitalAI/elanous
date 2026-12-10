import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { LivePreview } from '../../../../apps/desktop/src/design/live-preview.js';
import { handlePreviewEvent } from './design-live-preview-overlay.js';

test('a synthetic apply event reaches handlePreviewEvent and changes the target document', () => {
  const dom = new JSDOM('<head><style>.target { color: red }</style></head><body><p class="target">text</p></body>');
  try {
    const doc = dom.window.document;
    const color = () => dom.window.getComputedStyle(doc.querySelector('p')!).color;
    expect(color()).toBe('rgb(255, 0, 0)');
    const preview = new LivePreview(doc);
    handlePreviewEvent(preview, { type: 'apply', patches: [{ selector: '.target', properties: { color: 'blue' } }] });
    expect(preview.state).toBe('preview');
    expect(color()).toBe('rgb(0, 0, 255)');
  } finally {
    dom.window.close();
  }
});
