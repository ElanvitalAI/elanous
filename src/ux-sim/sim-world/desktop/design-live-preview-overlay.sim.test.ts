import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { LivePreview, openLivePreview } from '../../../../apps/desktop/src/design/live-preview.js';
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

test('unmatched selector is reported without changing the page', () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div class="hero">Hello</div></body></html>');
  try {
    const document = dom.window.document;
    const before = document.documentElement.outerHTML;
    const result = openLivePreview({
      designLink: { ref: 'project-1' },
      devServerUrl: 'http://localhost:3000',
      windows: [{ id: 'dev-1', url: 'http://localhost:3000/' }],
      patches: [{ selector: '.missing', properties: { color: 'red' } }],
    }, () => document);
    expect(result.status).toBe('refused');
    expect(result.reason).toBe('Unmatched selectors: .missing');
    expect(result.preview).toBeNull();
    expect(document.documentElement.outerHTML).toBe(before);
  } finally {
    dom.window.close();
  }
});
