// MADE-SAYS-WHAT-IS-THERE — before the chat says «made», the thing is opened and read. A frame with a title and a text box is a frame.
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import policy from '../../../graphs/policies/made-check.yaml';

export interface MadePage { state: 'empty' | 'frame' | 'filled'; chars: number; blocks: number }
export type MadeFileKind = 'image' | 'model' | 'script' | 'executable';

const ARTIFACT_EXTENSIONS = new Map<string, MadeFileKind>([
  ...policy.artifacts.images.map((ext: string) => [ext, 'image'] as const),
  ...policy.artifacts.models.map((ext: string) => [ext, 'model'] as const),
  ...policy.artifacts.scripts.map((ext: string) => [ext, 'script'] as const),
  ...policy.artifacts.executables.map((ext: string) => [ext, 'executable'] as const),
]);

const NOT_READ = /<(script|style|template|noscript|head|button|select|textarea|option|output|label|svg)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;
/** Elements a visitor does not see: the `hidden` attribute, `display:none`, `visibility:hidden` written on the element. */
const HIDDEN = /<([a-z][\w-]*)\b(?=[^>]*(?:\shidden(?=[\s=>\/])|style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden)))[^>]*>[\s\S]*?<\/\1\s*>/gi;
const words = (html: string): string => html.replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, '');

/** What a visitor would find on the page. A page drawn by its own script (an app root and a bundle) cannot be judged from its text. */
export function readMadePage(html: string): MadePage & { drawnByScript?: true } {
  if (!html.trim()) return { state: 'empty', chars: 0, blocks: 0 };
  const seen = html.replace(NOT_READ, ' ').replace(HIDDEN, ' ');
  const chars = words(seen).length;
  const blocks = [...seen.matchAll(/<(h[1-6]|p|li|td|figcaption|blockquote|dt|dd|a)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].filter((m) => words(m[2]!).length > 0).length
    + (seen.match(/<(img|picture|video|canvas)\b/gi)?.length ?? 0);
  const filled = chars >= policy.page.min_chars && blocks >= policy.page.min_blocks;
  const drawnByScript = !filled && /<div\b[^>]*\bid=["'](root|app|__next)["'][^>]*>\s*<\/div>/i.test(html) && /<script\b[^>]*\bsrc=/i.test(html);
  return { state: filled ? 'filled' : 'frame', chars, blocks, ...(drawnByScript ? { drawnByScript: true as const } : {}) };
}

/** The file as it is on disk now · null = there is none, or it cannot be opened as its kind. */
export function readMadeFile(path: string): MadePage | null {
  let size: number;
  let mode = 0;
  try { const s = statSync(path); if (!s.isFile()) return null; size = s.size; mode = s.mode; } catch { return null; }
  if (size === 0) return { state: 'empty', chars: 0, blocks: 0 };
  if (/\.html?$/i.test(path)) {
    const fd = openSync(path, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(size, policy.page.read_bytes));
      const read = readMadePage(buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, 0)));
      return read.drawnByScript ? null : read;
    } finally { closeSync(fd); }
  }
  const kind = madeFileKind(path, mode);
  if (!kind || size > policy.artifacts.read_bytes) return null;
  try {
    const bytes = readFileSync(path);
    return opensAs(bytes, kind, mode, path) ? { state: 'filled', chars: 1, blocks: 1 } : null;
  } catch { return null; }
}

/** «Could not open» is said only of a file whose NAME promises a kind and which is missing, empty or small enough to have been
 * read whole. A large picture is not read, and on a Windows folder every file carries the executable bit: neither is a fault. */
export function isMadeArtifactPath(path: string): boolean {
  const named = ARTIFACT_EXTENSIONS.has(extensionOf(path));
  try {
    const { size, mode } = statSync(path);
    // A program without an extension: marked by whoever made it (0755), not by a folder that marks every file (0777).
    const program = !basename(path).includes('.') && (mode & 0o111) !== 0 && (mode & 0o777) !== 0o777;
    return (named || program) && size <= policy.artifacts.read_bytes;
  } catch { return named; }
}

const extensionOf = (path: string): string => path.toLowerCase().split('.').pop() ?? '';

function madeFileKind(path: string, mode: number): MadeFileKind | null {
  return ARTIFACT_EXTENSIONS.get(extensionOf(path)) ?? (mode & 0o111 ? 'executable' : null);
}

function opensAs(bytes: Buffer, kind: MadeFileKind, mode: number, path: string): boolean {
  if (!bytes.length) return false;
  if (kind === 'image') return opensImage(bytes);
  if (kind === 'model') return opensModel(bytes, path);
  if (kind === 'script') return opensScript(bytes, path);
  return opensExecutable(bytes, mode);
}

function opensImage(bytes: Buffer): boolean {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    let at = 8, idat = false, iend = false, dimensions = false;
    while (at + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(at); if (at + 12 + length > bytes.length) return false;
      const type = bytes.subarray(at + 4, at + 8).toString('ascii');
      if (type === 'IHDR') dimensions = length === 13 && bytes.readUInt32BE(at + 8) > 0 && bytes.readUInt32BE(at + 12) > 0;
      if (type === 'IDAT') idat = true;
      if (type === 'IEND') { iend = length === 0; break; }
      at += 12 + length;
    }
    return dimensions && idat && iend;
  }
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return bytes.lastIndexOf(Buffer.from([0xff, 0xd9])) > 2; // cameras and editors write their own data after the end mark
  if (bytes.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/)) return bytes.length >= 10 && bytes.readUInt16LE(6) > 0 && bytes.readUInt16LE(8) > 0;
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return bytes.length >= 16;
  const svg = bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?[^>]*>)+/i, '').trim();
  return /^<svg\b[\s\S]*(?:<\/svg>|\/>)\s*(?:<!--[\s\S]*?-->\s*)*$/i.test(svg);
}

function opensModel(bytes: Buffer, path: string): boolean {
  if (bytes.subarray(0, 4).toString('ascii') === 'glTF') {
    if (bytes.length < 20 || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) > bytes.length || bytes.subarray(16, 20).toString('ascii') !== 'JSON') return false;
    const length = bytes.readUInt32LE(12); if (20 + length > bytes.length) return false;
    try { return Boolean(JSON.parse(bytes.subarray(20, 20 + length).toString('utf8'))?.asset?.version); } catch { return false; }
  }
  // A binary STL: 80 free bytes, the number of triangles, 50 bytes for each.
  if (bytes.length > 84 && bytes.length === 84 + 50 * bytes.readUInt32LE(80)) return true;
  // Blender packs its files (gzip, later zstd): unpacked, they begin with their own name.
  if (extensionOf(path) === 'blend') {
    const zstd = bytes.subarray(0, 4).equals(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]));
    if (zstd || (bytes[0] === 0x1f && bytes[1] === 0x8b)) {
      try { return Buffer.from(zstd ? Bun.zstdDecompressSync(new Uint8Array(bytes)) : Bun.gunzipSync(new Uint8Array(bytes))).subarray(0, 7).toString('ascii') === 'BLENDER'; } catch { return false; }
    }
  }
  const text = bytes.toString('utf8');
  try { const doc = JSON.parse(text); if (doc?.asset?.version && (Array.isArray(doc.meshes) || Array.isArray(doc.nodes))) return true; } catch { /* try text formats */ }
  if (/^\s*(?:#|mtllib|usemtl|v\s+)/m.test(text) && /^\s*v\s+-?\d/m.test(text)) return true;
  if (/^\s*solid\b/i.test(text) && /\bfacet\s+normal\b/i.test(text) && /\bendsolid\b/i.test(text)) return true;
  if (/^ply\s*\r?\n/i.test(text) && /\bend_header\b/i.test(text) && /\belement\s+vertex\s+[1-9]\d*/i.test(text)) return true;
  return bytes.subarray(0, 21).toString('ascii') === 'Kaydara FBX Binary  ' || /FBXHeaderExtension/.test(text) || bytes.subarray(0, 7).toString('ascii') === 'BLENDER';
}

function opensScript(bytes: Buffer, path: string): boolean {
  if (bytes.includes(0)) return false;
  const source = bytes.toString('utf8');
  const ext = path.toLowerCase().split('.').pop() ?? '';
  if (!/\S/.test(source)) return false;
  if (!['js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx'].includes(ext)) return true;
  try {
    new Bun.Transpiler({ loader: ext === 'tsx' ? 'tsx' : ['js', 'mjs', 'cjs', 'jsx'].includes(ext) ? 'jsx' : 'ts' }).transformSync(source);
    return true;
  } catch { return false; }
}

function opensExecutable(bytes: Buffer, mode: number): boolean {
  const magic = bytes.subarray(0, 4);
  const binary = magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) || magic.equals(Buffer.from([0x4d, 0x5a])) || magic.equals(Buffer.from([0x00, 0x61, 0x73, 0x6d])) || magic.equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe]));
  return binary || ((mode & 0o111) !== 0 && bytes.subarray(0, 2).toString('ascii') === '#!');
}
