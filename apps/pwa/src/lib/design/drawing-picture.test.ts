import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { drawingPicture } from './drawing-picture';

const ASSETS_DIR = join(import.meta.dir, '../../../public/excalidraw-assets');
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function installDom(onFetch: (url: string) => Promise<Response>) {
  const { window } = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://here.test/app/design/docs/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const set = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globals, name));
    Object.defineProperty(globals, name, { value, configurable: true, writable: true });
  };
  Object.defineProperty(window.document, 'fonts', { value: { add() {}, has: () => true, load: async () => [], addEventListener() {} }, configurable: true });
  const FakeFontFace = class {
    family: string;
    source: string;
    unicodeRange: string;
    constructor(family: string, source: string, descriptors?: { unicodeRange?: string }) {
      this.family = family;
      this.source = source;
      this.unicodeRange = descriptors?.unicodeRange ?? 'U+0-10FFFF';
    }
    load() { return Promise.resolve(this); }
  };
  Object.defineProperty(window, 'FontFace', { value: FakeFontFace, configurable: true, writable: true });
  set('window', window);
  set('FontFace', FakeFontFace);
  set('fetch', (input: RequestInfo | URL) => onFetch(String(input)));
  for (const name of ['document', 'navigator', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'Event', 'DOMParser', 'XMLSerializer', 'devicePixelRatio']) {
    set(name, (window as unknown as Record<string, unknown>)[name]);
  }
  return () => {
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globals, name, desc);
      else Reflect.deleteProperty(globals, name);
    }
    window.close();
  };
}

const SAMPLE_DRAWING = JSON.stringify({
  type: 'excalidraw',
  version: 2,
  source: 'elanous',
  elements: [
    { id: 't1', type: 'text', x: 10, y: 10, width: 120, height: 25, text: '안녕 설계', fontSize: 20, fontFamily: 5, link: 'https://outside.example/' },
    { id: 'i1', type: 'image', x: 10, y: 50, width: 40, height: 40, fileId: 'f1' },
  ],
  appState: {},
  files: {
    f1: { id: 'f1', mimeType: 'image/png', dataURL: PNG_1PX, created: 1 },
  },
});

test('drawingPicture returns undefined for empty or invalid input', async () => {
  expect(await drawingPicture('')).toBeUndefined();
  expect(await drawingPicture('not-json')).toBeUndefined();
  expect(await drawingPicture(JSON.stringify({ type: 'excalidraw', version: 2, elements: [], files: {} }))).toBeUndefined();
});

test('drawingPicture fails when the Korean font cannot be read, then succeeds on retry', async () => {
  let failKorean = true;
  const restore = installDom(async (url) => {
    if (url.endsWith('/korean/Gaegu-Hangul.woff2') && !failKorean) {
      return new Response(readFileSync(join(ASSETS_DIR, 'korean/Gaegu-Hangul.woff2')), { status: 200 });
    }
    return new Response('', { status: 500 });
  });
  try {
    const retryDrawing = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      elements: [{ id: 't2', type: 'text', x: 0, y: 0, width: 80, height: 25, text: '재시도', fontSize: 20, fontFamily: 5 }],
      files: {},
    });
    await expect(drawingPicture(retryDrawing)).rejects.toThrow('Could not read font');
    failKorean = false;
    const blob = await drawingPicture(retryDrawing);
    expect(blob?.type).toBe('image/svg+xml');
    expect(await blob!.text()).toContain('data:font/woff2;base64,d09GMgAB');
  } finally {
    restore();
  }
});

test('drawingPicture exports a self-contained SVG with Korean font glyphs, embedded picture, and no external addresses', async () => {
  const fetched: string[] = [];
  const restore = installDom(async (url) => {
    fetched.push(url);
    if (url.endsWith('/korean/Gaegu-Hangul.woff2')) {
      return new Response(readFileSync(join(ASSETS_DIR, 'korean/Gaegu-Hangul.woff2')), { status: 200 });
    }
    return new Response('', { status: 404 });
  });
  try {
    const blob = await drawingPicture(SAMPLE_DRAWING);
    expect(blob?.type).toBe('image/svg+xml');
    const svg = await blob!.text();
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('안녕 설계');
    expect(svg).toContain('data:font/woff2;base64,d09GMgAB');
    expect(svg).toContain(PNG_1PX);
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org\/)/u);
    expect(svg).not.toContain('outside.example');
    expect(svg).not.toContain('esm.sh');
    expect(svg).not.toContain('/app/excalidraw-assets/');
    expect(fetched.some((url) => url.includes('esm.sh'))).toBe(false);
  } finally {
    restore();
  }
});
