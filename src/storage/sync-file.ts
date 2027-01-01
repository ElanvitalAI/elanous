// SETTINGS-SURVIVE-A-POWER-CUT — a small file that is replaced as a whole and must still be readable after the power went out.
//
// S: settings are written beside the file and renamed over it. C: without a flush the new name can reach the disk before its bytes; after a hard
// switch-off the file holds zeros, was read as «no settings», and the next save wrote that down. A: flush before the rename, keep the last flushed
// text in a second file, read that one when the first cannot be read, and never replace an unreadable file without a copy of it beside.
import fs, { closeSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { debug } from '../debug/log.js';

/** A file system that cannot flush is no reason to lose the text. */
export function flush(fd: number): boolean { try { fsyncSync(fd); return true; } catch { return false; } }
function flushFolder(dir: string): void {
  if (process.platform === 'win32') return; // Windows cannot open a folder for this
  try { const fd = openSync(dir, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } } catch { /* this file system cannot */ }
}

/** Replaces a file as a whole. True: its bytes were on the disk before it took the name. `staged` runs when the text is written and not yet in place. */
export function putFile(path: string, text: string | Uint8Array, opts: { safe?: boolean; mode?: number; staged?: () => void } = {}): boolean {
  const id = randomUUID().slice(0, 8);
  const tmp = path.endsWith('.kept')
    ? join(dirname(path), `.kept-${process.pid}-${id}`)
    : path.endsWith('config.json') ? `${path}.tmp-${process.pid}-${id}` : `${path}.${process.pid}.${id}.tmp`;
  try {
    const fd = openSync(tmp, 'wx', opts.mode ?? 0o666);
    let there = false;
    try { const bytes = typeof text === 'string' ? Buffer.from(text, 'utf8') : text; for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at); if (opts.safe !== false) { fsyncSync(fd); there = true; } } finally { closeSync(fd); }
    opts.staged?.();
    fs.renameSync(tmp, path);
    if (there) flushFolder(dirname(path));
    return there;
  } catch (error) { rmSync(tmp, { force: true }); throw error; }
}

/** Undefined: this text is not what the file should hold. */
type Parse<T> = (text: string) => T | undefined;
export type Kept<T> = { value: T; from: 'file' | 'kept' } | 'missing' | 'unreadable';

/** The last flushed text. A file of its own and not a second name: other programs write settings in place. */
export const keptPathOf = (path: string): string => `${path}.kept`;

function readOne<T>(path: string, parse: Parse<T>): { value: T } | 'missing' | 'unreadable' {
  for (let tries = 0; ; tries++) {
    try {
      const text = readFileSync(path, 'utf8');
      try { const value = parse(text); return value === undefined ? 'unreadable' : { value }; } catch { return 'unreadable'; }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
      if (process.platform !== 'win32' || tries >= 10) return 'unreadable';
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); // Windows: held for a moment by a virus scanner or another program
    }
  }
}

/** A file that is gone was taken away on purpose: only one that is there and cannot be read is answered from the kept text. */
export function readKept<T>(path: string, parse: Parse<T>): Kept<T> {
  const own = readOne(path, parse);
  if (typeof own === 'object') return { ...own, from: 'file' };
  if (own === 'missing') return own;
  const kept = readOne(keptPathOf(path), parse);
  return typeof kept === 'object' ? { ...kept, from: 'kept' } : 'unreadable';
}

/** Both files beside a file of settings can hold a key: read by their owner only, whatever rights the file itself has. */
const OWN = 0o600; // not-policy: the file mode «its owner only»
/** Time to look for what is missing; after it the broken copy goes with the next save. Shorter would throw it away with the very save that made it. */
const ASIDE_MS = 14 * 24 * 60 * 60_000; // not-policy: two weeks, a safety net and no setting of the person
/** What a save left when the power went out in the middle of it. An hour: no save of another program is that slow. */
const LEFT_MS = 60 * 60_000; // not-policy: far longer than any write takes

function dropOldAsides(path: string, now = Date.now()): void {
  const dir = dirname(path), name = basename(path);
  try {
    for (const file of readdirSync(dir)) {
      if (!file.startsWith(`${name}.`)) continue;
      const rest = file.slice(name.length), most = rest.startsWith('.unreadable-') ? ASIDE_MS : /^\.\d+\.[0-9a-f]{8}\.tmp$/u.test(rest) ? LEFT_MS : null;
      if (most !== null && now - statSync(join(dir, file)).mtimeMs > most) rmSync(join(dir, file), { force: true });
    }
  } catch { /* the next save */ }
}

/** Copies an unreadable file beside itself, once for the same bytes. Throws when that is not possible: then it must not be replaced. */
function setAside(path: string, parse: Parse<unknown>): void {
  if (readOne(path, parse) !== 'unreadable') return;
  if (statSync(path).size === 0) { if (existsSync(keptPathOf(path))) debug.log('settings', 'file-was-empty', { file: basename(path) }); return; } // nothing to copy
  const bytes = readFileSync(path);
  const aside = `${path}.unreadable-${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}`;
  if (!existsSync(aside)) putFile(aside, bytes, { mode: OWN });
  else { const now = new Date(); utimesSync(aside, now, now); } // the same damage again: its two weeks begin now
}

/** Call it under the lock of the file. `renew`: only a kept text that is there is brought up to date (a file on its way to another place has none). */
export function writeKept(path: string, text: string, parse: Parse<unknown>, opts: { mode?: number; staged?: () => void; renew?: boolean } = {}): void {
  setAside(path, parse);
  putFile(path, text, opts);
  dropOldAsides(path);
  const kept = keptPathOf(path);
  if (opts.renew && !existsSync(kept)) return;
  try { if (parse(text) === undefined) return; } catch { return; } // not readable itself: the earlier one stays
  // The kept text is the text just saved or none: a key the person took out may not live on in it.
  try { putFile(kept, text, { mode: OWN }); } catch { rmSync(kept, { force: true }); }
}

/** After a file was put in place in another way: its kept text says the same, or goes with it. */
export function keptFollows(path: string): void {
  const kept = keptPathOf(path);
  if (!existsSync(kept)) return;
  try { putFile(kept, readFileSync(path, 'utf8'), { mode: OWN }); } catch { rmSync(kept, { force: true }); }
}

/** For a file of settings: one JSON object. */
export const jsonObject = (text: string): Record<string, unknown> | undefined => {
  const value: unknown = JSON.parse(text);
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
};


/** Flush a completed staging file before publishing it. */
export function syncFile(path: string): void {
  const fd = openSync(path, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** Directory sync is not supported by every filesystem or by Windows. */
export function syncDirectory(path: string): void {
  if (process.platform === 'win32') return;
  try {
    const fd = openSync(path, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EISDIR' && code !== 'EBADF') throw error;
  }
}
