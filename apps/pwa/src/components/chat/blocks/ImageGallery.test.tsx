import { expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { ImageGallery } from './ImageGallery';

test('an address that does not open as a picture leaves the answer; the others stay', async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const before = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node };
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.getElementById('root')!;
  const root = (await import('react-dom/client')).createRoot(host);
  try {
    const pictures = ['https://code.example/blob/main/card.png', '/v1/shot.png'].map((src) => ({ src, mediaType: 'image/png' }));
    await act(async () => root.render(createElement(ImageGallery, { images: pictures })));
    expect(host.querySelectorAll('img')).toHaveLength(2);
    await act(async () => { host.querySelectorAll('button')[1]!.click(); });
    const viewer = () => host.querySelector('[data-elanous-image-viewer] img')?.getAttribute('src');
    expect(viewer()).toBe('/v1/shot.png');
    await act(async () => { host.querySelector('img')!.dispatchEvent(new window.Event('error')); });
    expect(viewer()).toBe('/v1/shot.png');
    expect([...host.querySelectorAll('[data-elanous-block-kind="image"]')].map((img) => img.getAttribute('src'))).toEqual(['/v1/shot.png']);
    await act(async () => { host.querySelector('img')!.dispatchEvent(new window.Event('error')); });
    expect(host.querySelector('[data-elanous-image-gallery]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    Object.assign(globalThis, before, { IS_REACT_ACT_ENVIRONMENT: undefined });
  }
});

test('a missing attachment names the file; other read failures are not called missing', async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const before = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, fetch: globalThis.fetch };
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.getElementById('root')!;
  const root = (await import('react-dom/client')).createRoot(host);
  try {
    for (const [status, body, expected] of [
      [404, { error: 'not_found' }, 'File not found.'],
      [404, { error: 'other' }, 'Unable to load file.'],
      [403, { error: 'forbidden' }, 'Unable to load file.'],
      [500, { error: 'internal' }, 'Unable to load file.'],
    ] as const) {
      globalThis.fetch = async () => Response.json(body, { status });
      await act(async () => root.render(createElement(ImageGallery, { key: String(status) + body.error, images: [{ src: '/v1/attachments/att-abc-123', mediaType: 'image/png', alt: 'photo.png', attachment: true }] })));
      await act(async () => { host.querySelector('img')!.dispatchEvent(new window.Event('error')); await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(host.textContent).toContain(`photo.png — ${expected}`);
    }
    globalThis.fetch = async () => { throw new Error('offline'); };
    await act(async () => root.render(createElement(ImageGallery, { key: 'offline', images: [{ src: '/v1/attachments/att-abc-123', mediaType: 'image/png', alt: 'photo.png', attachment: true }] })));
    await act(async () => { host.querySelector('img')!.dispatchEvent(new window.Event('error')); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('photo.png — Unable to load file.');
  } finally {
    await act(async () => root.unmount());
    Object.assign(globalThis, before, { IS_REACT_ACT_ENVIRONMENT: undefined });
  }
});
