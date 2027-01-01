// The same SVG drawing for a board frame on screen and in picture export.
import type { DesignBoard, DesignFrame, DesignLayer } from './design-model.js';
import { fontStack, frameSvg, isFreeFrame, type WarpedImage } from './free-canvas.js';
import { framePaint, layerLayout, layerPaint } from './layer-style-edit.js';
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;
const rotateRight = (value: number, bits: number): number => (value >>> bits) | (value << (32 - bits));

function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const paddedLength = ((bytes.length + 9 + 63) >> 6) << 6;
  const message = new Uint8Array(paddedLength);
  message.set(bytes);
  message[bytes.length] = 0x80;
  const bitLength = BigInt(bytes.length) * 8n;
  for (let i = 0; i < 8; i += 1) message[paddedLength - 1 - i] = Number((bitLength >> BigInt(i * 8)) & 0xffn);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  for (let offset = 0; offset < message.length; offset += 64) {
    const words = new Uint32Array(64);
    for (let i = 0; i < 16; i += 1) {
      const at = offset + i * 4;
      words[i] = (message[at]! << 24) | (message[at + 1]! << 16) | (message[at + 2]! << 8) | message[at + 3]!;
    }
    for (let i = 16; i < 64; i += 1) {
      const first = words[i - 15]!, second = words[i - 2]!;
      const s0 = rotateRight(first, 7) ^ rotateRight(first, 18) ^ (first >>> 3);
      const s1 = rotateRight(second, 17) ^ rotateRight(second, 19) ^ (second >>> 10);
      words[i] = (words[i - 16]! + s0 + words[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + choice + SHA256_K[i]! + words[i]!) >>> 0;
      const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((word) => word.toString(16).padStart(8, '0')).join('');
}

function frameFilePart(id: string): string {
  let part = '', bytes = 0;
  for (const sign of id.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\p{Extended_Pictographic}_-]+/gu, '-')) {
    bytes += new TextEncoder().encode(sign).length;
    // source: src/design/frame-file-name.ts
    if (bytes > 100) break;
    part += sign;
  }
  return part === id ? part : `${part.replace(/^-+|-+$/gu, '') || 'frame'}-${sha256Hex(JSON.stringify(id)).slice(0, 10)}`; // source: src/design/frame-file-name.ts
}

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * The canvas preview (PWA `FramePreview` · `PreviewLayer`) drawn as SVG from the same two contracts the preview follows:
 * `layerLayout` (column · gap · padding · fixed height · clip) and `layerPaint` (fill · foreground colour · radius · font ·
 * single-line body text). A clipped text body gets its own <clipPath> at the layer box, like the preview's overflow:hidden.
 */
function drawLayer(board: DesignBoard, layer: DesignLayer, x: number, y: number, width: number, clips: { n: number }): { svg: string; height: number } {
  const v = layerPaint(board, layer);
  const box = layerLayout(layer);
  const { fontSize, lineHeight } = v;
  const [padY, padX] = box.padding;
  let body = '';
  let height: number;
  let defs = '';
  if (box.column) {
    let cursor = y + padY;
    (layer.children ?? []).forEach((child, index) => {
      if (index > 0) cursor += box.gap;
      const drawn = drawLayer(board, child, x + padX, cursor, Math.max(0, width - padX * 2), clips);
      body += drawn.svg;
      cursor += drawn.height;
    });
    height = box.height ?? cursor + padY - y;
  } else if (v.text !== null) {
    const text = v.text.replace(/\s+/gu, ' ').trim(); // single line, whitespace collapsed like the preview's nowrap
    height = box.height ?? padY * 2 + (text ? lineHeight : 0);
    if (text) {
      const centered = layer.kind === 'button';
      const clip = box.clip ? `clip-${clips.n += 1}` : null;
      if (clip) defs = `<clipPath id="${clip}"><rect x="${x}" y="${y}" width="${width}" height="${height}"/></clipPath>`;
      body = `<text x="${centered ? x + width / 2 : x + padX}" y="${y + padY + Math.round((lineHeight + fontSize * 0.7) / 2)}"${centered ? ' text-anchor="middle"' : ''}${clip ? ` clip-path="url(#${clip})"` : ''} font-family="${escapeXml(fontStack(v.fontFamily))}" font-size="${fontSize}" font-weight="${v.fontWeight}" fill="${escapeXml(v.color)}">${escapeXml(text)}</text>`;
    }
  } else {
    height = box.height ?? padY * 2;
  }
  const radius = v.radius ?? (layer.kind === 'input' ? 6 : 0);
  const stroke = layer.kind === 'input' ? ` stroke="${escapeXml(board.themeTokens[layer.tokenRefs.border ?? ''] ?? '#d4d4d4')}" stroke-width="1"` : '';
  const rect = v.fill || stroke
    ? `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${escapeXml(v.fill ?? 'none')}"${stroke}/>`
    : '';
  return { svg: `<g data-layer-id="${escapeXml(layer.id)}" aria-label="${escapeXml(layer.name)}" data-y="${y}" data-height="${height}">${defs}${rect}${body}</g>`, height };
}

/** The persisted frame as an SVG document (exportDesignFrame's one drawing). */
function renderDesignFrameSvg(board: DesignBoard, frame: DesignFrame): string {
  let cursor = 0;
  const clips = { n: 0 };
  const layers = frame.layers.map((layer) => {
    const drawn = drawLayer(board, layer, 0, cursor, frame.width, clips);
    cursor += drawn.height;
    return drawn.svg;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.width}" height="${frame.height}" viewBox="0 0 ${frame.width} ${frame.height}"><rect width="${frame.width}" height="${frame.height}" fill="${escapeXml(framePaint(board).background)}"/>${layers}</svg>`;
}

/** One frame, without a device body, as exported by design picture. */
export function boardFramePicture(board: DesignBoard, frame: DesignFrame, warped?: ReadonlyMap<string, WarpedImage>): string {
  return isFreeFrame(frame) ? frameSvg(board, { ...frame, id: frameFilePart(frame.id) }, warped ? { warped } : undefined) : renderDesignFrameSvg(board, frame);
}
