// ELAN-ASK-RUN-20B2386B-3251-48C0-B0C5-25F6E56AFB58-1 — DOCS-PICTURE-SELF-CONTAINED
// Verifies through the shipped drawingPicture() entry point that an exported SVG embeds the Korean font glyphs and an embedded picture without external addresses.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const page = (path: string): string => new URL(`../../../../apps/pwa/src/${path}`, import.meta.url).href;
const ASSETS_DIR = new URL('../../../../apps/pwa/public/excalidraw-assets/', import.meta.url).pathname;

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const KNOWN_WOFF2_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ',
  'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS',
  'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc',
  'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop',
  'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill',
];

function readUIntBase128(buf: Uint8Array, pos: { i: number }): number {
  let accum = 0;
  for (let k = 0; k < 5; k++) {
    const b = buf[pos.i++];
    accum = (accum << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) return accum;
  }
  throw new Error('Invalid WOFF2 UIntBase128');
}

function koreanGlyphIdsFromSvg(svgText: string, sample: string): number[] {
  const face = [...svgText.matchAll(/@font-face\{([^}]+)\}/gu)]
    .map((m) => m[1])
    .find((body) => /unicode-range:[^;]*AC00-D7A3/u.test(body) && /src:url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\)/u.test(body));
  const match = face?.match(/src:url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\)/u);
  if (!match) return [];
  const buf = new Uint8Array(Buffer.from(match[1], 'base64'));
  if (buf.length < 48 || String.fromCharCode(buf[0], buf[1], buf[2], buf[3]) !== 'wOF2') return [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const numTables = view.getUint16(12);
  const totalCompressedSize = view.getUint32(20);
  const pos = { i: 48 };
  const tables: { tag: string; len: number }[] = [];
  for (let t = 0; t < numTables; t++) {
    const flags = buf[pos.i++];
    const knownIdx = flags & 0x3f;
    const tag = knownIdx === 0x3f
      ? String.fromCharCode(buf[pos.i++], buf[pos.i++], buf[pos.i++], buf[pos.i++])
      : KNOWN_WOFF2_TAGS[knownIdx];
    const origLen = readUIntBase128(buf, pos);
    const transformVersion = (flags >>> 6) & 0x03;
    const hasTransform = (tag === 'glyf' || tag === 'loca') ? transformVersion !== 3 : transformVersion !== 0;
    const transformLen = hasTransform ? readUIntBase128(buf, pos) : undefined;
    tables.push({ tag, len: transformLen ?? origLen });
  }
  const decompressed = new Uint8Array(brotliDecompressSync(buf.subarray(pos.i, pos.i + totalCompressedSize)));
  let offset = 0;
  for (const table of tables) {
    if (table.tag !== 'cmap') {
      offset += table.len;
      continue;
    }
    const cmap = new DataView(decompressed.buffer, decompressed.byteOffset + offset, table.len);
    const numSubtables = cmap.getUint16(2);
    for (let s = 0; s < numSubtables; s++) {
      const subOff = cmap.getUint32(4 + s * 8 + 4);
      if (cmap.getUint16(subOff) !== 4) continue;
      const segCount = cmap.getUint16(subOff + 6) / 2;
      const endCodeOff = subOff + 14;
      const startCodeOff = endCodeOff + segCount * 2 + 2;
      const idDeltaOff = startCodeOff + segCount * 2;
      const idRangeOff = idDeltaOff + segCount * 2;
      return [...sample].map((ch) => {
        const cp = ch.codePointAt(0)!;
        for (let g = 0; g < segCount; g++) {
          const end = cmap.getUint16(endCodeOff + g * 2);
          if (cp <= end) {
            const start = cmap.getUint16(startCodeOff + g * 2);
            if (cp < start) return 0;
            const delta = cmap.getInt16(idDeltaOff + g * 2);
            const rangeOff = cmap.getUint16(idRangeOff + g * 2);
            if (rangeOff === 0) return (cp + delta) & 0xffff;
            const gid = cmap.getUint16(idRangeOff + g * 2 + rangeOff + (cp - start) * 2);
            return gid === 0 ? 0 : (gid + delta) & 0xffff;
          }
        }
        return 0;
      });
    }
  }
  return [];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DOCS-PICTURE-SELF-CONTAINED',
    title: 'SVG contains its Korean font and embedded picture',
    async run(ctx) {
      const failures: string[] = [];
      const check = (name: string, actual: unknown, expected: unknown): void => {
        ctx.recorder.event('design.picture-self-contained', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      };

      const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
      const { window } = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://pc/app/design/docs/' });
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
      const fetched: string[] = [];
      let failKorean = true;
      const globals = globalThis as unknown as Record<string, unknown>;
      const played: Record<string, unknown> = {
        window,
        FontFace: FakeFontFace,
        fetch: async (input: RequestInfo | URL) => {
          const url = String(input);
          fetched.push(url);
          if (url.endsWith('/korean/Gaegu-Hangul.woff2') && !failKorean) {
            return new Response(readFileSync(join(ASSETS_DIR, 'korean/Gaegu-Hangul.woff2')), { status: 200 });
          }
          return new Response('', { status: failKorean ? 500 : 404 });
        },
      };
      for (const name of ['document', 'navigator', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'Event', 'DOMParser', 'XMLSerializer', 'devicePixelRatio']) {
        played[name] = (window as unknown as Record<string, unknown>)[name];
      }
      const before = new Map(Object.keys(played).map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)]));
      for (const [name, value] of Object.entries(played)) {
        Object.defineProperty(globals, name, { value, configurable: true, writable: true });
      }

      try {
        const { drawingPicture } = await import(page('lib/design/drawing-picture.ts')) as {
          drawingPicture(text: string): Promise<Blob | undefined>;
        };
        const drawing = JSON.stringify({
          type: 'excalidraw',
          version: 2,
          source: 'elanous',
          elements: [
            { id: 't1', type: 'text', x: 10, y: 10, width: 120, height: 25, text: '설계도', fontSize: 20, fontFamily: 5, link: 'https://outside.example/' },
            { id: 'i1', type: 'image', x: 10, y: 50, width: 40, height: 40, fileId: 'pic1' },
          ],
          appState: {},
          files: {
            pic1: { id: 'pic1', mimeType: 'image/png', dataURL: PNG_1PX, created: 1 },
          },
        });

        const sourcePath = join(ctx.universeRoot, 'picture.excalidraw');
        const exportPath = join(ctx.universeRoot, 'picture.svg');
        writeFileSync(sourcePath, drawing);
        let rejected = false;
        try { await drawingPicture(readFileSync(sourcePath, 'utf8')); } catch { rejected = true; }
        if (fetched.some((url) => url.endsWith('/korean/Gaegu-Hangul.woff2'))) {
          check('failed font read rejects instead of returning incomplete SVG', rejected, true);
        }
        failKorean = false;

        const [blobA, blobB] = await Promise.all([drawingPicture(readFileSync(sourcePath, 'utf8')), drawingPicture(readFileSync(sourcePath, 'utf8'))]);
        check('returns image/svg+xml blob', [blobA?.type, blobB?.type], ['image/svg+xml', 'image/svg+xml']);

        writeFileSync(exportPath, new Uint8Array(await blobA!.arrayBuffer()));
        const sourceText = readFileSync(sourcePath, 'utf8');
        const svgText = readFileSync(exportPath, 'utf8');
        const source = JSON.parse(sourceText) as { elements: { id: string; fileId?: string }[]; files: Record<string, { dataURL: string }> };
        const svgDoc = new window.DOMParser().parseFromString(svgText, 'image/svg+xml');
        const imageSymbol = svgDoc.querySelector('symbol[id="image-pic1"]');
        const renderedImage = imageSymbol?.querySelector('image');
        const renderedImageHref = renderedImage?.getAttribute('href')
          ?? renderedImage?.getAttribute('xlink:href')
          ?? renderedImage?.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
          ?? '';
        const renderedUse = svgDoc.querySelector('use[href="#image-pic1"], use[xlink\\:href="#image-pic1"]');
        const renderedUseWidth = Number(renderedUse?.getAttribute('width') ?? 0);
        const renderedUseHeight = Number(renderedUse?.getAttribute('height') ?? 0);
        const pictureRendered = renderedImageHref === PNG_1PX && renderedUseWidth === 40 && renderedUseHeight === 40;
        const glyphIds = koreanGlyphIdsFromSvg(svgText, '설계도');
        const hasKoreanGlyphs = glyphIds.length === 3 && glyphIds.every((gid) => gid > 0);
        const noExternalAddresses = ![
          /https?:\/\/(?!www\.w3\.org\/)/u.test(svgText),
          svgText.includes('outside.example'),
          svgText.includes('esm.sh'),
          svgText.includes('/app/excalidraw-assets/'),
        ].some(Boolean);

        check('source image still points to its picture', source.elements.find((one) => one.id === 'i1')?.fileId, 'pic1');
        check('source file is unchanged after export', sourceText, drawing);
        check('exported SVG embeds Korean glyphs, rendered picture, and no external addresses', [hasKoreanGlyphs, pictureRendered, noExternalAddresses], [true, true, true]);
        check('embedded picture is kept in both files and rendered in SVG with Korean glyphs', [source.files.pic1?.dataURL === PNG_1PX, pictureRendered, hasKoreanGlyphs], [true, true, true]);
        check('drawingPicture entry point produces self-contained SVG with Korean text and no external font fetch', [blobA?.type, blobB?.type, svgText.includes('설계도'), fetched.some((url) => url.includes('esm.sh'))], ['image/svg+xml', 'image/svg+xml', true, false]);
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
