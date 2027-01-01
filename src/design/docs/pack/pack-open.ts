const MANIFEST_NAME = 'elanous-project.json';
const PROJECT_FORMAT_VERSION = '1.0';
const PROJECT_FORMAT = 'elanous-project';
/** Why a file does not open. Each is a key of the page's word list (words/pack-look-first.ts), never a sentence of the file. */
export const PACK_NOT_OPENED = Object.freeze({
  notOne: 'This is not an Elanous project file.',
  newer: 'This file was made with a newer Elanous. Update Elanous, then open it again.',
  tooLarge: 'This file is too large to open here.',
  notHere: 'A project file cannot be opened in this browser.',
});

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
interface PackFile { path: string; kind: string; bytes: number; sha256: string; [key: string]: Json }
interface PackManifest {
  format: string;
  formatVersion: string;
  needs: string[];
  project: { id: string; name: string; madeAt: string; madeBy?: string; [key: string]: Json | undefined };
  files: PackFile[];
  map: Json;
  boards: Json;
  structure: Json;
  collaboration: Json;
  state: Json;
  'left out': Json;
  thumbnail: Json;
  [key: string]: unknown;
}

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const version = (v: unknown): [bigint, bigint] | null => {
  if (typeof v !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(v)) return null;
  const [major, minor] = v.split('.');
  return [BigInt(major!), BigInt(minor!)];
};
const safePath = (path: string): boolean => path.length > 0 && !path.startsWith('/') && !path.includes('\\') && !/^[a-z]:/iu.test(path) && !path.split('/').some((part) => part === '..' || part === '.' || part === '') && !path.includes('\0');

function readManifest(text: string): { ok: true; manifest: PackManifest } | { ok: false; errors: string[] } {
  try {
    const value: unknown = JSON.parse(text);
    if (!object(value) || value.format !== PROJECT_FORMAT) return { ok: false, errors: ['Not an Elanous project manifest'] };
    const errors: string[] = [];
    if (!version(value.formatVersion)) errors.push('Invalid formatVersion');
    if (!Array.isArray(value.needs) || !value.needs.every((n) => typeof n === 'string' && n.length > 0)) errors.push('Invalid needs');
    const p = value.project;
    if (!object(p) || !['id', 'name', 'madeAt'].every((k) => typeof p[k] === 'string' && (p[k] as string).length > 0) || (p.madeBy !== undefined && typeof p.madeBy !== 'string')) errors.push('Invalid project');
    if (!Array.isArray(value.files)) errors.push('Invalid files');
    else {
      const paths = new Set<string>();
      for (const file of value.files) {
        if (!object(file) || typeof file.path !== 'string' || !safePath(file.path) || typeof file.kind !== 'string' || !file.kind || !Number.isSafeInteger(file.bytes) || (file.bytes as number) < 0 || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(file.sha256)) { errors.push('Invalid file'); continue; }
        if (paths.has(file.path)) errors.push('Duplicate file path: ' + file.path);
        paths.add(file.path);
      }
    }
    for (const key of ['map', 'boards', 'structure', 'collaboration', 'state', 'left out', 'thumbnail']) if (!(key in value)) errors.push('Missing ' + key);
    return errors.length ? { ok: false, errors } : { ok: true, manifest: value as unknown as PackManifest };
  } catch {
    return { ok: false, errors: ['Invalid JSON'] };
  }
}

function canOpen(manifest: PackManifest): { ok: true } | { ok: false; message: string } {
  const fileVersion = version(manifest.formatVersion);
  const readerVersion = version(PROJECT_FORMAT_VERSION);
  if (!fileVersion || !readerVersion) throw new Error('Invalid version');
  if (fileVersion[0] > readerVersion[0]) return { ok: false, message: PACK_NOT_OPENED.newer };
  return { ok: true };
}

// not-policy: a browser preview must remain bounded before any archive entry is inflated.
export const PACK_LIMITS = Object.freeze({ archiveBytes: 50 * 1024 * 1024, entryBytes: 10 * 1024 * 1024, totalBytes: 40 * 1024 * 1024 });

export interface OpenPackFile {
  readonly path: string;
  readonly kind: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly changed: boolean;
  readonly text?: string;
  readonly blob?: Blob;
}
export interface OpenPack {
  readonly name: string;
  readonly manifest: PackManifest;
  readonly files: readonly OpenPackFile[];
  readonly map: unknown;
  readonly readOnly: true;
}

export class PackOpenError extends Error {
  constructor(message: string = PACK_NOT_OPENED.notOne) { super(message); this.name = 'PackOpenError'; }
}

const bytesOf = (input: Blob | ArrayBuffer | Uint8Array): Promise<Uint8Array> =>
  input instanceof Blob ? input.arrayBuffer().then((value) => new Uint8Array(value)) : Promise.resolve(input instanceof Uint8Array ? input : new Uint8Array(input));

async function digest(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const value = await globalThis.crypto.subtle.digest('SHA-256', bytes as BufferSource);
    return [...new Uint8Array(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  throw new PackOpenError(PACK_NOT_OPENED.notHere);
}

const textKind = (kind: string): boolean => kind === 'markdown' || kind === 'mermaid' || kind === 'canvas' || kind === 'drawio' || kind === 'plantuml' || kind === 'board' || kind === 'excalidraw';
const ZIP_LOCAL = 0x04034b50;
const readU16 = (view: DataView, offset: number): number => view.getUint16(offset, true);
const readU32 = (view: DataView, offset: number): number => view.getUint32(offset, true);

interface ZipEntry { readonly dir: boolean; readonly method: number; readonly compressed: Uint8Array; readonly bytes: number }

function zipEntries(archive: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, ZipEntry>();
  let offset = 0;
  while (offset + 30 <= archive.byteLength && readU32(view, offset) === ZIP_LOCAL) {
    const flags = readU16(view, offset + 6);
    if ((flags & 1) !== 0 || (flags & 8) !== 0) throw new PackOpenError();
    const method = readU16(view, offset + 8);
    const compressedBytes = readU32(view, offset + 18);
    const bytes = readU32(view, offset + 22);
    const nameBytes = readU16(view, offset + 26);
    const extraBytes = readU16(view, offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameBytes + extraBytes;
    const dataEnd = dataStart + compressedBytes;
    if (dataEnd > archive.byteLength) throw new PackOpenError();
    const name = decoder.decode(archive.subarray(nameStart, nameStart + nameBytes));
    if (entries.has(name)) throw new PackOpenError();
    entries.set(name, { dir: name.endsWith('/'), method, compressed: archive.slice(dataStart, dataEnd), bytes });
    offset = dataEnd;
  }
  if (entries.size === 0) throw new PackOpenError();
  return entries;
}

/** Never holds more than `most` bytes: what the file says of its own sizes is not believed. */
async function inflate(entry: ZipEntry, most: number = PACK_LIMITS.entryBytes): Promise<Uint8Array> {
  if (entry.method === 0) {
    if (entry.compressed.byteLength > most) throw new PackOpenError(PACK_NOT_OPENED.tooLarge);
    return entry.compressed.slice();
  }
  if (entry.method !== 8) throw new PackOpenError();
  if (typeof DecompressionStream === 'undefined') throw new PackOpenError(PACK_NOT_OPENED.notHere);
  const source = new Blob([entry.compressed.slice().buffer as ArrayBuffer]).stream();
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > most) { void reader.cancel().catch(() => undefined); throw new PackOpenError(PACK_NOT_OPENED.tooLarge); }
    pieces.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) { whole.set(piece, at); at += piece.byteLength; }
  return whole;
}

/** Opens an Elanous archive into memory only. Nothing in the archive is executed or written to disk. */
export async function openPack(input: Blob | ArrayBuffer | Uint8Array, name = 'project.elanous'): Promise<OpenPack> {
  // Asked before a byte of it is read.
  if ((input instanceof Blob ? input.size : input.byteLength) > PACK_LIMITS.archiveBytes) throw new PackOpenError(PACK_NOT_OPENED.tooLarge);
  try { return await readPack(await bytesOf(input), name); } catch (error) {
    // A broken archive fails somewhere inside the browser, in the browser's own words.
    throw error instanceof PackOpenError ? error : new PackOpenError();
  }
}

async function readPack(archive: Uint8Array, name: string): Promise<OpenPack> {
  const entries = zipEntries(archive);
  const names = [...entries.keys()];
  const mimetype = entries.get('mimetype');
  if (names[0] !== 'mimetype' || !mimetype || mimetype.dir) throw new PackOpenError();
  const mime = new TextDecoder().decode(await inflate(mimetype));
  if (mime.trim() !== 'application/vnd.elanous.project+zip') throw new PackOpenError();
  const manifestEntry = entries.get(MANIFEST_NAME);
  if (!manifestEntry || manifestEntry.dir) throw new PackOpenError();
  let manifest: PackManifest;
  try {
    const checked = readManifest(new TextDecoder().decode(await inflate(manifestEntry)));
    if (!checked.ok) throw new Error();
    manifest = checked.manifest;
    const supported = canOpen(manifest);
    if (!supported.ok) throw new PackOpenError(supported.message);
  } catch (error) {
    if (error instanceof PackOpenError) throw error;
    throw new PackOpenError();
  }
  let total = 0;
  const files: OpenPackFile[] = [];
  for (const row of manifest.files) {
    const entry = entries.get(row.path);
    if (!entry || entry.dir) throw new PackOpenError();
    if (row.bytes > PACK_LIMITS.entryBytes || (total += row.bytes) > PACK_LIMITS.totalBytes) throw new PackOpenError(PACK_NOT_OPENED.tooLarge);
    const content = await inflate(entry);
    if (content.byteLength !== row.bytes || content.byteLength !== entry.bytes) throw new PackOpenError();
    const sha256 = await digest(content);
    const changed = sha256 !== row.sha256;
    files.push({ path: row.path, kind: row.kind, bytes: content.byteLength, sha256, changed, ...(textKind(row.kind) ? { text: new TextDecoder().decode(content) } : { blob: new Blob([content.slice().buffer as ArrayBuffer]) }) });
  }
  return { name: name.replace(/\.elanous$/iu, '') || name, manifest, files, map: manifest.map, readOnly: true };
}
