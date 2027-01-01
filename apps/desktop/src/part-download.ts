// A large part that goes on where it was cut (a cable out, a mirror that gave up, a PC switched off).
// S: after «Restart now» the Windows app fetches one file of about 500 MB. A cut threw the received bytes away, so a class or a
//    home on a weak line could start it many times; a PC switched off left them on the disk under a random name for good.
// C: the file is content-addressed. Its name on the disk comes from its hash, so what is there can only belong to that file, and
//    the whole file's size and sha256 decide at the end whether or not it was put together from several pieces.
// Q: how do we go on without trusting a piece?
// A: `<file>.partial` + a note (bytes that are surely on the disk, mirror, ETag). The next try hashes that piece, asks with
//    Range (and If-Range at the same mirror), and starts anew once when the server or the hash says no. One writer at a time;
//    a second one downloads to its own temporary file as before.
import { createHash, type Hash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open, truncate } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';

export interface PartialPolicy {
  /** The note is renewed, and the bytes forced to the disk, after this many bytes or this long. */
  flushBytes: number;
  flushMs: number;
  /** A writer whose note is older than this is gone. */
  staleMs: number;
  /** A partial file nobody went on with goes after this. */
  keepMs: number;
  /** Files under the random names of before belong to nobody after this. */
  leftoverMs: number;
}
export interface PartDownload {
  dest: string;
  size: number;
  sha256: string;
  mirror: string;
  /** Opens the file; a non-2xx answer throws with `status`. */
  get(headers?: Record<string, string>): Promise<{ res: Response; done: () => void }>;
  policy: PartialPolicy;
  stallMs?: number;
  onLine?: (line: string) => void;
}
/** The disk is full. */
export const noRoom = (error: unknown): boolean => (error as { code?: string } | null)?.code === 'ENOSPC';
/** The bytes are not the listed ones. */
export class PartMismatch extends Error {}

const PARTIAL = '.partial', NOTE = '.partial.json', LOCK = '.partial.lock';
/** The names downloads had before: `<file>.<pid>-<random>.part`. */
const RANDOM_NAME = /\.\d+-[a-z0-9]{1,8}\.part$/;
const PART_FOLDER = /^[0-9a-f]{64}$/;
interface Note { safe: number; mirror: string; etag?: string }

const ageOf = (path: string): number => { try { return Date.now() - statSync(path).mtimeMs; } catch { return -1; } };
const remove = (...paths: string[]) => { for (const p of paths) rmSync(p, { force: true }); };
const randomName = (dest: string) => `${dest}.${process.pid}-${Math.random().toString(36).slice(2, 10)}.part`;

/** Is a writer at work? Its process lives and the lock is fresh: it is renewed with each flush, and after a restart of the PC
 *  the same number can belong to another program. */
function writing(lock: string, staleMs: number): boolean {
  const age = ageOf(lock);
  if (age < 0 || age > staleMs) return false;
  try { process.kill(Number(readFileSync(lock, 'utf8')) || process.pid, 0); return true; } catch (error) { return (error as { code?: string }).code === 'EPERM'; }
}

/** One writer. */
function takeLock(lock: string, staleMs: number): boolean {
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); return true; } catch { /* somebody's */ }
    if (writing(lock, staleMs)) return false;
    // Only one of several takers wins the rename; the others see a fresh lock or none.
    const gone = `${lock}.${process.pid}-${Math.random().toString(36).slice(2, 10)}.part`;
    try { renameSync(lock, gone); remove(gone); } catch { return false; }
  }
  return false;
}

function readNote(dest: string): Note | null {
  try {
    const n = JSON.parse(readFileSync(dest + NOTE, 'utf8')) as Note;
    return Number.isSafeInteger(n.safe) && n.safe > 0 && typeof n.mirror === 'string' ? n : null;
  } catch { return null; }
}

async function hashInto(h: Hash, path: string): Promise<void> {
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
}

const mb = (bytes: number) => Math.round(bytes / 1048576);

/** What a finished store no longer needs: partial files of parts that are complete or that nobody went on with. */
export function clearPartials(store: string, policy: PartialPolicy): void {
  if (!existsSync(store)) return;
  for (const folder of readdirSync(store)) {
    if (!PART_FOLDER.test(folder)) continue;
    let names: string[];
    try { names = readdirSync(join(store, folder)); } catch { continue; }
    for (const name of names) {
      const path = join(store, folder, name);
      if (RANDOM_NAME.test(name)) { if (ageOf(path) > policy.leftoverMs) remove(path); continue; }
      if (!name.endsWith(PARTIAL)) continue;
      const dest = path.slice(0, -PARTIAL.length);
      if (writing(dest + LOCK, policy.staleMs)) continue;
      if (existsSync(dest) || ageOf(path) > policy.keepMs) remove(path, dest + NOTE, dest + LOCK);
    }
  }
}

/** Brings the listed file to `dest`, or throws. Received bytes stay for the next try, at any mirror. */
export async function downloadPart(d: PartDownload): Promise<void> {
  mkdirSync(dirname(d.dest), { recursive: true });
  const lock = d.dest + LOCK;
  if (!takeLock(lock, d.policy.staleMs)) { await attempt(d, randomName(d.dest), false); return; }
  try {
    if (!await attempt(d, d.dest + PARTIAL, true)) await attempt(d, d.dest + PARTIAL, true);
  } finally { remove(lock); }
}

/** false = the kept piece was of no use and is gone: start anew. */
async function attempt(d: PartDownload, file: string, keep: boolean): Promise<boolean> {
  const note = keep ? readNote(d.dest) : null;
  const h = createHash('sha256');
  let at = 0;
  if (note && existsSync(file) && statSync(file).size >= note.safe && note.safe <= d.size) {
    // After a power cut the end of a file can hold bytes that never reached the disk: go on from what was surely written.
    await truncate(file, note.safe);
    await hashInto(h, file);
    at = note.safe;
  } else if (keep) remove(file, d.dest + NOTE);
  const resumed = at > 0;
  const drop = () => remove(file, d.dest + NOTE);

  if (at < d.size) {
    const range = at ? { Range: `bytes=${at}-`, ...(note!.mirror === d.mirror && note!.etag && !note!.etag.startsWith('W/') ? { 'If-Range': note!.etag } : {}) } : undefined;
    let opened: { res: Response; done: () => void };
    try { opened = await d.get(range); } catch (error) {
      if (resumed && (error as { status?: number }).status === 416) { drop(); return false; }
      throw error;
    }
    const { res, done } = opened;
    try {
      const span = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(res.headers.get('content-range') ?? '');
      const goesOn = res.status === 206 && !!span && Number(span[1]) === at && (span[2] === '*' || Number(span[2]) === d.size);
      if (resumed && !goesOn) { // no Range here, or another file: from the beginning, on a new request
        void res.body?.cancel().catch(() => undefined);
        drop();
        return false;
      }
      if (resumed) d.onLine?.(`going on at ${mb(at)} of ${mb(d.size)} MB`);
      at = await write(d, file, keep, res, h, at);
    } finally { done(); }
  }
  if (at !== d.size || h.digest('hex') !== d.sha256) {
    drop();
    if (resumed) return false;
    throw new PartMismatch('not the listed bytes');
  }
  renameSync(file, d.dest);
  remove(d.dest + NOTE);
  return true;
}

async function write(d: PartDownload, file: string, keep: boolean, res: Response, h: Hash, start: number): Promise<number> {
  const out = await open(file, start ? 'a' : 'w');
  const etag = res.headers.get('etag') ?? undefined;
  let at = start, flushed = start, flushedAt = Date.now(), wrong = false; // wrong = this piece is of no use
  const flush = async () => {
    await out.datasync();
    writeFileSync(d.dest + NOTE, JSON.stringify({ safe: at, mirror: d.mirror, ...(etag ? { etag } : {}) } satisfies Note));
    writeFileSync(d.dest + LOCK, String(process.pid));
    flushed = at; flushedAt = Date.now();
  };
  const body = Readable.fromWeb(res.body as never);
  let still: ReturnType<typeof setTimeout> | undefined;
  const moved = () => { if (!d.stallMs) return; clearTimeout(still); still = setTimeout(() => body.destroy(new Error('download stood still')), d.stallMs); }; // wait-reason: a cut line sends no end; only silence tells
  try {
    moved();
    for await (const chunk of body as AsyncIterable<Buffer>) {
      moved();
      if (at + chunk.length > d.size) { wrong = true; throw new PartMismatch('larger than listed'); }
      await out.appendFile(chunk);
      h.update(chunk);
      at += chunk.length;
      if (keep && (at - flushed >= d.policy.flushBytes || Date.now() - flushedAt >= d.policy.flushMs)) await flush();
    }
    // An early end without an error is a cut too: the piece is good, only short.
    if (at < d.size) throw new Error('the download ended early');
    return at;
  } catch (error) {
    // A full disk gets its room back: Windows and Elanous need it more than the next try needs this piece.
    if (noRoom(error)) wrong = true;
    if (keep && !wrong && at > 0) await flush().catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(still);
    await out.close();
    if (!keep && at < d.size || wrong) remove(file, ...(keep ? [d.dest + NOTE] : []));
  }
}
