/**
 * BUS-WATCH-ONE-TAIL — one reader of the context-bus stream per process, shared by everyone who watches it.
 *
 * Before: every watcher re-read and re-parsed the whole stream for every appended line. HQ's daemon has a watcher for each
 * space of each open hand stream and the file was 32 MB, so one line stopped its event loop for about 2 seconds (12-24).
 * Now: one fs.watch, only the bytes after the last read, and each watcher gets the new lines of its space.
 *
 * No line is lost or given twice:
 * - only whole lines are taken; a half-written last line waits for its newline
 * - a replaced, shortened or rewritten file is read again from the start; each watcher's own cursor (the last id it got)
 *   keeps the old lines from coming twice
 * - a failed read moves nothing and is tried again; a watcher that threw catches up alone from its cursor
 */
import { closeSync, fstatSync, mkdirSync, openSync, readSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';

export interface TailItem { readonly id: string }
/** Whole lines in, items of every space out (in log order). */
export type TailParse<T extends TailItem> = (text: string) => { readonly space: string; readonly item: T }[];
export interface TailDeps {
  readonly watchDir?: (dir: string, onFile: (file: string | null) => void, onError: (error: unknown) => void) => { close(): void };
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

interface Watcher<T> {
  readonly space: string;
  readonly onItems: (items: T[]) => void;
  /** The last id it got · null = nothing yet, so everything is new · undefined = the stream could not be read when it joined. */
  cursor: string | null | undefined;
  /** It must read the stream itself, from its cursor: it joined with an older id, or it threw. */
  behind: boolean;
}

const RETRY_AFTER = 1_000; // not-policy: only how soon a failed read is looked at again without a new line
/** Bytes before the read position that must still be there; a file replaced twice can get its old inode number back. */
const ANCHOR = 64;

function readFrom(fd: number, from: number, to: number): Buffer {
  const out = Buffer.allocUnsafe(Math.max(0, to - from));
  let done = 0;
  while (done < out.length) {
    const n = readSync(fd, out, done, out.length - done, from + done);
    if (n === 0) break;
    done += n;
  }
  return out.subarray(0, done);
}

/** The whole lines added to a file since the last read. A replaced, shortened or rewritten file is given again from its start. */
export class AddedLines {
  private identity: string | null = null;
  private offset = 0;
  private anchor = Buffer.alloc(0);

  constructor(private readonly file: string) {}

  /** `restarted`: `text` begins at the start of the file, so what was read before no longer counts. Throws when it cannot read; nothing moves then. */
  read(): { readonly text: string; readonly restarted: boolean } {
    return this.withFile((fd, size, identity) => {
      const same = identity === this.identity && size >= this.offset
        && readFrom(fd, this.offset - this.anchor.length, this.offset).equals(this.anchor);
      const from = same ? this.offset : 0;
      const added = size > from ? wholeLines(readFrom(fd, from, size)) : Buffer.alloc(0);
      this.identity = identity;
      this.offset = from + added.length;
      if (added.length > 0 || !same) this.anchor = Buffer.from(added.subarray(Math.max(0, added.length - ANCHOR)));
      return { text: added.toString('utf8'), restarted: !same };
    }, () => {
      this.identity = null; this.offset = 0; this.anchor = Buffer.alloc(0);
      return { text: '', restarted: true };
    });
  }

  /** Every whole line of the file, without moving the read position. */
  readAll(): string { return this.withFile((fd, size) => wholeLines(readFrom(fd, 0, size)).toString('utf8'), () => ''); }

  /** No file yet is an empty stream, not a failure. */
  private withFile<R>(read: (fd: number, size: number, identity: string) => R, missing: () => R): R {
    let fd: number;
    try { fd = openSync(this.file, 'r'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return missing();
    }
    try { const s = fstatSync(fd); return read(fd, s.size, `${s.dev}:${s.ino}`); } finally { closeSync(fd); }
  }
}

const wholeLines = (bytes: Buffer): Buffer => bytes.subarray(0, bytes.lastIndexOf(0x0a) + 1);

export class StreamTail<T extends TailItem> {
  private readonly watchers = new Set<Watcher<T>>();
  private readonly lastId = new Map<string, string>();
  private readonly added: AddedLines;
  private ready = false;
  private watcher: { close(): void } | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly file: string, private readonly parse: TailParse<T>, private readonly onEmpty: () => void, private readonly deps: TailDeps = {}) { this.added = new AddedLines(file); }

  /** `fromId`: undefined = only lines added from now on · null = everything · an id = everything after it. */
  subscribe(space: string, onItems: (items: T[]) => void, fromId?: string | null): () => void {
    this.openWatch();
    this.sync(); // the others get what is new first, so «from now on» means the same for this one
    const one: Watcher<T> = {
      space, onItems, behind: fromId !== undefined,
      cursor: fromId !== undefined ? fromId : this.ready ? this.lastId.get(space) ?? null : undefined,
    };
    this.watchers.add(one);
    if (one.behind) this.catchUp(one);
    return () => {
      if (!this.watchers.delete(one) || this.watchers.size > 0) return;
      this.watcher?.close(); this.watcher = null;
      if (this.retry) clearTimeout(this.retry);
      this.retry = null;
      this.onEmpty();
    };
  }

  /** Read what was added since the last time and hand it out. */
  sync(): void {
    let fresh: ReturnType<TailParse<T>>;
    try { fresh = this.readNew(); }
    catch (error) { this.failed('bus.read-failed', error); return; }
    for (const { space, item } of fresh) this.lastId.set(space, item.id);
    for (const one of [...this.watchers]) {
      if (!this.watchers.has(one)) continue;
      if (one.cursor === undefined) one.cursor = this.lastId.get(one.space) ?? null;
      else if (one.behind) this.catchUp(one);
      else this.give(one, fresh);
    }
  }

  private give(one: Watcher<T>, rows: ReturnType<TailParse<T>>): void {
    const items = rows.filter((r) => r.space === one.space && (one.cursor == null || r.item.id > one.cursor)).map((r) => r.item);
    if (items.length === 0) { one.behind = false; return; }
    try {
      one.onItems(items);
      one.cursor = items.at(-1)!.id;
      one.behind = false;
    } catch (error) { one.behind = true; this.failed('bus.watcher-failed', error); }
  }

  private catchUp(one: Watcher<T>): void {
    let rows: ReturnType<TailParse<T>>;
    try { rows = this.parse(this.added.readAll()); }
    catch (error) { this.failed('bus.read-failed', error); return; }
    this.give(one, rows);
  }

  private readNew(): ReturnType<TailParse<T>> {
    const { text, restarted } = this.added.read();
    if (restarted) this.lastId.clear();
    this.ready = true;
    return text ? this.parse(text) : [];
  }

  private failed(event: string, error: unknown): void {
    this.deps.log?.(event, { file: this.file, error: String(error).slice(0, 160) });
    if (this.retry) return;
    this.retry = setTimeout(() => { this.retry = null; this.openWatch(); this.sync(); }, RETRY_AFTER);
    this.retry.unref?.();
  }

  private openWatch(): void {
    if (this.watcher) return;
    const dir = dirname(this.file);
    const onFile = (file: string | null): void => { if (!file || file === basename(this.file)) this.sync(); };
    const onError = (error: unknown): void => { try { this.watcher?.close(); } catch { /* gone */ } this.watcher = null; this.failed('bus.watch-failed', error); };
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.watcher = (this.deps.watchDir ?? ((d, file, bad) => {
      const w: FSWatcher = watch(d, (_event, name) => file(name === null || name === undefined ? null : String(name)));
      w.on('error', bad);
      return w;
    }))(dir, onFile, onError);
  }
}
