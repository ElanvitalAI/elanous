import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const BLOCK = 512;
const EXCLUDED = new Set(['.git', 'node_modules', '.DS_Store']);
const excluded = (name: string) => EXCLUDED.has(name) || name.startsWith('.env');

type Entry = { path: string; source: string; executable: boolean };

function tarPath(path: string): { name: string; prefix: string } {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: '' };
  for (let slash = path.lastIndexOf('/', path.length - 2); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
    const prefix = path.slice(0, slash);
    const name = path.slice(slash + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix };
  }
  throw new Error(`tar path exceeds ustar limits: ${path}`);
}

function text(header: Buffer, offset: number, width: number, value: string): void {
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length > width) throw new Error(`tar field exceeds ${width} bytes: ${value}`);
  bytes.copy(header, offset);
}

function octal(header: Buffer, offset: number, width: number, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value.toString(8).length > width - 1) {
    throw new Error(`tar numeric field exceeds ${width} bytes: ${value}`);
  }
  text(header, offset, width, value.toString(8).padStart(width - 1, '0'));
}

function headerFor(entry: Entry, size: number): Buffer {
  const header = Buffer.alloc(BLOCK);
  const { name, prefix } = tarPath(entry.path);
  text(header, 0, 100, name);
  octal(header, 100, 8, entry.executable ? 0o755 : 0o644);
  octal(header, 108, 8, 0);
  octal(header, 116, 8, 0);
  octal(header, 124, 12, size);
  octal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  text(header, 156, 1, '0');
  text(header, 257, 6, 'ustar');
  text(header, 263, 2, '00');
  text(header, 345, 155, prefix);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  text(header, 148, 8, `${checksum.toString(8).padStart(6, '0')}\0 `);
  return header;
}

/** Pack a directory as a reproducible ustar gzip archive; archive paths are relative to its root. */
export function packDirDeterministic(dir: string, opts?: {
  exclude?: RegExp;
  extraDirs?: ReadonlyArray<{ from: string; as: string }>;
}): Uint8Array {
  const root = lstatSync(dir);
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error(`not a directory: ${dir}`);
  const entries: Entry[] = [];
  function walk(source: string, relative: string, normalizeSkill?: string): void {
    for (const name of readdirSync(source)) {
      if (excluded(name)) continue;
      const path = relative ? `${relative}/${name}` : name;
      if (opts?.exclude) {
        opts.exclude.lastIndex = 0;
        if (opts.exclude.test(path)) continue;
      }
      const child = join(source, name);
      const stat = lstatSync(child);
      if (stat.isSymbolicLink()) throw new Error(`cannot pack symbolic link: ${path}`);
      if (stat.isDirectory()) {
        walk(child, path);
      } else if (stat.isFile()) {
        // Compare real directory entries: on a case-insensitive disk (macOS) existsSync('SKILL.md') is true for skill.md.
        const archivePath = normalizeSkill && name === 'skill.md' && relative === normalizeSkill &&
          !readdirSync(source).includes('SKILL.md') ? `${relative}/SKILL.md` : path;
        entries.push({ path: archivePath, source: child, executable: (stat.mode & 0o111) !== 0 });
      } else {
        throw new Error(`cannot pack non-regular file: ${path}`);
      }
    }
  }
  walk(dir, '');
  const destinations: string[] = [];
  for (const { from, as: destination } of opts?.extraDirs ?? []) {
    // Validate and check collisions on the same portable name written to ustar.
    const as = destination.replaceAll('\\', '/');
    if (!as || posix.isAbsolute(as) || as.split('/').some(part => !part || part === '.' || part === '..' || excluded(part)) || /[:\0]/.test(as)) {
      throw new Error(`bundle-conflict: invalid destination ${as}`);
    }
    if (destinations.some(path => as === path || as.startsWith(`${path}/`) || path.startsWith(`${as}/`)) ||
        existsSync(join(dir, ...as.split('/'))) ||
        entries.some(entry => entry.path === as || entry.path.startsWith(`${as}/`) || as.startsWith(`${entry.path}/`))) {
      throw new Error(`bundle-conflict: ${as}`);
    }
    const stat = lstatSync(from);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error(`not a directory or file: ${from}`);
    destinations.push(as);
    // A single file (e.g. a graph declaration) lands at exactly `as`.
    if (stat.isFile()) entries.push({ path: as, source: from, executable: (stat.mode & 0o111) !== 0 });
    else walk(from, as, as);
  }
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  for (let i = 1; i < entries.length; i++) {
    if (entries[i]?.path === entries[i - 1]?.path) throw new Error(`bundle-conflict: ${entries[i]?.path}`);
  }
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const contents = readFileSync(entry.source);
    blocks.push(headerFor(entry, contents.length));
    if (contents.length) {
      blocks.push(contents);
      const padding = (BLOCK - (contents.length % BLOCK)) % BLOCK;
      if (padding) blocks.push(Buffer.alloc(padding));
    }
  }
  blocks.push(Buffer.alloc(BLOCK * 2));
  const gzip = gzipSync(Buffer.concat(blocks));
  gzip.fill(0, 4, 8);
  gzip[9] = 255;
  return gzip;
}

// npm pack and GNU tar emit these descriptive fields. The reader only
// installs UTF-8 paths and file bytes, so ownership, times and labels are unused.
const ignoredPaxKeys = new Set([
  'mtime', 'atime', 'ctime', 'uid', 'gid', 'uname', 'gname', 'comment',
  'charset', // Describes file contents and has no effect on header names.
]);
// Ignore only bsdtar xattrs. Other SCHILY keys can change file size, type or device.
const ignoredPaxKeyPrefixes = ['LIBARCHIVE.xattr.', 'SCHILY.xattr.'];

/** Validate the entire ustar/GNU/PAX listing before installation. Extensions
 * can supply a name only. Never interpret link targets or override file sizes. */
export function readMarketTgz(bytes: Uint8Array, maxOutputLength: number) {
  const tar = gunzipSync(bytes, { maxOutputLength });
  const entries: { path: string; directory: boolean; data: Buffer }[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const field = (raw: Buffer) => {
    const end = raw.indexOf(0);
    return decoder.decode(end < 0 ? raw : raw.subarray(0, end));
  };
  function number(raw: Buffer) {
    const digits = field(raw).trim();
    if (!/^[0-7]+$/.test(digits)) throw new Error('invalid tar number');
    return parseInt(digits, 8);
  }
  function parsePax(data: Buffer) {
    let size: number | undefined;
    let path: string | undefined;
    // PAX lengths include the decimal length, space and newline, in bytes.
    for (let start = 0; start < data.length;) {
      const space = data.indexOf(0x20, start);
      if (space <= start) throw new Error('invalid PAX length');
      const digits = data.toString('latin1', start, space);
      const end = start + Number(digits);
      if (!/^\d+$/.test(digits) || end > data.length || end <= space + 1 || data[end - 1] !== 0x0a) {
        throw new Error('invalid PAX length');
      }
      const record = data.subarray(space + 1, end - 1);
      const equals = record.indexOf(0x3d);
      if (equals <= 0) throw new Error('invalid PAX record');
      const key = record.toString('latin1', 0, equals);
      if (key === 'path') {
        if (path !== undefined) throw new Error('duplicate PAX path');
        path = decoder.decode(record.subarray(equals + 1));
      } else if (key === 'hdrcharset') {
        if (record.toString('latin1', equals + 1) !== 'ISO-IR 10646 2000 UTF-8') {
          throw new Error('unsupported PAX hdrcharset');
        }
      } else if (key === 'size') {
        const digits = record.toString('latin1', equals + 1);
        const value = Number(digits);
        if (size !== undefined || !/^(?:0|[1-9]\d*)$/.test(digits) || !Number.isSafeInteger(value)) {
          throw new Error('invalid PAX size');
        }
        size = value;
      } else if (!ignoredPaxKeys.has(key) && !ignoredPaxKeyPrefixes.some(
        prefix => key.length > prefix.length && key.startsWith(prefix),
      )) {
        throw new Error('unsupported PAX key');
      }
      start = end;
    }
    return { path, size };
  }
  const maxExtensionBytes = 64 * 1024; // GNU L and PAX x body, including framing
  let pending: { path?: string; size?: number } | undefined;
  for (let offset = 0; offset + BLOCK <= tar.length;) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every(byte => !byte)) {
      if (pending || tar.length % BLOCK || tar.length - offset < BLOCK * 2 || tar.subarray(offset).some(Boolean)) break;
      return entries;
    }
    const checksum = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 0x20 : byte), 0);
    const gnu = header.toString('latin1', 257, 265) === 'ustar  \0';
    if (checksum !== number(header.subarray(148, 156)) || (!gnu && header.toString('latin1', 257, 263) !== 'ustar\0')) {
      throw new Error('invalid ustar header');
    }
    const type = field(header.subarray(156, 157));
    const directory = type === '5';
    // Reject global PAX (g): metadata must never carry over to later entries.
    const extension = type === 'L' || type === 'x';
    if (!extension && !directory && type !== '0' && type !== '') throw new Error('artifact contains links or special files');
    const size = number(header.subarray(124, 136));
    // Both readers must agree on where file data ends and the next header starts.
    if (pending?.size !== undefined && pending.size !== size) throw new Error('PAX size mismatch');
    offset += BLOCK;
    if ((directory && size) || offset + size > tar.length) break;
    const data = tar.subarray(offset, offset + size);
    offset += Math.ceil(size / BLOCK) * BLOCK;
    if (extension) {
      if (pending || !size || size > maxExtensionBytes) throw new Error('invalid tar extension');
      if (type === 'L') {
        if (data[size - 1] !== 0) throw new Error('invalid GNU long name');
        pending = { path: decoder.decode(data.subarray(0, -1)) };
      } else {
        pending = parsePax(data);
      }
      continue;
    }
    // GNU uses the ustar prefix area for other fields. A replaced name may
    // have been cut mid-codepoint at the fixed header's byte boundary.
    const prefix = !gnu && pending?.path === undefined ? field(header.subarray(345, 500)) : '';
    const path = pending?.path ?? ((prefix ? prefix + '/' : '') + field(header.subarray(0, 100)));
    pending = undefined;
    if (directory && (path === '.' || path === './')) continue;
    const stripped = path.replace(/^\.\//, '');
    const relative = directory ? stripped.replace(/\/$/, '') : stripped;
    if (/[\\:\x00-\x1f]/.test(relative) || relative.split('/').some(part =>
      !part || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
      throw new Error('unsafe plugin path: ' + path);
    }
    entries.push({ path: relative, directory, data });
  }
  throw new Error('truncated or malformed tar archive');
}
