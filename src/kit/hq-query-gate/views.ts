import { closeSync, fstatSync, openSync, readSync, statSync, watch, type FSWatcher } from 'node:fs';
import { dirname, join } from 'node:path';
import { releaseLedgerRoot } from '../../instance/resolve.js';
import { federation, loopRowsForListing } from '../../els/federation-client.js';
import { countTabBuilds, type UpdatePane } from '../../els/update-all.js';
import { desiredSha } from '../../nexus/host-registry/desired-sha.js';
import { parseOrganTail, TAIL_BYTES } from '../../loop-agent/v3/organ-view.js';
import { tailBoard, type BoardCursor } from '../../release-loop/feature-store.js';
import { decodeChecklist, parseOwner } from '../../release-loop/checklist.js';
import { checklistCodenames, checklistVersion, renderChecklist } from '../../cli/release-checklist-read-cli.js';
import { hqQueryKey, liveHqGatePolicy, type HqAnswer, type ViewQuery } from './index.js';

type Tail = { ino: number; size: number; mtimeMs: number; buf: Buffer };

function matchesPreviousEnd(fd: number, old: Tail, stats: { bytesRead: number }): boolean {
  // Growth on the same inode can also be a truncate followed by a rewrite.
  const expected = old.buf.subarray(-4096);
  const probe = Buffer.alloc(expected.length);
  try {
    const n = readSync(fd, probe, 0, probe.length, old.size - probe.length);
    stats.bytesRead += n;
    return n === probe.length && probe.equals(expected);
  } catch { return false; }
}

type View = {
  q: ViewQuery; used: number; at: number; bytes: number; stdout: string; offsets: string;
  files: Map<string, Tail>; board?: BoardCursor; stamp?: string; watchers: Map<string, FSWatcher>;
  dbStamp?: string; dirty: boolean; pending?: Promise<void>;
};

export function createViews(policy = liveHqGatePolicy, now = Date.now) {
  const cache = new Map<string, View>();
  const stats = { evictions: 0, bytesRead: 0, eventsRead: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  function drop(key: string) {
    for (const w of cache.get(key)?.watchers.values() ?? []) w.close();
    cache.delete(key);
  }
  function stamp(db: string) {
    return [db, db + '-wal'].map(p => {
      const s = statSync(p, { throwIfNoEntry: false });
      return s && [s.ino, s.mtimeMs, s.size].join(':');
    }).join('|');
  }
  function observe(v: View, path: string) {
    const dir = dirname(path);
    if (v.watchers.has(dir) || !cache.has(hqQueryKey(v.q))) return;
    try {
      const w = watch(dir, { persistent: false }, () => {
        // SQLite can create and unlink an empty WAL during our own read.
        try { if (!v.dbStamp || v.dbStamp !== stamp(path)) v.dirty = true; }
        catch { v.dirty = true; }
      });
      w.on('error', () => { w.close(); v.watchers.delete(dir); });
      v.watchers.set(dir, w);
    } catch { /* reconcile by stat on the next tick */ }
  }
  function tail(v: View, path: string, max: number) {
    observe(v, path);
    let fd;
    try {
      fd = openSync(path, 'r');
      const { ino, size, mtimeMs } = fstatSync(fd);
      const old = v.files.get(path);
      const reuse = old?.ino === ino && (size === old.size ? mtimeMs === old.mtimeMs :
        size > old.size && size - old.size < TAIL_BYTES && matchesPreviousEnd(fd, old, stats));
      const start = Math.max(size - TAIL_BYTES, reuse ? old.size : 0);
      const delta = Buffer.alloc(size - start);
      if (readSync(fd, delta, 0, delta.length, start) !== delta.length) throw new Error('short read');
      stats.bytesRead += delta.length;
      const buf = reuse && !delta.length ? old.buf : reuse ? Buffer.concat([old.buf.subarray(Math.max(0, old.buf.length + delta.length - TAIL_BYTES)), delta]) : delta;
      v.files.set(path, { ino, size, mtimeMs, buf });
      return parseOrganTail(buf, size, max);
    } catch { v.files.delete(path); return null; }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  async function refresh(v: View) {
    const at = now();
    v.dirty = false;
    if (v.q.query === 'side-ls') {
      const result = await federation().list();
      if (result.exitCode) throw new Error(result.message);
      const listed = JSON.parse(result.message) as {
        panes: UpdatePane[];
        hosts?: { name: string; reach: string }[];
      };
      const countedHosts = listed.hosts?.filter(host => host.reach !== 'down').map(host => host.name) ?? [];
      Object.assign(listed, { buildCounts: countTabBuilds(listed.panes, desiredSha(), countedHosts) });
      Object.assign(listed, await loopRowsForListing(listed, (path, n) => tail(v, path, n)));
      v.stdout = JSON.stringify(listed, null, 2) + '\n';
      v.offsets = JSON.stringify({ feeds: [...v.files.values()].map(f => f.size), socket: at });
      v.bytes = [...v.files.values()].reduce((n, f) => n + f.buf.length, 0);
    } else {
      if (v.q.owner !== undefined) parseOwner(v.q.owner);
      const names = checklistCodenames(), version = checklistVersion(v.q.version, names);
      const db = join(releaseLedgerRoot(), 'release', 'features.sqlite');
      observe(v, db);
      const ino = statSync(db, { throwIfNoEntry: false })?.ino;
      const board = tailBoard(version, ino && String(ino) === v.stamp ? v.board : undefined);
      v.dbStamp = stamp(db);
      stats.eventsRead += board.rowsRead;
      let out = '';
      await renderChecklist(decodeChecklist(board.data), names, 'status', v.q.json, v.q.owner, false,
        line => { out += line + '\n'; }, async text => { out = text; });
      v.stdout = out;
      v.board = board.cursor;
      v.stamp = String(ino ?? statSync(db).ino);
      v.offsets = JSON.stringify({ version, seq: v.board.seq });
      v.bytes = 2 * JSON.stringify(v.board.history).length;
    }
    v.at = at;
    v.bytes += 2 * v.stdout.length;
    let total = [...cache.values()].reduce((n, entry) => n + entry.bytes, 0);
    for (const [key, entry] of cache) {
      if (total <= policy().memoryBytes) break;
      total -= entry.bytes; drop(key); stats.evictions++;
    }
  }
  function update(v: View) {
    return v.pending ??= refresh(v).finally(() => { v.pending = undefined; });
  }
  function schedule() {
    if (timer || !cache.size) return;
    timer = setTimeout(() => {
      timer = undefined;
      for (const [key, v] of cache) {
        if (now() - v.used > policy().maxAgeMs) drop(key);
        else void update(v).catch(() => { v.dirty = true; });
      }
      schedule();
    }, policy().tickMs);
    timer.unref();
  }
  return {
    stats, close() { clearTimeout(timer); for (const key of cache.keys()) drop(key); },
    async read(q: ViewQuery): Promise<HqAnswer> {
      const key = hqQueryKey(q);
      const v: View = cache.get(key) ?? { q, used: 0, at: 0, bytes: 0, stdout: '', offsets: '', files: new Map(), watchers: new Map(), dirty: true };
      v.used = now();
      cache.delete(key); cache.set(key, v);
      schedule();
      if (!q.fresh && v.at && now() - v.at > policy().maxAgeMs) {
        drop(key);
        return { kind: 'needs-cli', why: 'view expired', ageMs: now() - v.at };
      }
      if (q.fresh && v.pending) await v.pending;
      try { if (q.fresh || !v.at || v.dirty) await update(v); }
      catch (error) { drop(key); throw error; }
      const ageMs = now() - v.at;
      if (cache.get(key) !== v || ageMs > policy().maxAgeMs) return { kind: 'needs-cli', why: 'view expired or evicted', ageMs };
      return { kind: 'answered', stdout: v.stdout, stderr: '', code: 0, source: q.query, ageMs, asOf: v.at, offsets: v.offsets };
    },
  };
}
export const views = createViews();
