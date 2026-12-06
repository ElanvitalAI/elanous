// kit/compute-grant — the share link as a QR (PNG for a lecture screen · text for a terminal). No new dependency: the QR matrix
// comes from the vendored encoder qrcode-terminal already ships, and the PNG is written by hand (grayscale · zlib).
import { deflateSync, inflateSync } from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** QR modules for a text (true = dark), error correction M. */
export function qrMatrix(text: string): boolean[][] {
  const QRCode = require('qrcode-terminal/vendor/QRCode') as new (t: number, l: number) => { addData(s: string): void; make(): void; getModuleCount(): number; isDark(r: number, c: number): boolean };
  const M = (require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel') as { M: number }).M;
  const qr = new QRCode(-1, M);
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf: Uint8Array): number => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** A grayscale PNG of the QR: `scale` pixels per module, 4-module quiet zone. */
export function qrPng(text: string, scale = 12): Buffer {
  const m = qrMatrix(text);
  const quiet = 4;
  const size = (m.length + quiet * 2) * scale;
  const raw = Buffer.alloc((size + 1) * size, 255);
  for (let y = 0; y < size; y++) {
    raw[y * (size + 1)] = 0; // filter: none
    const r = Math.floor(y / scale) - quiet;
    for (let x = 0; x < size; x++) {
      const c = Math.floor(x / scale) - quiet;
      if (r >= 0 && c >= 0 && r < m.length && c < m.length && m[r]![c]) raw[y * (size + 1) + 1 + x] = 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]);
}

/** Read the module grid back out of a PNG written by `qrPng` (the sim checks the picture carries the same link's matrix). */
export function readQrPng(png: Buffer, scale = 12): boolean[][] {
  const size = png.readUInt32BE(16);
  let off = 8; const idat: Buffer[] = [];
  while (off < png.length) { const len = png.readUInt32BE(off); const type = png.toString('ascii', off + 4, off + 8); if (type === 'IDAT') idat.push(png.subarray(off + 8, off + 8 + len)); off += 12 + len; }
  const raw = inflateSync(Buffer.concat(idat));
  const n = size / scale - 8;
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => raw[((r + 4) * scale + 1) * (size + 1) + 1 + (c + 4) * scale + 1] === 0));
}

/** Two rows per line with half blocks — fits a terminal. Quiet zone = 4 modules on every side (QR spec · scanners need it). */
export function qrText(text: string): string {
  const m = qrMatrix(text);
  const q = 4;
  const n = m.length + q * 2;
  const at = (r: number, c: number) => r >= q && c >= q && r < m.length + q && c < m.length + q && m[r - q]![c - q];
  const lines: string[] = [];
  for (let r = 0; r < n; r += 2) {
    let line = '';
    for (let c = 0; c < n; c++) { const top = at(r, c); const bot = at(r + 1, c); line += top && bot ? ' ' : top ? '▄' : bot ? '▀' : '█'; }
    lines.push(line);
  }
  return lines.join('\n');
}
