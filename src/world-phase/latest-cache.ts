// Persistent, disposable index for the latest valid world.phase row. The ledger remains authoritative.
import { closeSync, fstatSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Fact } from '../fed-state/ledger.js';
import { isWorldPhase } from './index.js';

interface Cache { version: 1; dev: number; ino: number; offset: number; row?: Fact }

/** Cache only complete lines; an unfinished last line is evaluated but reread after an append. */
export function latestWorldPhase(path: string): { row?: Fact; bytesRead: number } {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { bytesRead: 0 };
    throw e;
  }
  try {
    const stat = fstatSync(fd);
    const cachePath = `${path}.world-phase-cache.json`;
    let cache: Cache = { version: 1, dev: stat.dev, ino: stat.ino, offset: 0 };
    try {
      const saved = JSON.parse(readFileSync(cachePath, 'utf8')) as Cache;
      if (saved.version === 1 && saved.dev === stat.dev && saved.ino === stat.ino && Number.isSafeInteger(saved.offset) && saved.offset >= 0 && saved.offset <= stat.size) cache = saved;
    } catch { /* no usable cache: rebuild */ }
    let row = cache.row;
    let pending = Buffer.alloc(0);
    let at = cache.offset;
    const buf = Buffer.alloc(256 * 1024);
    const take = (line: string) => {
      // Match readFactsOnly's byte prefilter, including its compact-JSON requirement.
      if (!line.includes('"type":"phase"')) return;
      try {
        const f = JSON.parse(line) as Fact;
        if (Number.isFinite(Date.parse(f.ts)) && f.type === 'phase' && f.kind === 'world.phase' && isWorldPhase(f.state)) row = f;
      } catch { /* malformed rows have the same semantics as readFacts */ }
    };
    while (at < stat.size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, stat.size - at), at);
      if (!n) throw new Error('short ledger read');
      at += n;
      pending = Buffer.concat([pending, buf.subarray(0, n)]);
      const cut = pending.lastIndexOf(10);
      if (cut >= 0) {
        for (const line of pending.subarray(0, cut).toString('utf8').split('\n')) take(line);
        pending = pending.subarray(cut + 1);
      }
    }
    const completeRow = row;
    if (pending.length) take(pending.toString('utf8'));
    const next: Cache = { version: 1, dev: stat.dev, ino: stat.ino, offset: at - pending.length, ...(completeRow ? { row: completeRow } : {}) };
    const tmp = `${cachePath}.${process.pid}.${randomUUID()}.tmp`;
    try { writeFileSync(tmp, JSON.stringify(next)); renameSync(tmp, cachePath); } catch { try { unlinkSync(tmp); } catch { /* best effort */ } }
    return { row, bytesRead: at - cache.offset };
  } finally { closeSync(fd); }
}
