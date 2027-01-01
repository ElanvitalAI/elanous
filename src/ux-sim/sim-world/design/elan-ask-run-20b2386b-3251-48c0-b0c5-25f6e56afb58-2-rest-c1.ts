// ELAN-ASK-RUN-20B2386B-3251-48C0-B0C5-25F6E56AFB58-2-REST-C1 — PNG export is 2x drawing dimensions and visibly includes Korean labels and embedded picture.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import sharp from 'sharp';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const page = (path: string): string => new URL(`../../../../apps/pwa/src/${path}`, import.meta.url).href;
const ASSETS_DIR = new URL('../../../../apps/pwa/public/excalidraw-assets/', import.meta.url).pathname;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-ASK-RUN-20B2386B-3251-48C0-B0C5-25F6E56AFB58-2-REST-C1',
    title: 'PNG export is 2x drawing dimensions and visibly includes Korean labels and embedded picture',
    async run(ctx) {
      const failures: string[] = [];
      const check = (name: string, actual: unknown, expected: unknown): void => {
        ctx.recorder.event('design.png-export', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      };

      const root = join(ctx.universeRoot, `png-export-${ctx.seed}`);
      mkdirSync(root, { recursive: true });

      const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
      const { window } = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://pc/app/design/docs/' });
      Object.defineProperty(window.document, 'fonts', {
        value: { add() {}, has: () => true, load: async () => [], addEventListener() {} },
        configurable: true,
      });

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

      const fetched: string[] = [];
      const globals = globalThis as unknown as Record<string, unknown>;
      const played: Record<string, unknown> = {
        window,
        FontFace: FakeFontFace,
        fetch: async (input: RequestInfo | URL) => {
          const url = String(input);
          fetched.push(url);
          if (url.endsWith('Gaegu-Hangul.woff2')) {
            return new Response(readFileSync(join(ASSETS_DIR, 'korean/Gaegu-Hangul.woff2')), { status: 200 });
          }
          return new Response('', { status: 404 });
        },
      };
      for (const name of ['document', 'navigator', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'Event', 'DOMParser', 'XMLSerializer', 'devicePixelRatio']) {
        played[name] = (window as unknown as Record<string, unknown>)[name];
      }
      const before = new Map<string, PropertyDescriptor | undefined>();
      for (const [name, value] of Object.entries(played)) {
        before.set(name, Object.getOwnPropertyDescriptor(globals, name));
        Object.defineProperty(globals, name, { value, configurable: true, writable: true });
      }

      try {
        const { library } = await import(page('lib/design/excalidraw-package.ts')) as typeof import('../../../../apps/pwa/src/lib/design/excalidraw-package.js');
        const { drawingPicture } = await import(page('lib/design/drawing-picture.ts')) as typeof import('../../../../apps/pwa/src/lib/design/drawing-picture.js');
        const { drawingFile, startOf } = await import(page('lib/draw/sheet-scene.ts')) as typeof import('../../../../apps/pwa/src/lib/draw/sheet-scene.js');

        const lib = await library();

        // Embedded picture: solid #e03131 (red) 8x8 PNG so its presence is visibly distinguishable in the exported PNG.
        const redPng = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 224, g: 49, b: 49, alpha: 1 } } }).png().toBuffer();
        const redDataUrl = `data:image/png;base64,${redPng.toString('base64')}`;

        // Synthetic drawing: Korean label at top (0..120 x 0..30) and embedded picture at bottom (0..160 x 50..90).
        const start = await startOf(lib, {
          elements: [
            { id: 't1', type: 'text', x: 0, y: 0, width: 120, height: 30, text: '안녕 설계', fontSize: 20, fontFamily: 5 },
            { id: 'i1', type: 'image', x: 0, y: 50, width: 160, height: 40, fileId: 'pic1', status: 'saved' },
          ],
        });
        const board = {
          elements: start.scene.elements ?? [],
          files: { pic1: { id: 'pic1', mimeType: 'image/png', dataURL: redDataUrl, created: 1 } },
        };

        let drawingWidth = 0;
        let drawingHeight = 0;
        let exportScale = 0;

        // Adapter for JSDOM where HTMLCanvasElement 2D context is absent: delegates SVG rendering to real Excalidraw
        // exportToSvg, invokes drawingFile's real getDimensions callback, and rasterizes the SVG to PNG via sharp.
        const adaptedLib = {
          ...lib,
          exportToBlob: async (opts: Parameters<typeof lib.exportToBlob>[0]) => {
            const svg = await lib.exportToSvg({
              elements: opts.elements,
              files: opts.files ?? null,
              appState: opts.appState,
              exportPadding: opts.exportPadding,
              skipInliningFonts: true,
            });
            drawingWidth = Number(svg.getAttribute('width') ?? 0);
            drawingHeight = Number(svg.getAttribute('height') ?? 0);
            const dims = opts.getDimensions ? opts.getDimensions(drawingWidth, drawingHeight) : { width: drawingWidth, height: drawingHeight, scale: 1 };
            exportScale = dims.scale ?? 1;
            const markup = svg.outerHTML || new window.XMLSerializer().serializeToString(svg);
            const png = await sharp(Buffer.from(markup), { density: 144 })
              .resize(Math.round(dims.width), Math.round(dims.height))
              .png()
              .toBuffer();
            return new Blob([new Uint8Array(png)], { type: 'image/png' });
          },
        };

        // C1 + U1: export PNG through the real drawingFile() entry point
        const exported = await drawingFile(adaptedLib as unknown as typeof lib, board, start);
        const pngBuf = Buffer.from(await exported.file.arrayBuffer());
        writeFileSync(join(root, 'exported.png'), new Uint8Array(pngBuf));

        const meta = await sharp(pngBuf).metadata();
        check('exported file is png and not flat', [exported.file.type, exported.flat, meta.format], ['image/png', false, 'png']);
        check('drawing dimensions with 24px padding are 208x138', [drawingWidth, drawingHeight], [208, 138]);
        check('PNG width and height are exactly twice the drawing dimensions', [exportScale, meta.width, meta.height], [2, 416, 276]);

        // Korean label region (top: padding 24*2=48, label 120*2=240 x 30*2=60) has non-white rendered pixels
        const labelStats = await sharp(pngBuf).extract({ left: 48, top: 48, width: 240, height: 60 }).stats();
        const labelVisible = labelStats.channels.slice(0, 3).some((c) => c.min < 255);
        check('PNG visibly preserves Korean labels', labelVisible, true);

        // Embedded picture region (bottom: padding 24*2=48, y=(24+50)*2=148, 160*2=320 x 40*2=80) has red #e03131 pixels
        const picStats = await sharp(pngBuf).extract({ left: 48, top: 148, width: 320, height: 80 }).stats();
        const picVisible = (picStats.channels[0]?.max ?? 0) >= 200 && (picStats.channels[1]?.min ?? 255) < 100 && (picStats.channels[2]?.min ?? 255) < 100;
        check('PNG visibly preserves embedded picture', picVisible, true);

        // E1: drawingPicture() SVG export continues to embed Korean font and embedded picture with no external addresses
        const drawingJson = JSON.stringify({
          type: 'excalidraw',
          version: 2,
          source: 'elanous',
          elements: board.elements,
          appState: {},
          files: board.files,
        });
        const svgBlob = await drawingPicture(drawingJson);
        const svgText = svgBlob ? await svgBlob.text() : '';
        check(
          'E1: drawingPicture still produces self-contained SVG with Korean font and picture',
          [
            svgBlob?.type,
            svgText.includes('안녕 설계'),
            svgText.includes('data:font/woff2;base64,d09GMgAB'),
            svgText.includes(redDataUrl),
            fetched.some((u) => u.includes('esm.sh')),
          ],
          ['image/svg+xml', true, true, true, false],
        );

        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
      } finally {
        for (const [name, was] of before) {
          if (was) Object.defineProperty(globals, name, was);
          else Reflect.deleteProperty(globals, name);
        }
        window.close();
      }

      if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
      return { ok: true };
    },
  },
];
