/**
 * The undo and redo steps of a board: `.elanous/design/history/<board>/`, beside the boards and not in them. The board's own file names its
 * steps, newest last, so board and order change in one atomic write. A step is a small file; what is large in it (a picture, a frame) lies next
 * to it once, named by its content, for all steps. Limits: design-history-policy.json.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import policy from './design-history-policy.json';

export interface StepRef { readonly step: string }
/** A step already kept, a whole old board (as older versions wrote it), or one still lying in a large old file. */
export type StepEntry = StepRef | (() => unknown) | object;
export interface BoardSteps<T = StepEntry> { readonly undo: readonly T[]; readonly redo: readonly T[] }
interface StepFile { readonly parts: readonly (readonly [name: string, bytes: number])[]; readonly board: unknown }

const PART = 'elanous-part:', NAME = /^[0-9a-f]{64}$/u;
const nameOf = (text: string): string => createHash('sha256').update(text).digest('hex');
const isRef = (entry: unknown): entry is StepRef => !!entry && typeof entry === 'object' && NAME.test(String((entry as { step?: unknown }).step));

export function writeFileAtomic(target: string, content: string): void {
  const next = join(dirname(target), `.board-${randomUUID()}.tmp`);
  try {
    writeFileSync(next, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(next, target);
  } catch (error) { rmSync(next, { force: true }); throw error; }
}

export function boardHistory(dir: string) {
  const known = new Set<string>(), steps = new Map<string, StepFile & { readonly bytes: number }>();
  const read = (name: string): string | null => {
    if (!NAME.test(name)) return null;
    try { const text = readFileSync(join(dir, name), 'utf8'); return nameOf(text) === name ? text : null; } catch { return null; }
  };
  const write = (text: string): string => {
    const name = nameOf(text);
    if (!known.has(name)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      let there = false;
      try { there = lstatSync(join(dir, name)).isFile(); } catch { /* new */ }
      if (!there) writeFileAtomic(join(dir, name), text);
      known.add(name);
    }
    return name;
  };
  const step = (ref: StepRef): (StepFile & { readonly bytes: number }) | null => {
    const had = steps.get(ref.step);
    if (had) return had;
    const text = read(ref.step);
    if (text === null) return null;
    const file = { ...JSON.parse(text) as StepFile, bytes: Buffer.byteLength(text) };
    steps.set(ref.step, file);
    return file;
  };

  const put = (board: unknown): StepRef => {
    const parts = new Map<string, number>();
    const part = (text: string): string => {
      const name = write(text);
      parts.set(name, Buffer.byteLength(text));
      return PART + name;
    };
    const cut = (value: unknown): unknown => {
      if (typeof value === 'string') return value.length >= policy.partChars || value.startsWith(PART) ? part(JSON.stringify(value)) : value;
      if (Array.isArray(value)) return value.map(item => {
        const small = cut(item);
        if (!small || typeof small !== 'object') return small;
        const text = JSON.stringify(small);
        return text.length >= policy.partChars ? part(text) : small;
      });
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, cut(item)]));
      return value;
    };
    const small = cut(board);
    return { step: write(JSON.stringify({ parts: [...parts], board: small } satisfies StepFile)) };
  };

  const whole = (entry: StepEntry): unknown => typeof entry === 'function' ? (entry as () => unknown)() : entry;

  return {
    put,
    /** The board of this step; null when a file of it is gone. */
    board(entry: StepEntry): unknown {
      const found = whole(entry);
      if (!isRef(found)) return found;
      const file = step(found);
      if (!file) return null;
      let lost = false;
      const fill = (value: unknown): unknown => {
        if (typeof value === 'string') {
          if (!value.startsWith(PART)) return value;
          const text = read(value.slice(PART.length));
          if (text === null) { lost = true; return null; }
          const held = JSON.parse(text) as unknown;
          return typeof held === 'string' ? held : fill(held);
        }
        if (Array.isArray(value)) return value.map(fill);
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)]));
        return value;
      };
      const board = fill(file.board);
      return lost ? null : board;
    },
    /** The steps nearest to now, within the limits; whole old boards among them become steps. */
    within(all: BoardSteps): BoardSteps<StepRef> {
      const kept = { undo: [] as StepRef[], redo: [] as StepRef[] }, open = { undo: true, redo: true }, seen = new Set<string>();
      let count = 0, bytes = 0;
      fill: for (let back = 1; open.undo || open.redo; back++) for (const side of ['undo', 'redo'] as const) {
        const entry = open[side] ? all[side].at(-back) : undefined;
        if (entry === undefined) { open[side] = false; continue; }
        if (count >= policy.maxSteps) break fill;
        const found = whole(entry), ref = isRef(found) ? { step: found.step } : put(found), file = step(ref);
        if (!file) { open[side] = false; continue; } // its file is gone, so nothing older can be reached
        const more = [[ref.step, file.bytes] as const, ...file.parts].filter(([name]) => !seen.has(name));
        const size = more.reduce((sum, [, one]) => sum + one, 0);
        if (count > 0 && bytes + size > policy.maxBytes) break fill;
        for (const [name] of more) seen.add(name);
        count++; bytes += size;
        kept[side].unshift(ref);
      }
      return kept;
    },
    /** After the board's file names these steps: the files of all others go. */
    sweep(kept: BoardSteps<StepRef>): void {
      const used = new Set<string>();
      for (const ref of [...kept.undo, ...kept.redo]) { used.add(ref.step); for (const [name] of step(ref)?.parts ?? []) used.add(name); }
      let names: string[];
      try { names = readdirSync(dir); } catch { return; }
      if (!used.size) { rmSync(dir, { recursive: true, force: true }); return; }
      for (const name of names) if (!used.has(name)) rmSync(join(dir, name), { force: true });
    },
  };
}

/** One writer of a board at a time, over all programs of this computer. */
export function withBoardLock<T>(path: string, run: () => T): T {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const mine = `${process.pid} ${randomUUID()}`, until = Date.now() + policy.lockWaitMs;
  const holder = (at: string): string | null => { try { return readFileSync(at, 'utf8'); } catch { return null; } };
  const left = (text: string): boolean => {
    try { if (Date.now() - statSync(path).mtimeMs > policy.lockStaleMs) return true; } catch { return false; }
    const pid = Number(text.split(' ')[0]);
    if (!Number.isInteger(pid) || pid <= 0) return false; // being written just now
    try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
  };
  for (;;) {
    try { writeFileSync(path, mine, { flag: 'wx', mode: 0o600 }); break; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EBUSY') throw error; // the last two: Windows, while the other one removes it
    }
    const text = holder(path);
    if (text !== null && left(text)) {
      const aside = `${path}.${randomUUID()}`;
      try {
        renameSync(path, aside);
        // Somebody else was faster and this is already the next writer's lock: it goes back.
        if (holder(aside) === text) rmSync(aside, { force: true }); else renameSync(aside, path);
      } catch { /* gone already */ }
      continue;
    }
    if (Date.now() > until) throw new Error('another program is writing this design board; try again');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, policy.lockPollMs); // wait-reason: the store is synchronous and another program holds this board for the length of one write; ends at lockWaitMs
  }
  try { return run(); } finally { if (holder(path) === mine) rmSync(path, { force: true }); }
}

/**
 * A board's file. Up to 0.4.31 every step lay in it as a whole board, and such a file can be larger than the memory: of a large one only the
 * board is read, and each step waits in the file until it is asked for. Older versions wrote it with JSON.stringify(…, 2) and the steps last;
 * a line break inside a text is escaped there, so these beginnings of a line cannot be anything else.
 */
export function readBoardFile(path: string): { readonly text: string; readonly steps?: () => BoardSteps } {
  const size = statSync(path).size;
  if (size <= policy.wholeReadBytes) return { text: readFileSync(path, 'utf8') };
  let cut = -1;
  find(path, 0, ['\n  "history": {'], (_, at) => { cut = at; return false; });
  // No past in it, or a small one: the board itself is this large.
  if (cut < 0 || size - cut <= policy.wholeReadBytes / 4) return { text: readFileSync(path, 'utf8') };
  debug.log('design.store', 'large-old-file', { bytes: size, boardBytes: cut });
  return { text: `${slice(path, 0, cut).replace(/,$/u, '')}\n}`, steps: () => {
    const undo: OldStep[] = [], redo: OldStep[] = [];
    let side = undo, begin = -1;
    find(path, cut, ['\n    "redo": [', '\n      {', '\n      }'], (mark, at) => {
      if (mark.endsWith('[')) side = redo;
      else if (mark.endsWith('{')) begin = at;
      else if (begin >= 0) { const from = begin, to = at + mark.length; side.push({ bytes: to - from, read: () => JSON.parse(slice(path, from, to)) as unknown }); begin = -1; }
      return true;
    });
    return { undo: newest(undo), redo: newest(redo) };
  } };
}

interface OldStep { readonly bytes: number; readonly read: () => unknown }
/** Reading hundreds of whole boards at the first write would hold a service for many seconds, so only the newest of them come along. */
function newest(steps: readonly OldStep[]): (() => unknown)[] {
  let left = policy.oldReadBytes, from = steps.length;
  while (from > 0 && (from === steps.length || left >= steps[from - 1]!.bytes)) left -= steps[--from]!.bytes;
  return steps.slice(from).map(step => step.read);
}

function slice(path: string, from: number, to: number): string {
  const fd = openSync(path, 'r'), bytes = Buffer.allocUnsafe(to - from);
  try {
    for (let at = 0; at < bytes.length;) { const got = readSync(fd, bytes, at, bytes.length - at, from + at); if (!got) throw new Error('design board file ended early'); at += got; }
  } finally { closeSync(fd); }
  return bytes.toString('utf8');
}

/** Tells where these beginnings of a line are, in order, reading piece by piece; `hit` says whether to go on. */
function find(path: string, from: number, marks: readonly string[], hit: (mark: string, at: number) => boolean): void {
  const fd = openSync(path, 'r'), chunk = Buffer.allocUnsafe(4 << 20), overlap = 32; // not-policy: size of one read; the overlap is longer than any of the marks
  try {
    const size = fstatSync(fd).size;
    for (let at = from; at < size;) {
      const got = readSync(fd, chunk, 0, chunk.length, at);
      if (!got) return;
      const last = at + got >= size, seen = chunk.subarray(0, got), hits: [number, string][] = [];
      for (const mark of marks) for (let i = seen.indexOf(mark); i >= 0 && (last || i < got - overlap); i = seen.indexOf(mark, i + 1)) hits.push([i, mark]);
      for (const [i, mark] of hits.sort((a, b) => a[0] - b[0])) if (!hit(mark, at + i)) return;
      if (last) return;
      at += got - overlap;
    }
  } finally { closeSync(fd); }
}
